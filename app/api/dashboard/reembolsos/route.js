// app/api/dashboard/reembolsos/route.js
//
// Rota independente: /api/dashboard/reembolsos?dias=30
//                    /api/dashboard/reembolsos?from=AAAA-MM-DD&to=AAAA-MM-DD
//
// Reembolsos pela DATA DO REEMBOLSO. SÓ LEITURA: nada é gravado no banco nem
// no Stripe.
//
// Fontes:
//   banco  -> transações com status "refunded" (Pix e cartão).
//   Stripe -> estornos do cartão. Dá a data exata e mostra o que foi
//             estornado lá e não está marcado como reembolso no banco.
//
// Data do reembolso, da melhor para a pior:
//   1. estorno correspondente no Stripe
//   2. metadata (admin_refund_at, refundedAt, stripe_refund.created)
//   3. "updatedAt" da transação, marcada como data estimada
//
// O motivo é texto livre e pode citar cliente: ele nunca sai daqui, só a
// categoria. Também não saem e-mail, nome, telefone nem id.

import { comCache } from "../../../lib/cacheRota";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const TZ = "America/Sao_Paulo";
const DIVISOR = Number(process.env.DB_AMOUNT_DIVISOR || 100) || 1;
const DIA_MS = 86400000;

const r2 = (v) => Number(Number(v).toFixed(2));
const addDias = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const diasEntre = (de, ate) =>
  Math.round((new Date(`${ate}T12:00:00Z`) - new Date(`${de}T12:00:00Z`)) / DIA_MS) + 1;
const diaLocal = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: TZ });

// Aceita ISO, "2026-10-08 12:00:00+00" e segundos/milissegundos. Sem fuso = UTC.
export function leData(v) {
  if (v == null || v === "") return null;
  const s = String(v).trim();
  if (/^\d{10}(\.\d+)?$/.test(s)) return Number(s) * 1000;
  if (/^\d{13}$/.test(s)) return Number(s);
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  let t = s.replace(" ", "T");
  if (t.length === 10) t += "T12:00:00";
  if (/[+-]\d{2}$/.test(t) && t.length > 13) t += ":00";
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(t)) t += "Z";
  const ms = new Date(t).getTime();
  return Number.isFinite(ms) ? ms : null;
}

