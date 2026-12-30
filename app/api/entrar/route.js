// app/api/entrar/route.js
//
// POST senha=…&voltar=/pagina -> confere a senha e grava o cookie de sessão
// POST sair=1                 -> apaga o cookie

import { NextResponse } from "next/server";
import { COOKIE, DIAS, caminhoSeguro, criaSessao, mesmoSegredo } from "../../lib/acesso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Location relativo: vale em qualquer endereço do deploy.
const vai = (para) =>
  new NextResponse(null, { status: 303, headers: { Location: para, "Cache-Control": "no-store" } });
const cookie = { httpOnly: true, secure: true, sameSite: "lax", path: "/" };

export async function POST(request) {
  const f = await request.formData().catch(() => null);
  if (f?.get("sair") === "1") {
    const r = vai("/entrar");
    r.cookies.set(COOKIE, "", { ...cookie, maxAge: 0 });
    return r;
  }
  const senha = process.env.DASHBOARD_SENHA;
  const voltar = caminhoSeguro(f?.get("voltar"));
  if (!senha) return vai("/entrar?erro=config");
  if (!(await mesmoSegredo(String(f?.get("senha") || "").trim(), senha))) {
    await new Promise((ok) => setTimeout(ok, 1000)); // atrasa tentativa em série
    return vai(`/entrar?erro=senha&voltar=${encodeURIComponent(voltar)}`);
  }
  const r = vai(voltar);
  r.cookies.set(COOKIE, await criaSessao(senha), { ...cookie, maxAge: DIAS * 86400 });
  return r;
}
