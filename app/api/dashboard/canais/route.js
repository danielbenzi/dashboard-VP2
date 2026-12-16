// app/api/dashboard/canais/route.js
//
// Rota independente: /api/dashboard/canais?from=AAAA-MM-DD&to=AAAA-MM-DD
//
// Vendas por CANAL de origem, lidas da tabela de transações pela data de
// criação (conversão = pagas ÷ criadas, como na página de Produtos).
//
// O canal sai do que o checkout grava nos metadados da transação:
//   WhatsApp   -> metadata.source = 'marketing-whatsapp', ou UTM com "whatsapp"
//   E-mail     -> attribution.utm.source = sendinblue/brevo, ou medium = email…
//   Google Ads -> attribution.utm.medium = cpc, ou um click id (gclid/gbraid/wbraid)
//   Outros     -> qualquer outra UTM (ex.: chatgpt, ig)
//   Sem origem -> nada disso
// A ordem importa: uma venda que voltou por e-mail e ainda carrega um gclid
// antigo conta como e-mail, que foi o último toque.
//
// Nada de dado pessoal sai daqui: só contagens, valores, canal, campanha de
// e-mail/WhatsApp e produto.

import { comCache } from "../../../lib/cacheRota";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const TZ = "America/Sao_Paulo";
const listaEnv = (n, p) =>
  (process.env[n] || p).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const STATUS_PAGOS = listaEnv("DB_STATUS_PAGOS", "paid,approved");
const STATUS_IGNORA = listaEnv("DB_STATUS_IGNORA", "refunded,chargeback");
const DIVISOR = Number(process.env.DB_AMOUNT_DIVISOR || 100) || 1;

const r2 = (v) => Number(Number(v).toFixed(2));
const addDias = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const diasEntre = (de, ate) =>
  Math.round((new Date(`${ate}T12:00:00Z`) - new Date(`${de}T12:00:00Z`)) / 86400000) + 1;

export const CANAIS = ["E-mail", "WhatsApp", "Google Ads", "Outros", "Sem origem"];

// SQL de uma linha por cobrança criada no período, já com o canal.
// $1 de, $2 ate, $3 status ignorados, $4 status pagos
export function buildCanaisSql(tabela = "public.transactions", divisor = DIVISOR) {
  const m = `(CASE WHEN jsonb_typeof("metadata"::jsonb) = 'object' THEN "metadata"::jsonb ELSE '{}'::jsonb END)`;
  const utm = (k) => `lower(btrim(COALESCE(${m} -> 'attribution' -> 'utm' ->> '${k}', '')))`;
  const tem = (k) => `NULLIF(btrim(COALESCE(${m} ->> '${k}', ${m} -> 'attribution' ->> '${k}', '')), '') IS NOT NULL`;
  const origem = `lower(btrim(COALESCE(${m} ->> 'source', '')))`;
  const ts = `(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE '${TZ}')`;
  const st = `lower(btrim("status"::text))`;
  return `
    SELECT
      CASE
        WHEN ${origem} LIKE '%whatsapp%' OR ${utm("source")} LIKE '%whatsapp%'
          OR ${utm("medium")} LIKE '%whatsapp%'                          THEN 'WhatsApp'
        WHEN ${utm("source")} IN ('sendinblue', 'brevo')
          OR ${utm("medium")} LIKE 'email%'                              THEN 'E-mail'
        WHEN ${utm("medium")} = 'cpc' OR ${tem("gclid")} OR ${tem("gbraid")}
          OR ${tem("wbraid")}                                            THEN 'Google Ads'
        WHEN ${utm("source")} <> '' OR ${utm("medium")} <> ''            THEN 'Outros'
        ELSE 'Sem origem'
      END                                                                AS canal,
      NULLIF(btrim(${m} -> 'attribution' -> 'utm' ->> 'campaign'), '')    AS campanha,
      -- WhatsApp não manda UTM de campanha: o identificador é o da oferta
      NULLIF(btrim(COALESCE(${m} ->> 'marketing_offer_id', '')), '')      AS oferta,
      NULLIF(btrim(${utm("source")}), '')                                AS fonte,
      COALESCE(NULLIF(btrim("productName"::text), ''), 'sem produto')    AS produto,
      (${st} = ANY($4::text[]))                                          AS paga,
      (COALESCE("amount", 0)::numeric / ${divisor})                      AS valor
    FROM ${tabela}
    WHERE ${ts} >= $1::timestamp
      AND ${ts} <  ($2::timestamp + interval '1 day')
      AND NOT (${st} = ANY($3::text[]))`;
}

