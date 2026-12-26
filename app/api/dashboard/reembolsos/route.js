// app/api/dashboard/reembolsos/route.js
//
// TEMPORÁRIO: descobre como o banco registra reembolso. Só nomes de tabela e
// coluna, nomes de campo, status e contagens; nenhum valor de campo sai daqui.

import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const RE = "refund|reembols|estorn|chargeback|dispute|devol";

export async function GET() {
  const { Client } = await import("pg");
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: /sslmode=disable/.test(process.env.DATABASE_URL || "") ? false : { rejectUnauthorized: false },
    statement_timeout: 25000,
  });
  await client.connect();
  const q = {
    tabelas: `SELECT table_name, string_agg(column_name || ':' || data_type, ', ' ORDER BY ordinal_position) AS cols
                FROM information_schema.columns WHERE table_schema='public' AND table_name ~* '${RE}' GROUP BY 1`,
    colunas: `SELECT table_name, column_name, data_type FROM information_schema.columns
                WHERE table_schema='public' AND column_name ~* '${RE}' AND table_name !~* '${RE}'`,
    linhas: `SELECT relname, reltuples::bigint AS n FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','v','m') AND relname ~* '${RE}'`,
    status: `SELECT lower(btrim(status)) AS status, count(*)::int AS n, sum(amount)::bigint AS centavos, min("createdAt")::date AS de, max("createdAt")::date AS ate
                FROM public.transactions GROUP BY 1 ORDER BY 2 DESC LIMIT 25`,
    refundedPorMes: `SELECT to_char("createdAt",'YYYY-MM') AS mes, lower(btrim(status)) AS status, left(coalesce(metadata::jsonb->>'provider','?'),16) AS gw, count(*)::int AS n, sum(amount)::bigint AS centavos,
                count("paidAt")::int AS com_paid_at FROM public.transactions WHERE lower(btrim(status)) ~ '${RE}' GROUP BY 1,2,3 ORDER BY 1`,
    chaves: `SELECT lower(btrim(t.status)) AS status, k AS chave, jsonb_typeof(t.metadata::jsonb->k) AS tipo, count(*)::int AS n, count(DISTINCT t.metadata::jsonb->>k)::int AS distintos,
                min(t."createdAt")::date AS de, max(t."createdAt")::date AS ate
                FROM public.transactions t, jsonb_object_keys(CASE WHEN jsonb_typeof(t.metadata::jsonb)='object' THEN t.metadata::jsonb ELSE '{}'::jsonb END) k
                WHERE k ~* '${RE}' GROUP BY 1,2,3 ORDER BY n DESC LIMIT 60`,
    chavesDentro: `SELECT k AS chave, k2 AS dentro, count(*)::int AS n
                FROM public.transactions t, jsonb_object_keys(CASE WHEN jsonb_typeof(t.metadata::jsonb)='object' THEN t.metadata::jsonb ELSE '{}'::jsonb END) k,
                jsonb_object_keys(CASE WHEN jsonb_typeof(t.metadata::jsonb->k)='object' THEN t.metadata::jsonb->k ELSE '{}'::jsonb END) k2
                WHERE k ~* '${RE}' GROUP BY 1,2 ORDER BY 3 DESC LIMIT 60`,
  };
  const out = {};
  try {
    for (const [k, sql] of Object.entries(q)) {
      try {
        out[k] = (await client.query(sql)).rows;
      } catch (e) {
        out[k] = { erro: String(e.message).slice(0, 120) };
      }
    }
  } finally {
    await client.end().catch(() => {});
  }
  return NextResponse.json(out, { headers: { "Cache-Control": "no-store" } });
}
