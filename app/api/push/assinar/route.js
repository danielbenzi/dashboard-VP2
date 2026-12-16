// app/api/push/assinar/route.js
//
// GET    -> chave pública VAPID (o navegador precisa dela para assinar)
// POST   -> guarda a assinatura do aparelho;  ?teste=1 também manda um push de teste
// DELETE -> remove a assinatura do aparelho

import { NextResponse } from "next/server";
import { chavesVapid, enviaPara, pushConfigurado, removeAssinatura, salvaAssinatura, validaAssinatura } from "../../../lib/push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const semCache = { "Cache-Control": "no-store" };
const naoConfigurado = () =>
  NextResponse.json({ erro: "Notificações ainda não configuradas no servidor." }, { status: 503, headers: semCache });

export async function GET() {
  if (!pushConfigurado()) return naoConfigurado();
  const { publicKey } = await chavesVapid();
  return NextResponse.json({ chave: publicKey }, { headers: semCache });
}

export async function POST(request) {
  if (!pushConfigurado()) return naoConfigurado();
  const sub = await request.json().catch(() => null);
  if (!validaAssinatura(sub)) {
    return NextResponse.json({ erro: "Assinatura inválida." }, { status: 400, headers: semCache });
  }
  await salvaAssinatura(sub);
  let teste = null;
  if (new URL(request.url).searchParams.get("teste") === "1") {
    teste = await enviaPara(sub, {
      title: "Notificações ativas",
      body: "Você vai receber o resumo diário e os alertas de meta, ROAS e vendas.",
      url: "/",
      tag: "teste",
    });
  }
  return NextResponse.json({ ok: true, teste }, { headers: semCache });
}

export async function DELETE(request) {
  if (!pushConfigurado()) return naoConfigurado();
  const body = await request.json().catch(() => null);
  if (!body || typeof body.endpoint !== "string") {
    return NextResponse.json({ erro: "Informe o endpoint." }, { status: 400, headers: semCache });
  }
  await removeAssinatura(body.endpoint);
  return NextResponse.json({ ok: true }, { headers: semCache });
}