const zero = () => ({ criadas: 0, pagas: 0, receita: 0 });
const soma = (a, l) => {
  a.criadas++;
  if (l.paga) {
    a.pagas++;
    a.receita += Number(l.valor) || 0;
  }
  return a;
};
const fecha = (o) => ({
  criadas: o.criadas,
  pagas: o.pagas,
  receita: r2(o.receita),
  conversao: o.criadas > 0 ? o.pagas / o.criadas : null,
  ticket: o.pagas > 0 ? r2(o.receita / o.pagas) : null,
});

// Campanha que aparece na tela. Google Ads grava o id numérico da campanha:
// esses ficam agrupados, porque o detalhe por campanha do Google já está na
// página de Campanhas.
const rotuloCampanha = (canal, l) => {
  // WhatsApp: o código da oferta é único por envio (uma pessoa), não por
  // campanha, então não agrupa nada. Só há campanha se o link vier com UTM;
  // sem ela, a oferta é identificada pelo produto oferecido.
  if (canal === "WhatsApp") return l.campanha || null;
  if (canal === "E-mail") return l.campanha || "(sem nome de campanha)";
  if (canal === "Outros") return l.fonte || "(sem fonte)";
  return null;
};

export function montaCanais(linhas, anteriores) {
  const total = zero();
  const porCanal = new Map(CANAIS.map((c) => [c, zero()]));
  const porCampanha = new Map(); // canal|campanha
  const porProduto = new Map(); // canal|produto
  const pega = (m, k) => m.get(k) || m.set(k, zero()).get(k);

  for (const l of linhas) {
    soma(total, l);
    soma(pega(porCanal, l.canal), l);
    const camp = rotuloCampanha(l.canal, l);
    if (camp) soma(pega(porCampanha, `${l.canal}|${camp}`), l);
    soma(pega(porProduto, `${l.canal}|${l.produto}`), l);
  }

  const antes = new Map(CANAIS.map((c) => [c, zero()]));
  const totalAntes = zero();
  for (const l of anteriores || []) {
    soma(totalAntes, l);
    soma(pega(antes, l.canal), l);
  }

  const filhos = (mapa, canal) =>
    [...mapa.entries()]
      .filter(([k]) => k.startsWith(`${canal}|`))
      .map(([k, v]) => ({ nome: k.slice(canal.length + 1), ...fecha(v) }))
      .sort((a, b) => b.receita - a.receita || b.criadas - a.criadas);

  const canais = CANAIS.map((canal) => {
    const v = porCanal.get(canal);
    const a = antes.get(canal);
    return {
      canal,
      ...fecha(v),
      fatiaReceita: total.receita > 0 ? v.receita / total.receita : null,
      anterior: a.criadas > 0 ? fecha(a) : null,
      campanhas: filhos(porCampanha, canal),
      produtos: filhos(porProduto, canal),
    };
  });

  return {
    total: { ...fecha(total), anterior: totalAntes.criadas > 0 ? fecha(totalAntes) : null },
    canais,
  };
}

async function gerar(request) {
  const { searchParams } = new URL(request.url);
  const semCache = { "Cache-Control": "no-store" };
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ erro: "DATABASE_URL não configurada." }, { status: 400, headers: semCache });
  }
  const hoje = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
  const ate = searchParams.get("to") || hoje;
  const de = searchParams.get("from") || `${ate.slice(0, 7)}-01`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || de > ate) {
    return NextResponse.json(
      { erro: "Período inválido: use from e to no formato AAAA-MM-DD." },
      { status: 400, headers: semCache }
    );
  }
  const n = diasEntre(de, ate);
  const antes = { de: addDias(de, -n), ate: addDias(de, -1) };
  const tabela = process.env.DB_TX_TABLE || "public.transactions";

  const { Client } = await import("pg");
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: /sslmode=disable/.test(process.env.DATABASE_URL || "") ? false : { rejectUnauthorized: false },
  });
  try {
    await client.connect();
    const sql = buildCanaisSql(tabela);
    const p = (x) => [x.de, x.ate, STATUS_IGNORA, STATUS_PAGOS];
    const [atual, anterior] = await Promise.all([
      client.query(sql, p({ de, ate })),
      client.query(sql, p(antes)),
    ]);
    return NextResponse.json(
      {
        periodo: { de, ate, dias: n },
        periodoAnterior: antes,
        ...montaCanais(atual.rows, anterior.rows),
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
