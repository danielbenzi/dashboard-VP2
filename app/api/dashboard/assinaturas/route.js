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
    ciclo: cada > 1 ? `${cada} ${ciclo}s` : ciclo,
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
      churn: ativasNoInicio > 0 ? encerradas / ativasNoInicio : null,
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

// ---------------------------------------------------------------- handler

// Diagnóstico TEMPORÁRIO: só nomes de tabelas/colunas e contagens, nenhum dado de cliente.
async function diagnosticoPix() {
  const { Client } = await import("pg");
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: /sslmode=disable/.test(process.env.DATABASE_URL || "") ? false : { rejectUnauthorized: false },
    statement_timeout: 30000,
  });
  await client.connect();
  try {
    const { rows: tabs } = await client.query(`
      SELECT c.table_schema AS s, c.table_name AS t,
             string_agg(c.column_name || ':' || c.data_type, ', ' ORDER BY c.ordinal_position) AS cols
        FROM information_schema.columns c
       WHERE c.table_schema NOT IN ('pg_catalog','information_schema')
         AND c.table_name ~* '(subscri|assinat|recorr|plan|billing|woovi|charge|cobran|checkout)'
       GROUP BY 1, 2 ORDER BY 1, 2`);
    const out = [];
    for (const t of tabs) {
      const nome = `"${t.s}"."${t.t}"`;
      let n = null;
      const extra = {};
      try {
        n = (await client.query(`SELECT reltuples::bigint AS n FROM pg_class WHERE oid = $1::regclass`, [nome])).rows[0]?.n;
        if (t.cols.includes("created") && Number(n) > 300000) { out.push({ tabela: `${t.s}.${t.t}`, linhas: n, colunas: t.cols }); continue; }
        await client.query("SET statement_timeout = 4000");
        for (const col of ["status", "provider", "gateway", "interval", "plan", "plan_id", "frequency", "type", "kind", "payment_method", "method"]) {
          if (new RegExp(`(^|, )${col}:`).test(t.cols)) {
            const { rows } = await client.query(
              `SELECT left(${col}::text, 40) AS v, count(*)::int AS n FROM ${nome} GROUP BY 1 ORDER BY 2 DESC LIMIT 12`
            );
            extra[col] = rows;
          }
        }
      } catch (e) {
        extra.erro = String(e.message).slice(0, 120);
      }
      out.push({ tabela: `${t.s}.${t.t}`, linhas: n, colunas: t.cols, valores: extra });
    }
    return out;
  } finally {
    await client.end().catch(() => {});
  }
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  if (searchParams.get("debug") === "pix2") {
    const { Client } = await import("pg");
    const client = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: /sslmode=disable/.test(process.env.DATABASE_URL || "") ? false : { rejectUnauthorized: false },
      statement_timeout: 20000,
    });
    await client.connect();
    const q = {
      planos: `SELECT id, segment, display_name, price_cents_monthly, price_cents_annual, is_active FROM public.subscription_plans ORDER BY id`,
      monitor: `SELECT product_type_id, billing_mode, source, status, (external_subscription_id IS NOT NULL) AS tem_ext,
                       left(coalesce(external_subscription_id,''), 4) AS ext_pref, count(*)::int AS n,
                       min(created_at)::date AS de, max(created_at)::date AS ate,
                       count(*) FILTER (WHERE expires_at < now())::int AS vencidas,
                       count(*) FILTER (WHERE next_billing_at IS NOT NULL)::int AS com_proxima
                  FROM public.monitor_subscriptions GROUP BY 1,2,3,4,5,6 ORDER BY n DESC`,
      monitorMeta: `SELECT k, count(*)::int AS n FROM public.monitor_subscriptions, jsonb_object_keys(CASE WHEN jsonb_typeof(metadata)='object' THEN metadata ELSE '{}'::jsonb END) k GROUP BY 1 ORDER BY 2 DESC LIMIT 30`,
      renov: `SELECT r.billing_mode, s.product_type_id, r.amount_cents, count(*)::int AS n, min(r.created_at)::date AS de, max(r.created_at)::date AS ate
                FROM public.monitor_subscription_renewals r LEFT JOIN public.monitor_subscriptions s ON s.id = r.subscription_id
               GROUP BY 1,2,3 ORDER BY n DESC LIMIT 30`,
      user: `SELECT plan_id, status, billing_cycle, left(coalesce(external_subscription_id,''), 4) AS ext_pref, count(*)::int AS n,
                    min(created_at)::date AS de, max(created_at)::date AS ate,
                    count(*) FILTER (WHERE current_period_end < now())::int AS periodo_vencido
               FROM public.user_subscriptions GROUP BY 1,2,3,4 ORDER BY n DESC`,
      userMeta: `SELECT k, count(*)::int AS n FROM public.user_subscriptions, jsonb_object_keys(CASE WHEN jsonb_typeof(metadata)='object' THEN metadata ELSE '{}'::jsonb END) k GROUP BY 1 ORDER BY 2 DESC LIMIT 30`,
      userMetaVals: `SELECT k, left(metadata->>k, 30) AS v, count(*)::int AS n FROM public.user_subscriptions, unnest(ARRAY['payment_method','provider','source','billing_mode','method','gateway']) k WHERE metadata ? k GROUP BY 1,2 ORDER BY 3 DESC LIMIT 30`,
      checkout: `SELECT plan_id, billing_cycle, payment_method, status, amount_cents, count(*)::int AS n FROM public.subscription_checkout_orders GROUP BY 1,2,3,4,5 ORDER BY n DESC LIMIT 40`,
      monitorCheckout: `SELECT product_code, payment_method, status, amount_cents, count(*)::int AS n FROM public.monitor_checkout_orders GROUP BY 1,2,3,4 ORDER BY n DESC`,
    };
    const out = {};
    try {
      for (const [k, sql] of Object.entries(q)) {
        try { out[k] = (await client.query(sql)).rows; } catch (e) { out[k] = { erro: String(e.message).slice(0, 150) }; }
      }
    } finally { await client.end().catch(() => {}); }
    return NextResponse.json(out, { headers: { "Cache-Control": "no-store" } });
  }
  if (searchParams.get("debug") === "pix") {
    try {
      return NextResponse.json({ tabelas: await diagnosticoPix() }, { headers: { "Cache-Control": "no-store" } });
    } catch (e) {
      return NextResponse.json({ erro: String(e?.message || e) }, { status: 500 });
    }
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
    const [subs, prods, fats] = await Promise.all([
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
    const bloco = montaAssinaturas(subs.itens, produtos, de, ate);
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
