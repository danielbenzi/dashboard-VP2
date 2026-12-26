// app/api/dashboard/assinaturas/route.js
//
// Rota independente: /api/dashboard/assinaturas
// Não encosta em nenhum outro route.js.
//
// Lê as ASSINATURAS do Stripe (não as cobranças avulsas) e responde três
// perguntas diferentes, que não se misturam:
//
//   Foto de agora   -> quantas estão ativas, quanto isso rende por mês (MRR),
//                      quantas estão em atraso ou com cancelamento marcado.
//   Movimento       -> no período escolhido: quantas entraram, quantas saíram,
//                      churn.
//   Caixa           -> quanto as faturas de assinatura pagaram no período,
//                      separando primeira cobrança de renovação.
//
// Nada de dado pessoal sai daqui: nem e-mail, nem id de cliente.
//
// Env: STRIPE_KEY_PROCESSO (a mesma que a rota principal já usa).

import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TZ = "America/Sao_Paulo";
const STRIPE = "https://api.stripe.com/v1";
// 100 por página. 40 páginas = 4.000 registros; acima disso o aviso sai no
// payload em vez de a rota estourar o tempo.
const MAX_PAGINAS = 40;

const r2 = (v) => Number(Number(v).toFixed(2));
const diaLocal = (unix) =>
  new Date(unix * 1000).toLocaleDateString("en-CA", { timeZone: TZ });
// meia-noite de São Paulo (UTC-3 fixo, sem horário de verão desde 2019)
const inicioDoDia = (iso) => Math.floor(new Date(`${iso}T00:00:00-03:00`).getTime() / 1000);
const fimDoDia = (iso) => Math.floor(new Date(`${iso}T23:59:59-03:00`).getTime() / 1000);

// ---------------------------------------------------------------- Stripe

async function lista(caminho, params, chave, sinal) {
  const itens = [];
  let depoisDe = null;
  let truncado = true;
  for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
    const u = new URL(`${STRIPE}${caminho}`);
    u.searchParams.set("limit", "100");
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
    if (depoisDe) u.searchParams.set("starting_after", depoisDe);

    const res = await fetch(u, {
      headers: { Authorization: `Bearer ${chave}` },
      signal: sinal,
      cache: "no-store",
    });
    const texto = await res.text();
    let json = null;
    try {
      json = JSON.parse(texto);
    } catch {
      /* resposta não-JSON */
    }
    if (!res.ok) {
      const msg = json?.error?.message || texto.slice(0, 160);
      throw new Error(
        res.status === 401 || res.status === 403
          ? `Stripe recusou a chave (${res.status}): ${msg}`
          : `Stripe ${res.status} em ${caminho}: ${msg}`
      );
    }
    const dados = json?.data || [];
    itens.push(...dados);
    if (!json?.has_more || dados.length === 0) {
      truncado = false;
      break;
    }
    depoisDe = dados[dados.length - 1].id;
  }
  return { itens, truncado };
}

// ---------------------------------------------------------------- cálculo

// Quanto um item de assinatura rende POR MÊS. Anual divide por 12, semanal
// multiplica — é o que permite somar planos de ciclos diferentes.
const POR_MES = { day: 365 / 12, week: 52 / 12, month: 1, year: 1 / 12 };
export function mensalDoItem(item) {
  const preco = item?.price || item?.plan || {};
  const valor = Number(preco.unit_amount ?? preco.amount ?? 0) / 100;
  const rec = preco.recurring || preco;
  const fator = POR_MES[rec.interval] ?? 1;
  const cada = Number(rec.interval_count) || 1;
  return (valor * (Number(item?.quantity) || 1) * fator) / cada;
}
export const mensalDaAssinatura = (s) =>
  (s?.items?.data || []).reduce((a, it) => a + mensalDoItem(it), 0);

// "incomplete" é checkout que nunca pagou a primeira fatura: não é assinante e
// não conta como entrada nem como saída.
const NUNCA_VALEU = new Set(["incomplete", "incomplete_expired"]);
// Rende MRR: ativa, e em atraso enquanto o Stripe ainda tenta cobrar.
const RENDE = new Set(["active", "past_due"]);

