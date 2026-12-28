// TEMPORÁRIO: por que o Pix Automático difere da Woovi. Só leitura, só
// contagens, status e datas; nenhum id nem dado de cliente.
import { NextResponse } from "next/server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  const { Client } = await import("pg");
  const c = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: /sslmode=disable/.test(process.env.DATABASE_URL || "") ? false : { rejectUnauthorized: false },
    statement_timeout: 20000,
  });
  const q = {
    monitorLinhas: `SELECT s.status, s.product_type_id AS prod, s.started_at::date AS inicio, s.expires_at::date AS vence, s.cancelled_at::date AS cancelada,
        (s.expires_at < now()) AS vencida, left(COALESCE(s.external_subscription_id,''),5) AS ext,
        count(*) OVER (PARTITION BY s.user_id, s.product_type_id)::int AS autos_mesmo_cliente_produto,
        (SELECT count(*) FROM public.monitor_subscriptions x WHERE x.user_id=s.user_id AND x.product_type_id=s.product_type_id AND x.billing_mode='pix_2_months')::int AS avulsos_do_cliente
        FROM public.monitor_subscriptions s WHERE s.billing_mode='pix_automatic_monthly' ORDER BY s.started_at`,
    planoLinhas: `SELECT u.status, u.plan_id, u.billing_cycle AS ciclo, u.created_at::date AS inicio, u.current_period_end::date AS vence, u.cancelled_at::date AS cancelada,
        left(COALESCE(u.external_subscription_id,''),6) AS ext, count(*) OVER (PARTITION BY u.user_id)::int AS linhas_do_cliente
        FROM public.user_subscriptions u WHERE u.external_subscription_id ILIKE 'woov%' ORDER BY u.created_at`,
    distintos: `SELECT count(*)::int AS linhas, count(DISTINCT external_subscription_id)::int AS ids FROM (
        SELECT external_subscription_id FROM public.monitor_subscriptions WHERE billing_mode='pix_automatic_monthly'
        UNION ALL SELECT external_subscription_id FROM public.user_subscriptions WHERE external_subscription_id ILIKE 'woov%') x`,
    pedidosPlano: `SELECT payment_method, status, count(*)::int AS n, min(created_at)::date AS de, max(created_at)::date AS ate FROM public.subscription_checkout_orders WHERE payment_method='pix_auto' GROUP BY 1,2`,
    colsMonitorPedido: `SELECT string_agg(column_name, ', ') AS cols FROM information_schema.columns WHERE table_name='monitor_checkout_orders'`,
    pagosPorDia: `SELECT created_at::date AS dia, count(*)::int AS n FROM public.subscription_checkout_orders WHERE payment_method='pix_auto' AND status='paid' GROUP BY 1 ORDER BY 1`,
    outrosWoovi: `SELECT billing_mode, status, count(*)::int AS n FROM public.monitor_subscriptions WHERE external_subscription_id ILIKE 'woov%' OR billing_mode ILIKE '%auto%' GROUP BY 1,2`,
    tabelasComWoovi: `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public' AND (column_name ~* 'woovi|openpix|pix_auto|recurr' OR table_name ~* 'woovi|openpix|pix_auto|recurr') LIMIT 60`,
    avulsoJuntado: `SELECT count(*)::int AS ativas_linhas, count(DISTINCT (user_id, product_type_id))::int AS ativas_cliente_produto FROM public.monitor_subscriptions
        WHERE billing_mode='pix_2_months' AND status NOT IN ('cancelled','expired') AND (expires_at IS NULL OR expires_at >= now() - interval '3 days')`,
  };
  const out = { agora: new Date().toISOString() };
  try {
    await c.connect();
    await c.query("SET default_transaction_read_only = on");
    for (const [k, s] of Object.entries(q)) {
      try { out[k] = (await c.query(s)).rows; } catch (e) { out[k] = { erro: String(e.message).slice(0, 120) }; }
    }
  } finally { await c.end().catch(() => {}); }
  return NextResponse.json(out, { headers: { "Cache-Control": "no-store" } });
}
