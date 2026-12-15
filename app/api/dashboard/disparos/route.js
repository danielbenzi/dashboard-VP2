// app/api/dashboard/disparos/route.js
//
// Rota independente: /api/dashboard/disparos?dias=7
//
// DISPAROS de e-mail e WhatsApp por fluxo e por dia, lidos dos logs que as
// réguas do n8n gravam no Postgres:
//   email_marketing_log     abandono, pós-compra, link do resultado, upsell, radar
//   email_nurture_log       nurture (track)
//   whatsapp_marketing_log  WhatsApp pela Twilio (abandono e os próximos fluxos)
//   marketing_offers        ofertas de recompra enviadas por WhatsApp
// Campanhas avulsas do Brevo (newsletter, update de dados) não ficam no banco
// e não aparecem aqui.
//
// DUAS MEDIDAS DE VENDA, que respondem perguntas diferentes:
//   vendas / receita  -> o PRÓPRIO pedido do disparo foi pago depois dele.
//                        Só existe no abandono (e-mail e WhatsApp, pelo
//                        order_id) e na recompra (pela oferta). No abandono o
//                        pedido vai para o ÚLTIMO disparo antes do pagamento,
//                        entre e-mail e WhatsApp, para não contar a mesma
//                        venda em s1, s2 e no WhatsApp.
//   compraram72       -> a pessoa fez qualquer compra paga criada em até 72h
//                        depois do disparo. Vale para todos os fluxos, mas um
//                        mesmo pedido pode aparecer em mais de um fluxo.
// O retomar/{token} reabre a cobrança antiga, que mantém a origem de quando
// foi criada (quase sempre Google Ads). Por isso a venda do abandono não
// aparece como e-mail/WhatsApp em "Vendas por canal"; ela aparece aqui.
//
// WhatsApp: entregues/lidas/falhas vêm de whatsapp_twilio_status (callback da
// Twilio), ligados pelo SID: message_sid no log e provider_ref na oferta.
// Ofertas de recompra: contam como envio as 'sent' e também as 'created' que
// foram abertas ou geraram pedido (chegaram na pessoa por outro caminho).

import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TZ = "America/Sao_Paulo";
const listaEnv = (n, p) =>
  (process.env[n] || p).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const STATUS_PAGOS = listaEnv("DB_STATUS_PAGOS", "paid,approved");
const DIVISOR = Number(process.env.DB_AMOUNT_DIVISOR || 100) || 1;
const JANELAS = [1, 7, 14, 30];