const ROTULO_STATUS = {
  active: "Ativa",
  trialing: "Em teste",
  past_due: "Em atraso",
  unpaid: "Não paga",
  paused: "Pausada",
  canceled: "Cancelada",
  incomplete: "Checkout incompleto",
  incomplete_expired: "Checkout expirado",
};

const CICLO = { day: "dia", week: "semana", month: "mês", year: "ano" };
const PLURAL = { "mês": "meses" };

export function planoDe(s, produtos) {
  const it = s?.items?.data?.[0];
  const preco = it?.price || it?.plan || {};
  const rec = preco.recurring || preco;
  const produtoId = typeof preco.product === "string" ? preco.product : preco.product?.id;
  const nome =
    produtos.get(produtoId) || preco.nickname || s?.metadata?.plan_id || produtoId || "sem plano";
  const valor = Number(preco.unit_amount ?? preco.amount ?? 0) / 100;
  const cada = Number(rec.interval_count) || 1;
  const ciclo = CICLO[rec.interval] || rec.interval || "?";
  return {
    chave: preco.id || `${nome}|${valor}|${ciclo}`,
    nome,
    valor: r2(valor),
    ciclo: cada > 1 ? `${cada} ${PLURAL[ciclo] || `${ciclo}s`}` : ciclo,
  };
}

export function montaAssinaturas(subs, produtos, de, ate) {
  const ini = inicioDoDia(de);
  const fim = fimDoDia(ate);
  const noPeriodo = (t) => t != null && t >= ini && t <= fim;

  const validas = subs.filter((s) => !NUNCA_VALEU.has(s.status));

  const porStatus = new Map();
  const porPlano = new Map();
  const plano = (s) => {
    const p = planoDe(s, produtos);
    if (!porPlano.has(p.chave)) {
      porPlano.set(p.chave, { ...p, ativas: 0, mrr: 0, novas: 0, encerradas: 0, aCancelar: 0 });
    }
    return porPlano.get(p.chave);
  };

  // um dia por linha, mesmo sem movimento: buraco no eixo engana a leitura
  const dias = new Map();
  for (let t = ini; t <= fim; t += 86400) {
    dias.set(diaLocal(t), { date: diaLocal(t), novas: 0, encerradas: 0 });
  }

  let ativas = 0;
  let mrr = 0;
  let aCancelar = 0;
  let mrrACancelar = 0;
  let novas = 0;
  let mrrNovas = 0;
  let encerradas = 0;
  let mrrEncerradas = 0;
  let pedidosCancelamento = 0;
  let ativasNoInicio = 0;
  let saidasDaBase = 0;

  for (const s of subs) {
    porStatus.set(s.status, (porStatus.get(s.status) || 0) + 1);
  }

  for (const s of validas) {
    const mensal = mensalDaAssinatura(s);
    const p = plano(s);

    if (RENDE.has(s.status)) {
      ativas++;
      mrr += mensal;
      p.ativas++;
      p.mrr += mensal;
      // marcada para acabar: ainda rende, mas já se sabe que vai sair
      if (s.cancel_at_period_end || s.cancel_at) {
        aCancelar++;
        mrrACancelar += mensal;
        p.aCancelar++;
      }
    }

    if (noPeriodo(s.created)) {
      novas++;
      mrrNovas += mensal;
      p.novas++;
      const d = dias.get(diaLocal(s.created));
      if (d) d.novas++;
    }
    if (noPeriodo(s.ended_at)) {
      encerradas++;
      // quem entrou e saiu dentro do período não estava na base do churn
      if (s.created < ini) saidasDaBase++;
      mrrEncerradas += mensal;
      p.encerradas++;
      const d = dias.get(diaLocal(s.ended_at));
      if (d) d.encerradas++;
    }
    if (noPeriodo(s.canceled_at)) pedidosCancelamento++;

    // base do churn: quem já era assinante quando o período começou
    if (s.created < ini && (s.ended_at == null || s.ended_at >= ini)) ativasNoInicio++;
  }

  const planos = [...porPlano.values()]
    .map((p) => ({ ...p, mrr: r2(p.mrr) }))
    .sort((a, b) => b.mrr - a.mrr || b.ativas - a.ativas);

  const status = [...porStatus.entries()]
    .map(([s, n]) => ({ status: s, rotulo: ROTULO_STATUS[s] || s, total: n }))
    .sort((a, b) => b.total - a.total);

  return {
    agora: {
      ativas,
      mrr: r2(mrr),
      ticketMensal: ativas > 0 ? r2(mrr / ativas) : null,
      emAtraso: porStatus.get("past_due") || 0,
      emTeste: porStatus.get("trialing") || 0,
      aCancelar,
      mrrACancelar: r2(mrrACancelar),
    },
    movimento: {
      novas,
      mrrNovas: r2(mrrNovas),
      encerradas,
      mrrEncerradas: r2(mrrEncerradas),
      saldo: novas - encerradas,
      pedidosCancelamento,
      ativasNoInicio,
      // Churn só existe com base. Período que começa antes da primeira
      // assinatura daria divisão por zero, então vira null.
      saidasDaBase,
      churn: ativasNoInicio > 0 ? saidasDaBase / ativasNoInicio : null,
    },
    planos,
    status,
    serie: [...dias.values()],
  };
}

