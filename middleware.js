// middleware.js
//
// Tudo no dashboard exige senha, páginas e rotas de dados. Sem a variável
// DASHBOARD_SENHA configurada, ninguém entra (melhor fechado que público).

import { NextResponse } from "next/server";
import { COOKIE, mesmoSegredo, sessaoValida } from "./app/lib/acesso";

// Sem dado nenhum: a tela de senha e o que o iPhone precisa para instalar.
const PUBLICOS = new Set([
  "/entrar",
  "/api/entrar",
  "/logo-verifica-processo.svg",
  "/icon.png",
  "/apple-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/manifest.webmanifest",
  "/sw.js",
]);

export async function middleware(request) {
  const { pathname, search } = request.nextUrl;
  if (PUBLICOS.has(pathname)) return NextResponse.next();
  if (await sessaoValida(request.cookies.get(COOKIE)?.value, process.env.DASHBOARD_SENHA)) {
    return NextResponse.next();
  }
  // Agendador da Vercel: manda "Authorization: Bearer <CRON_SECRET>".
  if (pathname === "/api/push/cron" && process.env.CRON_SECRET) {
    if (await mesmoSegredo(request.headers.get("authorization") || "", `Bearer ${process.env.CRON_SECRET}`)) {
      return NextResponse.next();
    }
  }
  if (pathname.startsWith("/api/")) {
    return NextResponse.json(
      { erro: "Sessão encerrada. Recarregue a página e digite a senha." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  const url = request.nextUrl.clone();
  url.pathname = "/entrar";
  url.search = pathname === "/" && !search ? "" : `?voltar=${encodeURIComponent(pathname + search)}`;
  const r = NextResponse.redirect(url);
  r.headers.set("Cache-Control", "no-store");
  return r;
}

export const config = { matcher: ["/((?!_next/static/).*)"] };