// $1 início (timestamptz), $2 fim exclusivo (timestamptz), $3 status pagos
export const SQL_DISPAROS = `
WITH env AS (
  SELECT 'E-mail'::text AS canal, l.email_type::text AS fluxo, l.sent_at,
         NULLIF(btrim(l.order_id), '') AS order_id, lower(btrim(l.recipient_email)) AS e,
         NULL::text AS user_id, NULL::text AS msg, NULL::text AS oferta, NULL::text AS pedido_oferta
  FROM public.email_marketing_log l
  WHERE l.sent_at >= $1::timestamptz AND l.sent_at < $2::timestamptz
  UNION ALL
  SELECT 'E-mail', 'nurture_' || COALESCE(NULLIF(btrim(n.track), ''), 'geral'), n.sent_at,
         NULL, lower(btrim(n.recipient_email)), NULL, NULL, NULL, NULL
  FROM public.email_nurture_log n
  WHERE n.sent_at >= $1::timestamptz AND n.sent_at < $2::timestamptz
  UNION ALL
  SELECT 'WhatsApp', w.campaign, w.sent_at, NULLIF(btrim(w.transaction_id), ''), NULL, NULL, w.message_sid, NULL, NULL
  FROM public.whatsapp_marketing_log w
  WHERE w.sent_at >= $1::timestamptz AND w.sent_at < $2::timestamptz
  UNION ALL
  SELECT 'WhatsApp', 'recompra_' || o.kind, COALESCE(o.sent_at, o.created_at), NULL, lower(btrim(o.email)), o.user_id::text,
         NULLIF(btrim(o.provider_ref), ''), o.id, COALESCE(NULLIF(btrim(o.paid_order_id), ''), NULLIF(btrim(o.payment_order_id), ''))
  FROM public.marketing_offers o
  WHERE o.channel = 'whatsapp'
    -- 'created' que foi aberta ou gerou pedido também chegou na pessoa
    AND (o.send_status = 'sent' OR o.first_opened_at IS NOT NULL OR o.payment_order_id IS NOT NULL OR o.paid_at IS NOT NULL)
    AND COALESCE(o.sent_at, o.created_at) >= $1::timestamptz AND COALESCE(o.sent_at, o.created_at) < $2::timestamptz
),
uid AS (
  SELECT DISTINCT ON (lower(btrim(u.email))) lower(btrim(u.email)) AS e, u.id::text AS id
  FROM public.users u
  WHERE lower(btrim(u.email)) IN (SELECT DISTINCT e FROM env WHERE e IS NOT NULL AND user_id IS NULL)
  ORDER BY lower(btrim(u.email)), u.id
),
tx_ped AS (
  SELECT DISTINCT ON (t."orderId") t."orderId" AS order_id, t."userId"::text AS user_id,
         (lower(btrim(t.status)) = ANY($3::text[])) AS paga,
         (COALESCE(t."paidAt", t."paymentDate") AT TIME ZONE 'UTC') AS pago_em,
         t.amount
  FROM public.transactions t
  WHERE t."orderId" IN (SELECT order_id FROM env WHERE order_id IS NOT NULL AND (canal = 'WhatsApp' OR fluxo LIKE 'abandono%'))
  ORDER BY t."orderId", (lower(btrim(t.status)) = ANY($3::text[])) DESC, t."createdAt" DESC
),
j AS (
  SELECT env.*,
         COALESCE(env.user_id, tp.user_id, uid.id) AS uid2,
         CASE WHEN tp.paga AND tp.pago_em > env.sent_at THEN tp.pago_em END AS pago_em,
         tp.amount
  FROM env
  LEFT JOIN tx_ped tp ON tp.order_id = env.order_id AND (env.canal = 'WhatsApp' OR env.fluxo LIKE 'abandono%')
  LEFT JOIN uid ON uid.e = env.e
),
ult AS (
  SELECT DISTINCT ON (order_id) order_id, canal, fluxo, sent_at
  FROM j WHERE pago_em IS NOT NULL
  ORDER BY order_id, sent_at DESC
)
SELECT j.canal, j.fluxo,
       to_char((j.sent_at AT TIME ZONE 'America/Sao_Paulo')::date, 'YYYY-MM-DD') AS dia,
       count(*)::int AS envios,
       count(*) FILTER (WHERE s.status IN ('delivered', 'read'))::int AS entregues,
       count(*) FILTER (WHERE s.status = 'read')::int AS lidas,
       count(*) FILTER (WHERE s.status IN ('failed', 'undelivered'))::int AS falhas,
       count(s.message_sid)::int AS com_status,
       (count(u.order_id) + count(rc.valor))::int AS vendas,
       (COALESCE(sum(j.amount) FILTER (WHERE u.order_id IS NOT NULL), 0) + COALESCE(sum(rc.valor), 0))::bigint AS receita_centavos,
       count(c.ok)::int AS compraram72
FROM j
LEFT JOIN ult u ON u.order_id = j.order_id AND u.canal = j.canal AND u.fluxo = j.fluxo AND u.sent_at = j.sent_at
LEFT JOIN public.whatsapp_twilio_status s ON s.message_sid = j.msg
LEFT JOIN LATERAL (
  -- venda da oferta: pedido pago com o id da oferta nos metadados ou o pedido
  -- que a própria oferta registrou (paid_order_id / payment_order_id)
  SELECT sum(x.amount) AS valor FROM (
    SELECT t."orderId", t.amount FROM public.transactions t
    WHERE j.oferta IS NOT NULL AND t.metadata ? 'marketing_offer_id' AND (t.metadata ->> 'marketing_offer_id') = j.oferta
      AND lower(btrim(t.status)) = ANY($3::text[])
    UNION
    SELECT t."orderId", t.amount FROM public.transactions t
    WHERE j.pedido_oferta IS NOT NULL AND t."orderId" = j.pedido_oferta
      AND lower(btrim(t.status)) = ANY($3::text[])
  ) x
  HAVING count(*) > 0
) rc ON true
LEFT JOIN LATERAL (
  SELECT true AS ok FROM public.transactions t
  WHERE j.uid2 IS NOT NULL AND t."userId" = j.uid2
    AND lower(btrim(t.status)) = ANY($3::text[])
    AND (t."createdAt" AT TIME ZONE 'UTC') > j.sent_at
    AND (t."createdAt" AT TIME ZONE 'UTC') <= j.sent_at + interval '72 hours'
  LIMIT 1
) c ON true
GROUP BY 1, 2, 3`;

