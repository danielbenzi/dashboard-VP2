// app/api/dashboard/upsells/route.js
//
// Rota independente: /api/dashboard/upsells?from=AAAA-MM-DD&to=AAAA-MM-DD
//
// Quantos UPSELLS foram pagos no período, na mesma base das transações da
// Visão geral: a view de pagas, pela data de pagamento.
//
// DUAS CONTAS, porque respondem perguntas diferentes:
//
//   comprouDepois -> venda paga de quem já tinha OUTRA compra paga nas 24 h
//                    anteriores (mesmo userId). É o upsell no sentido de venda
//                    extra para quem já estava comprando.
//
//   marcados      -> o que o checkout marca como upsell nos metadados. Pega
//                    quase todo produto que não é a Consulta Jurídica, mesmo
//                    comprado direto de uma landing, então é bem maior.
//
// Marcações aceitas (todas contam):
//   externalReference começa com UPSELL_
//   checkout_source contém "upsell" (ex.: movements-upsell-inline)
//   source contém "upsell" (ex.: hub_credit_upsell)
// `sinais` mostra quantas vendas cada marcação pegou, para conferência.
//
// Só contagens e valores saem daqui; nenhum dado de cliente.

import { comCache } from "../../../lib/cacheRota";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const TZ = "America/Sao_Paulo";
const VIEW = process.env.DB_PAID_VIEW || "public.vw_transactions_paid";
const DIVISOR = Number(process.env.DB_VIEW_AMOUNT_DIVISOR || 1) || 1;
const r2 = (v) => Number(Number(v).toFixed(2));
const addDias = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const diasEntre = (de, ate) =>
  Math.round((new Date(`${ate}T12:00:00Z`) - new Date(`${de}T12:00:00Z`)) / 86400000) + 1;

export const JANELA_HORAS = Number(process.env.UPSELL_JANELA_HORAS || 24) || 24;

// $1 de, $2 ate. Lê um dia a mais para trás: a compra anterior de quem
// comprou logo no primeiro dia do período pode ter sido na véspera.
export const SQL_UPSELLS = (view = VIEW, divisor = DIVISOR, horas = JANELA_HORAS) => {
  const m = `(CASE WHEN jsonb_typeof("metadata"::jsonb) = 'object' THEN "metadata"::jsonb ELSE '{}'::jsonb END)`;
  return `
    WITH lida AS (
      SELECT *,
             lag("paidAtBr") OVER (PARTITION BY "userId" ORDER BY "paidAtBr", "id") AS anterior
        FROM ${view}
       WHERE "paidAtBr" >= ($1::timestamp - interval '${horas} hours')
         AND "paidAtBr" <  ($2::timestamp + interval '1 day')
    ),
    base AS (
      SELECT ("userId" IS NOT NULL AND anterior IS NOT NULL
              AND anterior >= "paidAtBr" - interval '${horas} hours')              AS depois,
             COALESCE(NULLIF(btrim("productName"::text), ''), 'sem produto')      AS produto,
             (COALESCE(${m} ->> 'externalReference', '') ILIKE 'UPSELL\\_%')      AS ref,
             (COALESCE(${m} ->> 'checkout_source', '') ILIKE '%upsell%')         AS origem_checkout,
             (COALESCE(${m} ->> 'source', '') ILIKE '%upsell%')                  AS origem,
             COALESCE(NULLIF(btrim(${m} ->> 'upsell_type_name'), ''),
                      NULLIF(btrim("productName"::text), ''), 'sem produto')     AS tipo,
             (COALESCE("amount", 0)::numeric / ${divisor})                       AS valor
        FROM lida
       WHERE "paidAtBr" >= $1::timestamp
    )
    SELECT ref, origem_checkout, origem, depois,
           CASE WHEN ref OR origem_checkout OR origem THEN tipo END AS tipo,
           CASE WHEN depois THEN produto END AS produto,
           count(*)::int AS vendas, COALESCE(sum(valor), 0) AS receita
      FROM base
     GROUP BY 1, 2, 3, 4, 5, 6`;
};