// Mês a mês por plano, desde a primeira assinatura (no máximo `maxMeses`).
// Não depende do período escolhido na tela: é a história inteira.
//   novas       -> criadas naquele mês
//   encerradas  -> que acabaram naquele mês
//   ativas, mrr -> a foto no último instante do mês (no mês corrente, agora)
export function montaMensal(subs, produtos, hojeISO, maxMeses = 12) {
  const validas = subs.filter((s) => !NUNCA_VALEU.has(s.status));
  if (!validas.length) return { meses: [], planos: [], total: [] };

  const mesDe = (unix) => diaLocal(unix).slice(0, 7);
  const primeiro = validas.reduce((a, s) => Math.min(a, s.created), Infinity);
  const meses = [];
  let [ano, mes] = hojeISO.slice(0, 7).split("-").map(Number);
  const inicio = mesDe(primeiro);
  while (meses.length < maxMeses) {
    const chave = `${ano}-${String(mes).padStart(2, "0")}`;
    if (chave < inicio) break;
    meses.unshift(chave);
    mes--;
    if (mes === 0) {
      mes = 12;
      ano--;
    }
  }

  // fim do mês em São Paulo; o mês corrente termina em "agora"
  const agora = Math.floor(Date.now() / 1000);
  const fimDoMes = (chave) => {
    const [a, m] = chave.split("-").map(Number);
    const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate();
    return Math.min(agora, fimDoDia(`${chave}-${String(ultimo).padStart(2, "0")}`));
  };

  const zero = () => ({ novas: 0, encerradas: 0, ativas: 0, mrr: 0 });
  const porPlano = new Map();
  const total = meses.map(zero);

  for (const s of validas) {
    const p = planoDe(s, produtos);
    if (!porPlano.has(p.chave)) porPlano.set(p.chave, { ...p, meses: meses.map(zero) });
    const linha = porPlano.get(p.chave).meses;
    const mensal = mensalDaAssinatura(s);
    const criada = mesDe(s.created);
    const acabou = s.ended_at != null ? mesDe(s.ended_at) : null;

    meses.forEach((chave, i) => {
      const fim = fimDoMes(chave);
      if (criada === chave) {
        linha[i].novas++;
        total[i].novas++;
      }
      if (acabou === chave) {
        linha[i].encerradas++;
        total[i].encerradas++;
      }
      if (s.created <= fim && (s.ended_at == null || s.ended_at > fim)) {
        linha[i].ativas++;
        linha[i].mrr += mensal;
        total[i].ativas++;
        total[i].mrr += mensal;
      }
    });
  }

  const arredonda = (lista) => lista.map((x) => ({ ...x, mrr: r2(x.mrr) }));
  const planos = [...porPlano.values()]
    .map((p) => ({ ...p, meses: arredonda(p.meses) }))
    // o maior plano de hoje em cima
    .sort((a, b) => {
      const ua = a.meses[a.meses.length - 1];
      const ub = b.meses[b.meses.length - 1];
      return ub.mrr - ua.mrr || ub.ativas - ua.ativas;
    });
  return { meses, planos, total: arredonda(total) };
}