// Nome de cada fluxo na tela. O que não estiver aqui aparece com o código.
export const NOMES = {
  abandono_pix_s1: "Abandono Pix · 1º e-mail (15 min)",
  abandono_pix_s2: "Abandono Pix · 2º e-mail (6 h)",
  abandono_pix_s3: "Abandono Pix · 3º e-mail (24 h)",
  pagamento_link: "Link do resultado (transacional)",
  pos_compra_p1: "Pós-compra · upsell (D+1)",
  pos_compra_p2: "Pós-compra · crédito (D+3)",
  pos_compra_p3: "Pós-compra · novos processos (D+7)",
  pos_compra_p4: "Pós-compra · p4",
  pos_compra_p5: "Pós-compra · placa (D+10)",
  pos_compra_p7: "Pós-compra · proteção completa",
  pos_compra_p8: "Pós-compra · reconsulta",
  upsell_assinatura: "Upsell assinatura (2+ compras)",
  radar_cpf: "Radar CPF (90d sem comprar)",
  nurture_conv: "Nurture · conversão",
  abandono_pix: "Abandono Pix (WhatsApp)",
  recompra_processo: "Recompra · atualização do processo",
  recompra_mandado: "Recompra · atualização do mandado",
  recompra_processos: "Recompra · novos processos",
};
// Fluxos em que "comprou em 72h" não mede efeito do disparo.
export const TRANSACIONAIS = ["pagamento_link"];

const hojeBR = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const addDias = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const vazio = () => ({
  envios: 0, entregues: 0, lidas: 0, falhas: 0, comStatus: 0,
  vendas: 0, receita: 0, compraram72: 0,
});
const soma = (a, l) => {
  a.envios += l.envios;
  a.entregues += l.entregues;
  a.lidas += l.lidas;
  a.falhas += l.falhas;
  a.comStatus += l.com_status;
  a.vendas += l.vendas;
  a.receita += Number(l.receita_centavos) / DIVISOR;
  a.compraram72 += l.compraram72;
  return a;
};
const fecha = (o) => ({
  ...o,
  receita: Number(o.receita.toFixed(2)),
  taxaEntrega: o.comStatus > 0 ? o.entregues / o.comStatus : null,
  taxaLeitura: o.comStatus > 0 ? o.lidas / o.comStatus : null,
  taxa72: o.envios > 0 ? o.compraram72 / o.envios : null,
});

export function montaDisparos(linhas, de, ate) {
  const dias = [];
  for (let d = de; d <= ate; d = addDias(d, 1)) dias.push(d);

  const canais = new Map(); // canal -> total
  const fluxos = new Map(); // canal|fluxo -> { total, porDia }
  const porDia = new Map(dias.map((d) => [d, { "E-mail": vazio(), WhatsApp: vazio() }]));

  for (const l of linhas) {
    if (!canais.has(l.canal)) canais.set(l.canal, vazio());
    soma(canais.get(l.canal), l);
    const k = `${l.canal}|${l.fluxo}`;
    if (!fluxos.has(k)) fluxos.set(k, { canal: l.canal, fluxo: l.fluxo, total: vazio(), dia: new Map() });
    const f = fluxos.get(k);
    soma(f.total, l);
    f.dia.set(l.dia, (f.dia.get(l.dia) || 0) + l.envios);
    const pd = porDia.get(l.dia);
    if (pd && pd[l.canal]) soma(pd[l.canal], l);
  }

  return {
    canais: ["E-mail", "WhatsApp"].map((c) => ({ canal: c, ...fecha(canais.get(c) || vazio()) })),
    fluxos: [...fluxos.values()]
      .map((f) => ({
        canal: f.canal,
        fluxo: f.fluxo,
        nome: NOMES[f.fluxo] || f.fluxo,
        transacional: TRANSACIONAIS.includes(f.fluxo),
        ...fecha(f.total),
        porDia: dias.map((d) => f.dia.get(d) || 0),
      }))
      .sort((a, b) => (a.canal === b.canal ? b.envios - a.envios : a.canal === "WhatsApp" ? -1 : 1)),
    dias: dias.map((d) => ({
      dia: d,
      email: fecha(porDia.get(d)["E-mail"]),
      whatsapp: fecha(porDia.get(d).WhatsApp),
    })),
  };
}