const CATEGORIAS = [
  ["Cobrança duplicada", /duplic|duas vezes|2x|repetid|em dobro/],
  ["Compra por engano", /engano|errad|equivoc|sem querer/],
  ["Reclamação ou contestação", /procon|reclame|golpe|fraud|contest|chargeback|advogad/],
  ["Arrependimento ou desistência", /arrepend|desist|cancel|nao quer|nao quis/],
  ["Problema na entrega ou no resultado", /nao receb|nao entreg|nao localiz|nao encontr|sem resultado|nao consta|erro|falha|problema|nao funcion|demor|atras|incomplet|bug|indispon|instab/],
  ["Pedido do cliente", /pedido|pediu|solicit|requested_by_customer|cliente/],
];
export function categoriaMotivo(...textos) {
  const t = textos
    .filter(Boolean)
    .join(" ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
  if (!t) return "Sem motivo registrado";
  return CATEGORIAS.find(([, re]) => re.test(t))?.[0] || "Outro motivo";
}

export function meioDe(gw) {
  const g = String(gw || "").toLowerCase();
  if (g.includes("stripe")) return "Cartão · Stripe";
  if (g.includes("woovi") || g.includes("openpix")) return "Pix · Woovi";
  if (g.includes("pushin")) return "Pix · PushinPay";
  if (g.includes("abacate")) return "Pix · AbacatePay";
  return "Não identificado";
}

const M = `(CASE WHEN jsonb_typeof(t."metadata"::jsonb) = 'object' THEN t."metadata"::jsonb ELSE '{}'::jsonb END)`;
const PRODUTO = `COALESCE(NULLIF(btrim(t."productName"::text), ''), 'sem produto')`;
const ST = `lower(btrim(t."status"::text))`;
const PI = `substring(COALESCE(t."orderId"::text, '') || ' ' || ${M}::text from 'pi_[A-Za-z0-9]{14,}')`;
const PAGO_EM = `COALESCE(t."paidAt", t."createdAt")`;
const iso = (c) => `to_char(${c}, 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

export const SQL_REEMBOLSADAS = `
  SELECT t."id"::text AS id, t."amount"::numeric AS centavos, ${PRODUTO} AS produto,
         COALESCE(${M} ->> 'provider', ${M} ->> 'refund_gateway') AS gw,
         ${iso(PAGO_EM)} AS pago_em, ${iso(`t."updatedAt"`)} AS atualizado_em,
         ${M} ->> 'admin_refund_at' AS admin_em, ${M} ->> 'refundedAt' AS refunded_at,
         ${M} -> 'stripe_refund' ->> 'created' AS stripe_em,
         concat_ws(' ', ${M} ->> 'admin_refund_reason', ${M} ->> 'refund_reason', ${M} ->> 'admin_refund_note') AS motivo,
         ${PI} AS pi
    FROM public.transactions t
   WHERE ${ST} = 'refunded'`;

// Vendas pagas no cartão, só para achar a venda de cada estorno do Stripe.
export const SQL_CARTAO = `
  SELECT t."id"::text AS id, t."amount"::numeric AS centavos, ${PRODUTO} AS produto,
         ${iso(PAGO_EM)} AS pago_em, ${PI} AS pi
    FROM public.transactions t
   WHERE ${ST} = ANY(ARRAY['paid','approved']) AND upper(COALESCE(${M} ->> 'provider', '')) = 'STRIPE'
     AND t."amount" > 0`;

// Vendas pagas por dia e produto (reembolsada também foi paga um dia).
export const SQL_VENDAS = `
  SELECT to_char((${PAGO_EM} AT TIME ZONE 'UTC') AT TIME ZONE '${TZ}', 'YYYY-MM-DD') AS dia, ${PRODUTO} AS produto,
         count(*)::int AS n, sum(t."amount")::numeric AS centavos
    FROM public.transactions t
   WHERE ${ST} = ANY(ARRAY['paid','approved','refunded']) AND t."amount" > 0
   GROUP BY 1, 2`;

// Junta as duas fontes numa lista só, sem contar o mesmo estorno duas vezes.
export function juntaFontes(reembolsadas, cartao, estornos, agora = Date.now()) {
  // vários estornos parciais da mesma cobrança viram um
  const porPi = new Map();
  for (const e of estornos) {
    if (["failed", "canceled"].includes(e.status)) continue;
    const k = e.payment_intent || e.charge || e.id;
    const x = porPi.get(k) || { pi: k, centavos: 0, em: 0, motivo: e.reason };
    x.centavos += Number(e.amount) || 0;
    x.em = Math.max(x.em, Number(e.created) * 1000);
    porPi.set(k, x);
  }
  const restantes = new Set(porPi.values());

  const itens = [];
  let zerados = 0;
  const linhas = reembolsadas.map((r) => {
    const pago = leData(r.pago_em);
    const cand = [r.admin_em, r.refunded_at, r.stripe_em]
      .map(leData)
      .find((ms) => ms && ms <= agora + DIA_MS && (!pago || ms >= pago - DIA_MS));
    return { r, pago, exata: cand || null, em: cand || leData(r.atualizado_em) || pago, est: null };
  });
  // 1º pelo código do pagamento; 2º por mesmo valor e data próxima
  for (const l of linhas) {
    const e = l.r.pi && porPi.get(l.r.pi);
    if (e && restantes.has(e)) {
      l.est = e;
      restantes.delete(e);
    }
  }
  for (const l of linhas) {
    if (l.est || !/stripe/i.test(l.r.gw || "")) continue;
    const e = [...restantes]
      .filter((x) => x.centavos === Number(l.r.centavos) && Math.abs(x.em - l.em) < 3 * DIA_MS)
      .sort((a, b) => Math.abs(a.em - l.em) - Math.abs(b.em - l.em))[0];
    if (e) {
      l.est = e;
      restantes.delete(e);
    }
  }
  const data = { exata: 0, estimada: 0, conferidas: 0, conferidasMesmoDia: 0 };
  for (const l of linhas) {
    const centavos = l.est ? l.est.centavos : Number(l.r.centavos);
    if (!(centavos > 0)) {
      zerados++;
      continue;
    }
    const exata = l.est?.em || l.exata;
    const atualizado = leData(l.r.atualizado_em);
    if (exata && atualizado) {
      data.conferidas++;
      if (diaLocal(exata) === diaLocal(atualizado)) data.conferidasMesmoDia++;
    }
    data[exata ? "exata" : "estimada"]++;
    const em = exata || l.em;
    itens.push({
      dia: diaLocal(em),
      em,
      valor: centavos / DIVISOR,
      produto: l.r.produto,
      meio: meioDe(l.est ? "stripe" : l.r.gw),
      motivo: categoriaMotivo(l.r.motivo, l.est?.motivo),
      diasAte: l.pago ? Math.max(0, (em - l.pago) / DIA_MS) : null,
      estimada: !exata,
      soNoStripe: false,
    });
  }
  // Estornado no Stripe e não marcado no banco
  const vendaPi = new Map(cartao.filter((c) => c.pi).map((c) => [c.pi, c]));
  for (const e of restantes) {
    const v = vendaPi.get(e.pi);
    const pago = v ? leData(v.pago_em) : null;
    itens.push({
      dia: diaLocal(e.em),
      em: e.em,
      valor: e.centavos / 100,
      produto: v?.produto || "Venda não localizada no banco",
      meio: "Cartão · Stripe",
      motivo: categoriaMotivo(e.motivo),
      diasAte: pago ? Math.max(0, (e.em - pago) / DIA_MS) : null,
      estimada: false,
      soNoStripe: true,
      aindaPaga: Boolean(v),
    });
  }
  itens.sort((a, b) => b.em - a.em);
  return { itens, zerados, data };
}

const mediana = (v) => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const soma = (l) => ({ n: l.length, valor: r2(l.reduce((a, x) => a + x.valor, 0)) });

export function montaReembolsos(itens, vendasBrutas, de, ate) {
  const vendas = vendasBrutas.map((v) => ({
    dia: v.dia,
    produto: v.produto,
    n: Number(v.n),
    valor: Number(v.centavos) / DIVISOR,
  }));
  const somaVendas = (l) => l.reduce((a, v) => ({ n: a.n + v.n, valor: a.valor + v.valor }), { n: 0, valor: 0 });
  const entre = (l, a, b) => l.filter((x) => x.dia >= a && x.dia <= b);
  const resumo = (a, b) => {
    const r = entre(itens, a, b);
    const s = soma(r);
    const v = somaVendas(entre(vendas, a, b));
    return {
      ...s,
      ticket: s.n ? r2(s.valor / s.n) : null,
      vendas: v.n,
      receita: r2(v.valor),
      taxa: v.n ? s.n / v.n : null,
      taxaValor: v.valor ? s.valor / v.valor : null,
      medianaDias: mediana(r.filter((x) => x.diasAte != null).map((x) => x.diasAte)),
    };
  };
  const n = diasEntre(de, ate);
  const antes = { de: addDias(de, -n), ate: addDias(de, -1) };
  const lista = entre(itens, de, ate);
  const vendasP = entre(vendas, de, ate);

  const agrupa = (chave) => {
    const g = new Map();
    for (const x of lista) g.set(x[chave], [...(g.get(x[chave]) || []), x]);
    return [...g].map(([k, l]) => ({ nome: k, ...soma(l) })).sort((a, b) => b.valor - a.valor || b.n - a.n);
  };
  const produtos = agrupa("produto").map((p) => {
    const v = somaVendas(vendasP.filter((x) => x.produto === p.nome));
    return { ...p, vendas: v.n, taxa: v.n ? p.n / v.n : null };
  });

  const serie = [];
  for (let d = de; d <= ate; d = addDias(d, 1)) serie.push({ date: d, ...soma(entre(itens, d, d)) });

  const meses = [...new Set(itens.map((x) => x.dia.slice(0, 7)))].sort();
  const mensal = [];
  if (meses.length) {
    const fim = meses[meses.length - 1];
    for (let m = meses[0]; m <= fim; m = addDias(`${m}-28`, 5).slice(0, 7)) {
      mensal.push({ mes: m, ...resumo(`${m}-01`, `${m}-31`) });
    }
  }
  return {
    periodo: { de, ate },
    periodoAnterior: antes,
    atual: resumo(de, ate),
    anterior: resumo(antes.de, antes.ate),
    produtos,
    meios: agrupa("meio"),
    motivos: agrupa("motivo"),
    serie,
    mensal,
    lista: lista.slice(0, 100).map((x) => ({
      dia: x.dia,
      valor: r2(x.valor),
      produto: x.produto,
      meio: x.meio,
      motivo: x.motivo,
      diasAte: x.diasAte,
      estimada: x.estimada,
      soNoStripe: x.soNoStripe,
    })),
    estimadasNoPeriodo: lista.filter((x) => x.estimada).length,
    soNoStripe: {
      ...soma(lista.filter((x) => x.soNoStripe)),
      aindaPagas: soma(lista.filter((x) => x.soNoStripe && x.aindaPaga)),
    },
  };
}

async function estornosStripe(chave) {
  const itens = [];
  let depois = null;
  for (let p = 0; p < 40; p++) {
    const u = new URL("https://api.stripe.com/v1/refunds");
    u.searchParams.set("limit", "100");
    if (depois) u.searchParams.set("starting_after", depois);
    const res = await fetch(u, {
      headers: { Authorization: `Bearer ${chave}` },
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
    });
    const j = await res.json().catch(() => null);
    if (!res.ok) throw new Error(j?.error?.message || `HTTP ${res.status}`);
    itens.push(...(j?.data || []));
    if (!j?.has_more || !j.data.length) break;
    depois = j.data[j.data.length - 1].id;
  }
  return itens;
}

async function gerar(request) {
  const semCache = { "Cache-Control": "no-store" };
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ erro: "DATABASE_URL não configurada." }, { status: 400, headers: semCache });
  }
  const { searchParams } = new URL(request.url);
  const hoje = diaLocal(Date.now());
  const dias = Math.min(365, Math.max(1, Number(searchParams.get("dias")) || 30));
  const ate = searchParams.get("to") || hoje;
  const de = searchParams.get("from") || addDias(ate, -(dias - 1));
  const valida = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(new Date(`${s}T12:00:00Z`).getTime());
  if (!valida(de) || !valida(ate) || de > ate || diasEntre(de, ate) > 800) {
    return NextResponse.json({ erro: "Período inválido." }, { status: 400, headers: semCache });
  }

  const { Client } = await import("pg");
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: /sslmode=disable/.test(process.env.DATABASE_URL || "") ? false : { rejectUnauthorized: false },
    statement_timeout: 60000,
  });
  const avisos = [];
  const chave = process.env.STRIPE_KEY_PROCESSO;
  const stripe = (chave ? estornosStripe(chave) : Promise.reject(new Error("chave não configurada"))).catch((e) => {
    avisos.push(`Estornos do Stripe não vieram (${String(e?.message || e).slice(0, 140)}); o cartão mostra só o que está no banco.`);
    return [];
  });
  try {
    await client.connect();
    await client.query("SET default_transaction_read_only = on");
    const reemb = await client.query(SQL_REEMBOLSADAS);
    const cartao = await client.query(SQL_CARTAO);
    const vendas = await client.query(SQL_VENDAS);
    const { itens, zerados, data } = juntaFontes(reemb.rows, cartao.rows, await stripe);
    return NextResponse.json(
      { ...montaReembolsos(itens, vendas.rows, de, ate), zerados, datas: data, avisos, geradoEm: new Date().toISOString() },
      { headers: semCache }
    );
  } catch (e) {
    return NextResponse.json({ erro: String(e?.message || e) }, { status: 500, headers: semCache });
  } finally {
    await client.end().catch(() => {});
  }
}

// Cache curto e uma consulta só por período: ver app/lib/cacheRota.js.
export const GET = comCache(gerar);