// Fatura de assinatura: o vínculo mudou de lugar entre versões da API.
const assinaturaDaFatura = (f) =>
  f?.subscription || f?.parent?.subscription_details?.subscription || null;

export function montaCaixa(faturas) {
  const zero = () => ({ faturas: 0, valor: 0 });
  const caixa = { primeira: zero(), renovacao: zero(), outras: zero() };
  for (const f of faturas) {
    const motivo = String(f.billing_reason || "");
    if (!assinaturaDaFatura(f) && !motivo.startsWith("subscription")) continue;
    const valor = Number(f.amount_paid || 0) / 100;
    if (!(valor > 0)) continue;
    const alvo =
      motivo === "subscription_create"
        ? caixa.primeira
        : motivo === "subscription_cycle"
        ? caixa.renovacao
        : caixa.outras;
    alvo.faturas++;
    alvo.valor += valor;
  }
  for (const k of Object.keys(caixa)) caixa[k].valor = r2(caixa[k].valor);
  caixa.total = r2(caixa.primeira.valor + caixa.renovacao.valor + caixa.outras.valor);
  caixa.totalFaturas = caixa.primeira.faturas + caixa.renovacao.faturas + caixa.outras.faturas;
  return caixa;
}

// ---------------------------------------------------------------- Pix (Woovi)
//
// As assinaturas pagas por Pix não existem no Stripe: ficam no nosso banco.
//   monitor_subscriptions -> monitoramentos (processo CNJ e novos processos),
//                            billing_mode pix_2_months (paga 2 meses de uma vez)
//                            ou pix_automatic_monthly (Pix Automático mensal).
//   user_subscriptions    -> planos Verifica (PF, Advogado, Empresa) pagos por
//                            Pix: trimestral avulso ou Pix Automático (woovi_…).
// As que têm assinatura no Stripe (sub_…) ficam de fora daqui para não contar
// duas vezes. Cada uma vira um objeto no mesmo formato da assinatura do Stripe,
// para entrar nas mesmas contas (ativas, MRR, novas, encerradas, mês a mês).
// Nada de dado pessoal: só datas, status, plano e valor.

const STATUS_PAGOS = (process.env.DB_STATUS_PAGOS || "paid,approved")
  .split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
// Pix Automático pode virar o período alguns dias antes de cair a renovação.
const FOLGA_DIAS = 3;

const SQL_PIX_MONITOR = `
  SELECT s.id, s.product_type_id AS prod, s.billing_mode AS modo,
         md5(COALESCE(s.user_id, s.id) || '|' || COALESCE(s.product_type_id, '')) AS grupo,
         extract(epoch FROM COALESCE(s.started_at, s.created_at))::bigint AS criada,
         extract(epoch FROM CASE
           WHEN s.status = 'cancelled' THEN COALESCE(s.cancelled_at, s.updated_at)
           WHEN s.status = 'expired' THEN COALESCE(s.expires_at, s.updated_at)
           WHEN s.expires_at < now() - interval '${FOLGA_DIAS} days' THEN s.expires_at
         END)::bigint AS fim,
         extract(epoch FROM s.cancelled_at)::bigint AS cancelada,
         COALESCE(
           (SELECT t.amount FROM public.transactions t
             WHERE t."orderId" = s.order_id::text AND lower(btrim(t.status)) = ANY($1::text[])
             ORDER BY t."createdAt" DESC LIMIT 1),
           (SELECT o.amount_cents FROM public.monitor_checkout_orders o
             WHERE o.order_id::text IN (s.order_id::text, s.metadata->>'monitor_checkout_order_id')
               AND o.amount_cents > 0
             ORDER BY o.paid_at DESC NULLS LAST LIMIT 1)
         ) AS valor
    FROM public.monitor_subscriptions s
   WHERE s.billing_mode LIKE 'pix%'`;