export async function GET(request) {
  const semCache = { "Cache-Control": "no-store" };
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ erro: "DATABASE_URL não configurada." }, { status: 400, headers: semCache });
  }
  const { searchParams } = new URL(request.url);
  const n = Number(searchParams.get("dias") || 7);
  if (!JANELAS.includes(n)) {
    return NextResponse.json({ erro: `dias deve ser ${JANELAS.join(", ")}.` }, { status: 400, headers: semCache });
  }
  const ate = hojeBR();
  const de = addDias(ate, -(n - 1));
  // meia-noite de Brasília (UTC-3, sem horário de verão desde 2019)
  const inicio = `${de}T00:00:00-03:00`;
  const fim = `${addDias(ate, 1)}T00:00:00-03:00`;

  const { Client } = await import("pg");
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: /sslmode=disable/.test(process.env.DATABASE_URL || "") ? false : { rejectUnauthorized: false },
    statement_timeout: 45000,
  });
  try {
    await client.connect();
    // Diagnóstico temporário do WhatsApp: só nomes de tabela/coluna e contagens.
    if (searchParams.get("debug") === "whatsapp") {
      const q = async (sql, p = []) => {
        try { return (await client.query(sql, p)).rows; } catch (e) { return { erro: String(e?.message || e) }; }
      };
      const out = {};
      if ((searchParams.get("parte") || "1") === "1") {
      out.tabelas = await q(`SELECT table_name FROM information_schema.tables
        WHERE table_schema='public' AND (table_name ILIKE '%whats%' OR table_name ILIKE '%twilio%' OR table_name ILIKE '%offer%' OR table_name ILIKE '%market%' OR table_name ILIKE '%message%' OR table_name ILIKE '%wpp%' OR table_name ILIKE '%zap%') ORDER BY 1`);
      out.colunas = await q(`SELECT table_name, column_name, data_type FROM information_schema.columns
        WHERE table_schema='public' AND table_name IN ('whatsapp_marketing_log','marketing_offers','whatsapp_twilio_status') ORDER BY table_name, ordinal_position`);
      out.logPorDia = await q(`SELECT to_char((sent_at AT TIME ZONE 'America/Sao_Paulo')::date,'YYYY-MM-DD') dia, campaign, count(*)::int n,
          count(NULLIF(btrim(transaction_id),''))::int com_tx
        FROM public.whatsapp_marketing_log WHERE sent_at >= $1::timestamptz GROUP BY 1,2 ORDER BY 1,2`, [inicio]);
      out.ofertasPorDia = await q(`SELECT to_char((COALESCE(sent_at, created_at) AT TIME ZONE 'America/Sao_Paulo')::date,'YYYY-MM-DD') dia, channel, kind, send_status, count(*)::int n
        FROM public.marketing_offers WHERE COALESCE(sent_at, created_at) >= $1::timestamptz GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`, [inicio]);
      out.casamento = await q(`WITH w AS (SELECT NULLIF(btrim(transaction_id),'') tx, sent_at FROM public.whatsapp_marketing_log WHERE sent_at >= $1::timestamptz)
        SELECT count(*)::int envios, count(tx)::int com_tx,
          count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.transactions t WHERE t."orderId" = w.tx))::int bate_order,
          count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.transactions t WHERE t.id::text = w.tx))::int bate_id,
          count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.transactions t WHERE t.metadata->>'externalReference' = w.tx))::int bate_extref,
          count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.transactions t WHERE (t."orderId" = w.tx OR t.id::text = w.tx) AND lower(btrim(t.status)) = ANY($2::text[])))::int pedido_pago,
          count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.transactions t WHERE (t."orderId" = w.tx OR t.id::text = w.tx) AND lower(btrim(t.status)) = ANY($2::text[]) AND COALESCE(t."paidAt", t."paymentDate") > w.sent_at))::int pago_depois,
          count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.transactions t0 JOIN public.transactions t ON t."userId" = t0."userId"
              WHERE (t0."orderId" = w.tx OR t0.id::text = w.tx) AND lower(btrim(t.status)) = ANY($2::text[])
              AND (t."createdAt" AT TIME ZONE 'UTC') > w.sent_at AND (t."createdAt" AT TIME ZONE 'UTC') <= w.sent_at + interval '72 hours'))::int comprou_72h
        FROM w`, [inicio, STATUS_PAGOS]);
      out.txWhatsapp = await q(`SELECT to_char((t."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date,'YYYY-MM-DD') dia,
          COALESCE(t.metadata->>'source','-') src, COALESCE(t.metadata#>>'{attribution,utm,source}','-') utm,
          count(*)::int criadas, count(*) FILTER (WHERE lower(btrim(t.status)) = ANY($2::text[]))::int pagas,
          COALESCE(sum(t.amount) FILTER (WHERE lower(btrim(t.status)) = ANY($2::text[])),0)::bigint centavos
        FROM public.transactions t WHERE t."createdAt" >= ($1::timestamptz AT TIME ZONE 'UTC')
          AND (t.metadata::text ILIKE '%whats%' OR t.metadata::text ILIKE '%wpp%' OR t.metadata::text ILIKE '%marketing_offer%')
        GROUP BY 1,2,3 ORDER BY 1,2,3`, [inicio, STATUS_PAGOS]);
      }
      const parte = searchParams.get("parte") || "1";
      if (parte === "2") {
        out.twilioPorDia = await q(`SELECT to_char((s.created_at AT TIME ZONE 'America/Sao_Paulo')::date,'YYYY-MM-DD') dia, COALESCE(s.context,'-') ctx, s.status, count(*)::int n,
            count(w.message_sid)::int no_log
          FROM public.whatsapp_twilio_status s LEFT JOIN public.whatsapp_marketing_log w ON w.message_sid = s.message_sid
          WHERE s.created_at >= $1::timestamptz GROUP BY 1,2,3 ORDER BY 1,2,3`, [inicio]);
      }
      if (parte === "3") {
        out.colunasBot = await q(`SELECT table_name, column_name, data_type FROM information_schema.columns
          WHERE table_schema='public' AND table_name IN ('whatsapp_bot_chats','whatsapp_bot_messages','whatsapp_bot_tickets') ORDER BY table_name, ordinal_position`);
      }
      if (parte === "4") {
        out.ofertasPagas = await q(`WITH tx AS (
            SELECT t.metadata->>'marketing_offer_id' oid, bool_or(lower(btrim(t.status)) = ANY($2::text[])) pago
            FROM public.transactions t WHERE t."createdAt" >= ($1::timestamptz AT TIME ZONE 'UTC') AND t.metadata ? 'marketing_offer_id' GROUP BY 1)
          SELECT o.kind, o.send_status, count(*)::int n, count(o.paid_at)::int com_paid_at,
            count(o.paid_order_id)::int com_paid_order, count(o.payment_order_id)::int com_payment_order, count(o.first_opened_at)::int abriram,
            count(*) FILTER (WHERE tx.pago)::int meta_pago
          FROM public.marketing_offers o LEFT JOIN tx ON tx.oid = o.id
          WHERE o.channel='whatsapp' AND COALESCE(o.sent_at, o.created_at) >= $1::timestamptz GROUP BY 1,2 ORDER BY 1,2`, [inicio, STATUS_PAGOS]);
      }
      return NextResponse.json(out, { headers: semCache });
    }
    const { rows } = await client.query(SQL_DISPAROS, [inicio, fim, STATUS_PAGOS]);
    return NextResponse.json(
      { periodo: { de, ate, dias: n }, ...montaDisparos(rows, de, ate), geradoEm: new Date().toISOString() },
      { headers: semCache }
    );
  } catch (e) {
    return NextResponse.json({ erro: String(e?.message || e) }, { status: 500, headers: semCache });
  } finally {
    await client.end().catch(() => {});
  }
}
