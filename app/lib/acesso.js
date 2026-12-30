// app/lib/acesso.js
//
// Senha única do dashboard. Env: DASHBOARD_SENHA (Vercel).
// Depois de entrar, o navegador guarda um cookie assinado com a própria senha:
// trocar a senha no Vercel (e publicar de novo) derruba todas as sessões.
// Usa só Web Crypto, porque o middleware roda no Edge.

export const COOKIE = "vp_acesso";
export const DIAS = 90;

const enc = new TextEncoder();
async function hmac(chave, texto) {
  const k = await crypto.subtle.importKey("raw", enc.encode(chave), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const b = await crypto.subtle.sign("HMAC", k, enc.encode(texto));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
// Compara sem revelar, pelo tempo, em que posição difere.
function igual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function mesmoSegredo(recebido, esperado) {
  if (!esperado || typeof recebido !== "string") return false;
  return igual(await hmac("comparar", recebido), await hmac("comparar", esperado));
}

export async function criaSessao(senha, agora = Date.now()) {
  const vence = agora + DIAS * 86400000;
  return `${vence}.${await hmac(senha, `sessao:${vence}`)}`;
}

export async function sessaoValida(valor, senha, agora = Date.now()) {
  if (!senha || !valor) return false;
  const [vence, assinatura] = String(valor).split(".");
  if (!/^\d{13}$/.test(vence || "") || Number(vence) < agora || !assinatura) return false;
  return igual(assinatura, await hmac(senha, `sessao:${vence}`));
}

// Só caminho interno: "//site.com" e "/\site.com" levariam para fora.
export function caminhoSeguro(v) {
  const s = String(v || "/");
  return /^\/(?![/\\])[^\\\s]*$/.test(s) && !s.startsWith("/entrar") && !s.startsWith("/api/") ? s : "/";
}