export function montaUpsells(linhas) {
  const t = { vendas: 0, receita: 0 };
  const u = { vendas: 0, receita: 0 };
  const sinais = { externalReference: 0, checkout_source: 0, source: 0 };
  const tipos = new Map();
  const d = { vendas: 0, receita: 0 };
  const produtos = new Map();
  for (const l of linhas) {
    const n = Number(l.vendas) || 0;
    const v = Number(l.receita) || 0;
    t.vendas += n;
    t.receita += v;
    if (l.depois) {
      d.vendas += n;
      d.receita += v;
      const x = produtos.get(l.produto) || { produto: l.produto, vendas: 0, receita: 0 };
      x.vendas += n;
      x.receita += v;
      produtos.set(l.produto, x);
    }
    if (!(l.ref || l.origem_checkout || l.origem)) continue;
    u.vendas += n;
    u.receita += v;
    if (l.ref) sinais.externalReference += n;
    if (l.origem_checkout) sinais.checkout_source += n;
    if (l.origem) sinais.source += n;
    const x = tipos.get(l.tipo) || { tipo: l.tipo, vendas: 0, receita: 0 };
    x.vendas += n;
    x.receita += v;
    tipos.set(l.tipo, x);
  }
  return {
    comprouDepois: {
      janelaHoras: JANELA_HORAS,
      vendas: d.vendas,
      receita: r2(d.receita),
      fatiaVendas: t.vendas > 0 ? d.vendas / t.vendas : null,
      fatiaReceita: t.receita > 0 ? d.receita / t.receita : null,
      porProduto: [...produtos.values()]
        .map((x) => ({ ...x, receita: r2(x.receita) }))
        .sort((a, b) => b.receita - a.receita),
    },
    transacoes: t.vendas,
    receitaTotal: r2(t.receita),
    upsells: u.vendas,
    receita: r2(u.receita),
    fatiaVendas: t.vendas > 0 ? u.vendas / t.vendas : null,
    fatiaReceita: t.receita > 0 ? u.receita / t.receita : null,
    ticket: u.vendas > 0 ? r2(u.receita / u.vendas) : null,
    porTipo: [...tipos.values()]
      .map((x) => ({ ...x, receita: r2(x.receita) }))
      .sort((a, b) => b.receita - a.receita),
    sinais,
  };
}

async function gerar(request) {
  const semCache = { "Cache-Control": "no-store" };
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ erro: "DATABASE_URL não configurada." }, { status: 400, headers: semCache });
  }
  const { searchParams } = new URL(request.url);
  const hoje = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
  const ate = searchParams.get("to") || hoje;
  const de = searchParams.get("from") || `${ate.slice(0, 7)}-01`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || de > ate) {
    return NextResponse.json({ erro: "Período inválido." }, { status: 400, headers: semCache });
  }
  const n = diasEntre(de, ate);
  const antes = { de: addDias(de, -n), ate: addDias(de, -1) };

  const { Client } = await import("pg");
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: /sslmode=disable/.test(process.env.DATABASE_URL || "") ? false : { rejectUnauthorized: false },
    statement_timeout: 120000,
  });
  try {
    await client.connect();
    const sql = SQL_UPSELLS();
    const [atual, anterior] = await Promise.all([
      client.query(sql, [de, ate]),
      client.query(sql, [antes.de, antes.ate]),
    ]);
    const a = montaUpsells(anterior.rows);
    return NextResponse.json(
      {
        periodo: { de, ate },
        periodoAnterior: antes,
        ...montaUpsells(atual.rows),
        anterior: {
          upsells: a.upsells,
          receita: a.receita,
          fatiaVendas: a.fatiaVendas,
          comprouDepois: { vendas: a.comprouDepois.vendas, receita: a.comprouDepois.receita },
        },
        geradoEm: new Date().toISOString(),
      },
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
