// app/api/push/cron/route.js
//
// Chamado pelo Vercel Cron algumas vezes por dia (vercel.json). Em cada
// chamada confere e manda, no máximo uma vez cada:
//   resumo diário   -> a partir das 8h: ontem e o mês contra a meta
//   marco de vendas -> receita de hoje passou de mais um múltiplo de R$ 10 mil
//   ROAS baixo      -> a partir das 11h, ROAS de hoje abaixo do alvo (1,4x)
//   ritmo da meta   -> a projeção do mês cruzou a meta (para baixo ou para cima)
// O que já foi avisado fica em push/estado.json, no Vercel Blob.
//
// Os números vêm das próprias rotas do dashboard, chamadas aqui dentro (sem
// passar pela rede), então são os mesmos da tela.

import { NextResponse } from "next/server";
import { GET as dashboard } from "../../dashboard/route";
import { enviaTodos, gravaEstado, leEstado, pushConfigurado } from "../../../lib/push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const TZ = "America/Sao_Paulo";
const ROAS_ALVO = Number(process.env.ROAS_ALVO || 1.4) || 1.4;
const MARCO = Number(process.env.PUSH_MARCO_RECEITA || 10000) || 10000;
const GASTO_MIN_ROAS = 500; // não alerta ROAS com gasto pequeno demais para valer

const agoraBR = () => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date()).map((x) => [x.type, x.value])
  );
  return { dia: `${p.year}-${p.month}-${p.day}`, hora: Number(p.hour) };
};
const addDias = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const brl = (v) =>
  Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const mil = (v) => `R$ ${Math.round(v / 1000)} mil`;
const pct = (v) => `${Math.round(v * 100)}%`;
const x = (v) => (v == null ? "—" : `${v.toFixed(2).replace(".", ",")}x`);

async function chama(qs) {
  const r = await dashboard(new Request(`https://interno/api/dashboard?${qs}`));
  const j = await r.json();
  if (!r.ok || j.erro) throw new Error(j.erro || `dashboard ${r.status}`);
  return j;
}

export async function GET(request) {
  const semCache = { "Cache-Control": "no-store" };
  // ?simular=1: calcula o que seria enviado agora, sem enviar nem gravar
  // estado. Serve para conferir as mensagens; não expõe nada além do que a
  // própria tela do dashboard já mostra.
  const simular = new URL(request.url).searchParams.get("simular") === "1";
  // Com CRON_SECRET configurado, a Vercel manda "Authorization: Bearer <segredo>".
  // Sem ele, aceita só o agendador da Vercel (o deploy já fica atrás do login
  // da Vercel, e cada alerta sai no máximo uma vez por dia).
  const segredo = process.env.CRON_SECRET;
  const autorizado = segredo
    ? request.headers.get("authorization") === `Bearer ${segredo}`
    : /vercel-cron/i.test(request.headers.get("user-agent") || "");
  if (!autorizado && !simular) {
    return NextResponse.json({ erro: "não autorizado" }, { status: 401, headers: semCache });
  }
  if (!pushConfigurado()) {
    return NextResponse.json({ erro: "push não configurado" }, { status: 503, headers: semCache });
  }

  const { dia, hora } = agoraBR();
  const ontem = addDias(dia, -1);
  const estado = simular ? { ...(await leEstado().catch(() => ({}))) } : await leEstado();
  if (estado.dia !== dia) {
    estado.dia = dia;
    estado.resumo = false;
    estado.marco = 0;
    estado.roas = false;
  }

  const enviados = [];
  const manda = async (tipo, payload) => {
    if (simular) return void enviados.push({ tipo, ...payload });
    const r = await enviaTodos({ ...payload, tag: `${tipo}-${dia}` });
    enviados.push({ tipo, ...r });
  };
  const erros = [];

  const querResumo = hora >= 8 && !estado.resumo;
  const [hoje, proj, dOntem] = await Promise.all([
    chama(`from=${dia}&to=${dia}&comparar=0`).catch((e) => (erros.push(`hoje: ${e.message}`), null)),
    chama("projecao=1").catch((e) => (erros.push(`projeção: ${e.message}`), null)),
    querResumo
      ? chama(`from=${ontem}&to=${ontem}&comparar=0`).catch((e) => (erros.push(`ontem: ${e.message}`), null))
      : null,
  ]);

  // ritmo da meta: % da meta que o mês fecha no ritmo atual (dia da semana e feriados)
  let ritmo = null;
  if (proj && proj.meta && proj.meta.revenue > 0 && proj.cenarios && proj.cenarios[0]) {
    ritmo = proj.cenarios[0].revenue / proj.meta.revenue;
  }

  // 1. resumo diário
  if (querResumo && dOntem && dOntem.total) {
    const t = dOntem.total;
    const take = (t.revenue || 0) - (t.spend || 0);
    const real = proj && proj.realizado && proj.meta ? proj.realizado.revenue / proj.meta.revenue : null;
    const linhaMes =
      real != null && ritmo != null
        ? ` Mês: ${pct(real)} da meta realizado, fecha em ${pct(ritmo)} no ritmo atual.`
        : "";
    await manda("resumo", {
      title: `Resumo de ontem · ${brl(t.revenue)}`,
      body: `Take rate ${brl(take)} · lucro líquido ${brl(t.net)} · ROAS ${x(t.roas)}.${linhaMes}`,
      url: "/",
    });
    estado.resumo = true;
  }

  if (hoje && hoje.total) {
    const t = hoje.total;
    // 2. marco de vendas
    const nivel = Math.floor((t.revenue || 0) / MARCO) * MARCO;
    if (nivel > 0 && nivel > (estado.marco || 0)) {
      await manda("marco", {
        title: `Vendas de hoje passaram de ${mil(nivel)}`,
        body: `Receita ${brl(t.revenue)} até agora · ROAS ${x(t.roas)}.`,
        url: "/",
      });
      estado.marco = nivel;
    }
    // 3. ROAS abaixo do alvo
    if (hora >= 11 && !estado.roas && (t.spend || 0) >= GASTO_MIN_ROAS && t.roas != null && t.roas < ROAS_ALVO) {
      await manda("roas", {
        title: `ROAS de hoje em ${x(t.roas)}, abaixo de ${x(ROAS_ALVO)}`,
        body: `Gasto ${brl(t.spend)} · receita ${brl(t.revenue)} até agora. Veja as campanhas.`,
        url: "/campanhas",
      });
      estado.roas = true;
    }
  }

  // 4. ritmo da meta cruzou 100%
  if (ritmo != null) {
    const status = ritmo >= 1 ? "acima" : "abaixo";
    if (estado.meta && estado.meta !== status) {
      await manda("meta", {
        title: status === "abaixo" ? "Projeção do mês caiu abaixo da meta" : "Projeção do mês passou a meta",
        body: `No ritmo atual o mês fecha em ${pct(ritmo)} da meta de receita (${brl(proj.cenarios[0].revenue)} de ${brl(proj.meta.revenue)}).`,
        url: "/",
      });
    }
    estado.meta = status;
  }

  if (!simular) await gravaEstado(estado);
  return NextResponse.json({ dia, hora, enviados, erros, estado }, { headers: semCache });
}
