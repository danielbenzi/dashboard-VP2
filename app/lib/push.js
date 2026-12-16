// app/lib/push.js
//
// Notificações push do app instalado (iPhone/Android/desktop).
// Os aparelhos que ativaram as notificações ficam no Vercel Blob (store
// privado), um arquivo por aparelho em push/subs/. O estado dos alertas
// (o que já foi avisado hoje) fica em push/estado.json.
// O que se guarda de cada aparelho é só o endereço anônimo de push que o
// navegador entrega; nenhum dado pessoal.

import { createHash } from "node:crypto";
import { del, get, list, put } from "@vercel/blob";
import { generateVAPIDKeys, sendNotification, setVapidDetails } from "web-push";

const PASTA = "push/subs/";
const ESTADO = "push/estado.json";

const CHAVES = "push/vapid.json";

export function pushConfigurado() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

// Chaves VAPID (identificam este servidor para o serviço de push). Se não
// vierem por variável de ambiente, o próprio servidor gera o par uma vez e
// guarda no Blob privado: a chave privada nunca sai do servidor.
let chaves = null;
export async function chavesVapid() {
  if (chaves) return chaves;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    chaves = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
    return chaves;
  }
  let k = await leJson(CHAVES).catch(() => null);
  if (!k || !k.publicKey || !k.privateKey) {
    k = generateVAPIDKeys();
    // allowOverwrite: false -> se dois pedidos gerarem ao mesmo tempo, vale o primeiro
    await put(CHAVES, JSON.stringify(k), {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: false,
      contentType: "application/json",
    }).catch(() => {});
    k = (await leJson(CHAVES).catch(() => null)) || k;
  }
  chaves = { publicKey: k.publicKey, privateKey: k.privateKey };
  return chaves;
}

let vapidOk = false;
async function vapid() {
  if (vapidOk) return;
  const k = await chavesVapid();
  setVapidDetails(process.env.VAPID_SUBJECT || "https://dashboard-vp-2.vercel.app", k.publicKey, k.privateKey);
  vapidOk = true;
}

const nomeDe = (endpoint) => `${PASTA}${createHash("sha256").update(endpoint).digest("hex").slice(0, 32)}.json`;

async function leJson(pathname) {
  const r = await get(pathname, { access: "private", useCache: false });
  if (!r || !r.stream) return null;
  const txt = await new Response(r.stream).text();
  try {
    return JSON.parse(txt);
  } catch {
    return null;
  }
}

async function gravaJson(pathname, obj) {
  await put(pathname, JSON.stringify(obj), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}

export function validaAssinatura(s) {
  return (
    s &&
    typeof s.endpoint === "string" &&
    /^https:\/\//.test(s.endpoint) &&
    s.endpoint.length < 1000 &&
    s.keys &&
    typeof s.keys.p256dh === "string" &&
    typeof s.keys.auth === "string"
  );
}

export async function salvaAssinatura(s) {
  const limpa = { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
  await gravaJson(nomeDe(s.endpoint), { ...limpa, criadoEm: new Date().toISOString() });
}

export async function removeAssinatura(endpoint) {
  await del(nomeDe(endpoint)).catch(() => {});
}

export async function listaAssinaturas() {
  const subs = [];
  let cursor;
  do {
    const r = await list({ prefix: PASTA, cursor, limit: 1000 });
    for (const b of r.blobs) {
      const s = await leJson(b.pathname).catch(() => null);
      if (validaAssinatura(s)) subs.push(s);
    }
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  return subs;
}

// Envia para uma assinatura; apaga a que o serviço de push diz não existir mais.
export async function enviaPara(sub, payload) {
  await vapid();
  try {
    await sendNotification(sub, JSON.stringify(payload), { TTL: 6 * 3600, urgency: "normal" });
    return true;
  } catch (e) {
    if (e && (e.statusCode === 404 || e.statusCode === 410)) await removeAssinatura(sub.endpoint);
    return false;
  }
}

export async function enviaTodos(payload) {
  const subs = await listaAssinaturas();
  const ok = await Promise.all(subs.map((s) => enviaPara(s, payload)));
  return { aparelhos: subs.length, entregues: ok.filter(Boolean).length };
}

export async function leEstado() {
  return (await leJson(ESTADO).catch(() => null)) || {};
}

export async function gravaEstado(e) {
  await gravaJson(ESTADO, e);
}