const SQL_PIX_PLANOS = `
  SELECT u.id, u.plan_id, u.billing_cycle AS ciclo, p.display_name AS nome,
         md5(COALESCE(u.user_id, u.id::text) || '|' || COALESCE(u.plan_id, '')) AS grupo,
         p.price_cents_monthly AS mensal, p.price_cents_annual AS anual,
         (COALESCE(u.external_subscription_id, '') ILIKE 'woov%') AS auto,
         extract(epoch FROM u.created_at)::bigint AS criada,
         extract(epoch FROM CASE
           WHEN u.status = 'cancelled' THEN COALESCE(u.cancelled_at, u.updated_at)
           WHEN u.status <> 'active' THEN u.updated_at
           WHEN u.current_period_end < now() - interval '${FOLGA_DIAS} days' THEN u.current_period_end
         END)::bigint AS fim,
         extract(epoch FROM u.cancelled_at)::bigint AS cancelada
    FROM public.user_subscriptions u
    LEFT JOIN public.subscription_plans p ON p.id = u.plan_id
   WHERE COALESCE(u.external_subscription_id, '') = ''
      OR u.external_subscription_id ILIKE 'woov%'`;

const NOME_MONITOR = {
  "a1b2c3d4-monitor-cnj-0001": "Monitorar processo - CNJ",
  "a1b2c3d4-monitor-novos-0002": "Monitorar novos processos - CPF/CNPJ",
};
const CICLO_PLANO = { monthly: ["Mensal", 1, "month"], quarterly: ["Trimestral", 3, "month"], annual: ["Anual", 1, "year"] };

// auto: Pix Automático, que cobra sozinho todo mês. Sem auto é Pix avulso: a
// pessoa pagou 2 ou 3 meses de uma vez e só continua se pagar de novo.
const comoStripe = ({ id, auto, produto, precoId, centavos, intervalo, cada, criada, fim, cancelada }) => ({
  id: `pix:${id}`,
  meio: auto ? "pix_auto" : "pix_avulso",
  status: fim != null ? "canceled" : "active",
  created: Number(criada),
  ended_at: fim != null ? Number(fim) : null,
  canceled_at: cancelada != null ? Number(cancelada) : null,
  items: {
    data: [
      {
        quantity: 1,
        price: {
          id: precoId,
          product: produto,
          unit_amount: Math.round(Number(centavos) || 0),
          recurring: { interval: intervalo, interval_count: cada },
        },
      },
    ],
  },
});

// Valor típico (mediana) do que já foi pago, para quem não tem o pedido achado.
const mediana = (xs) => {
  const v = xs.filter((x) => x > 0).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : 0;
};

// Uma renovação por Pix pode abrir uma linha nova em vez de esticar a antiga.
// Linhas do mesmo cliente e produto em sequência (a nova começa até
// EMENDA_DIAS depois do fim da anterior) viram uma assinatura só: começa na
// primeira, termina na última. Sem isso, cada renovação contaria como uma
// saída e uma entrada, e o churn ficaria inflado.
const EMENDA_DIAS = 15;
export function emenda(linhas) {
  const grupos = new Map();
  for (const r of linhas) {
    const k = r.grupo || r.id;
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(r);
  }
  const out = [];
  for (const lista of grupos.values()) {
    lista.sort((a, b) => Number(a.criada) - Number(b.criada));
    let atual = null;
    for (const r of lista) {
      const fimAtual = atual?.fim == null ? null : Number(atual.fim);
      const continua =
        atual && (fimAtual == null || Number(r.criada) <= fimAtual + EMENDA_DIAS * 86400);
      if (continua) {
        atual = {
          ...r,
          id: atual.id,
          criada: atual.criada,
          renovacoes: (atual.renovacoes || 0) + 1,
          // aberta se qualquer elo segue aberto; senão, termina no fim mais tarde
          fim: fimAtual == null || r.fim == null ? null : Math.max(fimAtual, Number(r.fim)),
          cancelada: r.cancelada ?? atual.cancelada,
        };
      } else {
        if (atual) out.push(atual);
        atual = { ...r, renovacoes: 0 };
      }
    }
    if (atual) out.push(atual);
  }
  return out;
}

export function montaPix(monitorBruto, planosBruto) {
  const monitor = emenda(monitorBruto);
  const planos = emenda(planosBruto);
  const subs = [];
  const produtos = new Map();

  const tipico = new Map();
  for (const r of monitor) {
    const k = `${r.prod}|${r.modo}`;
    if (!tipico.has(k)) tipico.set(k, []);
    if (Number(r.valor) > 0) tipico.get(k).push(Number(r.valor));
  }
  for (const r of monitor) {
    const meses = r.modo === "pix_2_months" ? 2 : 1;
    const base = NOME_MONITOR[r.prod] || "Monitoramento";
    const produto = `pix:${r.prod}`;
    produtos.set(produto, `${base} · Pix`);
    const centavos = Number(r.valor) > 0 ? Number(r.valor) : mediana(tipico.get(`${r.prod}|${r.modo}`) || []);
    subs.push(
      comoStripe({
        id: r.id,
        auto: r.modo === "pix_automatic_monthly",
        produto,
        precoId: `pix:${r.prod}:${r.modo}`,
        centavos,
        intervalo: "month",
        cada: meses,
        criada: r.criada,
        fim: r.fim,
        cancelada: r.cancelada,
      })
    );
  }

  for (const r of planos) {
    const [rot, cada, intervalo] = CICLO_PLANO[r.ciclo] || CICLO_PLANO.monthly;
    const produto = `pix:${r.plan_id}:${r.ciclo}`;
    produtos.set(produto, `${r.nome || r.plan_id} - ${rot} · Pix`);
    const centavos =
      intervalo === "year"
        ? Number(r.anual || 0) * 12
        : Number(r.mensal || 0) * cada;
    subs.push(
      comoStripe({
        id: r.id,
        auto: r.auto === true,
        produto,
        precoId: produto,
        centavos,
        intervalo,
        cada,
        criada: r.criada,
        fim: r.fim,
        cancelada: r.cancelada,
      })
    );
  }
  return { subs, produtos };
}

// Assinaturas do Stripe que o nosso banco já dá como canceladas. Se alguma
// segue ativa lá, o cartão do cliente ainda vai ser cobrado.
const SQL_CANCELADAS_NO_BANCO = `
  SELECT external_subscription_id AS id FROM public.user_subscriptions
   WHERE status = 'cancelled' AND external_subscription_id LIKE 'sub\\_%'
  UNION
  SELECT external_subscription_id FROM public.monitor_subscriptions
   WHERE status = 'cancelled' AND external_subscription_id LIKE 'sub\\_%'`;

export function canceladasSoAqui(stripeSubs, idsCancelados) {
  const ids = new Set(idsCancelados);
  return stripeSubs.filter(
    (s) => RENDE.has(s.status) && ids.has(s.id) && !s.cancel_at_period_end && !s.cancel_at
  );
}

async function leAssinaturasPix() {
  const { Client } = await import("pg");
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: /sslmode=disable/.test(process.env.DATABASE_URL || "") ? false : { rejectUnauthorized: false },
    statement_timeout: 30000,
  });
  await client.connect();
  try {
    const monitor = await client.query(SQL_PIX_MONITOR, [STATUS_PAGOS]);
    const planos = await client.query(SQL_PIX_PLANOS);
    const canceladas = await client.query(SQL_CANCELADAS_NO_BANCO);
    return { ...montaPix(monitor.rows, planos.rows), canceladas: canceladas.rows.map((r) => r.id) };
  } finally {
    await client.end().catch(() => {});
  }
}

// ---------------------------------------------------------------- handler

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  // DIAGNÓSTICO TEMPORÁRIO: só contagens. O Pix Automático entra nas transações?
  if (searchParams.get("debug") === "pixauto") {
    const { Client } = await import("pg");
    const client = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: /sslmode=disable/.test(process.env.DATABASE_URL || "") ? false : { rejectUnauthorized: false },
      statement_timeout: 18000,
    });
    await client.connect();
    const o = `WITH o AS (
      SELECT 'plano' AS tipo, order_id::text AS oid, pix_order_id::text AS pid, user_id::text AS uid, amount_cents, COALESCE(paid_at, created_at) AS em FROM public.subscription_checkout_orders WHERE status='paid' AND payment_method='pix_auto'
      UNION ALL SELECT 'monitor', order_id::text, pix_order_id::text, user_id::text, amount_cents, COALESCE(paid_at, created_at) FROM public.monitor_checkout_orders WHERE status='paid' AND payment_method='pix_auto')`;
    const q = {
      porUsuario: [`${o} SELECT o.tipo, count(*)::int AS pedidos, sum(o.amount_cents)::int AS centavos,
          count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.transactions t WHERE t."userId"::text=o.uid AND t.amount=o.amount_cents AND lower(btrim(t.status))=ANY($1::text[]) AND t."createdAt" BETWEEN o.em-interval '2 days' AND o.em+interval '2 days'))::int AS com_transacao_mesmo_valor,
          count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.transactions t WHERE t."userId"::text=o.uid))::int AS usuario_tem_alguma_transacao
          FROM o GROUP BY 1`, [STATUS_PAGOS]],
      porMetadata: [`${o} SELECT o.tipo, count(DISTINCT o.oid)::int AS pedidos_citados, count(DISTINCT t.id)::int AS transacoes, string_agg(DISTINCT lower(t.status), ',') AS status
          FROM o JOIN public.transactions t ON t."createdAt" BETWEEN o.em-interval '2 days' AND o.em+interval '2 days' AND (t."orderId"=o.oid OR t."orderId"=o.pid OR t.metadata::text LIKE '%'||o.oid||'%') GROUP BY 1`, []],
      controleCartao: [`SELECT count(*)::int AS pedidos, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.transactions t WHERE t."orderId"=o.order_id::text AND lower(btrim(t.status))=ANY($1::text[])))::int AS com_transacao FROM public.subscription_checkout_orders o WHERE status='paid' AND payment_method='subscription'`, [STATUS_PAGOS]],
      controleCartaoUsuario: [`SELECT count(*)::int AS pedidos, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.transactions t WHERE t."userId"::text=o.user_id::text AND t.amount=o.amount_cents AND lower(btrim(t.status))=ANY($1::text[]) AND t."createdAt" BETWEEN o.created_at-interval '2 days' AND o.created_at+interval '2 days'))::int AS com_transacao FROM public.subscription_checkout_orders o WHERE status='paid' AND payment_method='subscription'`, [STATUS_PAGOS]],
      cicloWoovi: [`SELECT status, count(*)::int AS n, min(created_at)::date AS de, min(current_period_end)::date AS primeiro_fim FROM public.user_subscriptions WHERE external_subscription_id ILIKE 'woov%' GROUP BY 1`, []],
    };
    const out = {};
    try {
      for (const [k, [sql, args]] of Object.entries(q)) {
        try { out[k] = (await client.query(sql, args)).rows; } catch (e) { out[k] = { erro: String(e.message).slice(0, 150) }; }
      }
    } finally { await client.end().catch(() => {}); }
    return NextResponse.json(out, { headers: { "Cache-Control": "no-store" } });
  }
  const hoje = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
  const ate = searchParams.get("to") || hoje;
  let de = searchParams.get("from");
  if (!de) {
    const d = new Date(`${ate}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - (Number(searchParams.get("dias") || 30) - 1));
    de = d.toISOString().slice(0, 10);
  }
  const semCache = { "Cache-Control": "no-store" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || de > ate) {
    return NextResponse.json(
      { erro: "Período inválido: use from e to no formato AAAA-MM-DD." },
      { status: 400, headers: semCache }
    );
  }

  const chave = process.env.STRIPE_KEY_PROCESSO;
  if (!chave) {
    return NextResponse.json(
      { erro: "STRIPE_KEY_PROCESSO não configurada." },
      { status: 400, headers: semCache }
    );
  }

  const avisos = [];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45000);

  try {
    const pixP = process.env.DATABASE_URL
      ? leAssinaturasPix().catch((e) => {
          avisos.push(`Não consegui ler as assinaturas Pix do banco: ${String(e?.message || e).slice(0, 160)}`);
          return { subs: [], produtos: new Map() };
        })
      : Promise.resolve({ subs: [], produtos: new Map(), semBanco: true });
    const [subs, prods, fats, pix] = await Promise.all([
      lista("/subscriptions", { status: "all" }, chave, ctrl.signal),
      lista("/products", {}, chave, ctrl.signal),
      lista(
        "/invoices",
        {
          status: "paid",
          "created[gte]": inicioDoDia(de),
          "created[lte]": fimDoDia(ate),
        },
        chave,
        ctrl.signal
      ),
      pixP,
    ]);

    if (subs.truncado) {
      avisos.push(
        `Mais de ${MAX_PAGINAS * 100} assinaturas no Stripe — a leitura parou no limite e os ` +
          `totais estão incompletos.`
      );
    }
    if (fats.truncado) {
      avisos.push(
        `Mais de ${MAX_PAGINAS * 100} faturas pagas no período — o caixa está incompleto. ` +
          `Escolha um período menor.`
      );
    }

    const produtos = new Map(prods.itens.map((p) => [p.id, p.name]));
    for (const [k, v] of pix.produtos) produtos.set(k, v);
    if (pix.semBanco) avisos.push("DATABASE_URL não configurada: as assinaturas Pix ficaram de fora.");
    const stripeSubs = subs.itens;
    subs.itens = [...stripeSubs, ...pix.subs];
    const bloco = montaAssinaturas(subs.itens, produtos, de, ate);
    // Cartão × Pix Automático (cobram sozinhos) × Pix avulso (pagou adiantado)
    const resumoMeio = (lista) => {
      const b = montaAssinaturas(lista, produtos, de, ate);
      return { ...b.agora, ...b.movimento };
    };
    bloco.porMeio = {
      // o que cobra sozinho: é o MRR de verdade
      recorrente: resumoMeio([...stripeSubs, ...pix.subs.filter((s) => s.meio === "pix_auto")]),
      cartao: resumoMeio(stripeSubs),
      pixAuto: resumoMeio(pix.subs.filter((s) => s.meio === "pix_auto")),
      pixAvulso: resumoMeio(pix.subs.filter((s) => s.meio === "pix_avulso")),
    };
    const reais = (v) => r2(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    const soltas = canceladasSoAqui(stripeSubs, pix.canceladas || []);
    if (soltas.length) {
      avisos.push(
        `${soltas.length} assinatura(s) cancelada(s) no nosso sistema seguem ativas no Stripe e vão ` +
          `cobrar o cartão de novo: ` +
          soltas.map((s) => `${s.id} (${reais(mensalDaAssinatura(s))} por mês)`).join(", ") +
          `. Elas ainda entram no MRR. Confira e cancele no Stripe.`
      );
    }
    const caixa = montaCaixa(fats.itens);
    const mensal = montaMensal(subs.itens, produtos, hoje);

    if (bloco.planos.some((p) => p.aCancelar > 0)) {
      avisos.push(
        `${bloco.agora.aCancelar} assinatura(s) ativa(s) já têm cancelamento marcado: ainda ` +
          `contam no MRR, mas ${r2(bloco.agora.mrrACancelar).toLocaleString("pt-BR", {
            style: "currency",
            currency: "BRL",
          })} por mês saem quando o ciclo atual acabar.`
      );
    }

    return NextResponse.json(
      {
        periodo: { de, ate },
        ...bloco,
        caixa,
        mensal,
        totalNoStripe: subs.itens.length,
        avisos,
        geradoEm: new Date().toISOString(),
      },
      { headers: semCache }
    );
  } catch (e) {
    return NextResponse.json(
      {
        erro:
          e?.name === "AbortError"
            ? "O Stripe não respondeu a tempo."
            : String(e?.message || e),
      },
      { status: 502, headers: semCache }
    );
  } finally {
    clearTimeout(timer);
  }
}
