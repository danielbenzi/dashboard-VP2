// app/lib/cacheRota.js
//
// Cache curto para as rotas pesadas do dashboard.
//
// Por quê: a página dispara várias consultas pesadas ao mesmo tempo (ao abrir
// e a cada atualização automática), e o mesmo período costuma ser pedido de
// novo por outra aba, pelo celular ou pelo alerta agendado. Sem cache, cada
// pedido refaz tudo no banco e no Windsor, as consultas disputam o banco e
// algumas passam do tempo limite da função.
//
// Como funciona (por instância da função, em memória):
//   - respostas 200 ficam guardadas por `ttlMs`, pela URL (sem o parâmetro `_`);
//   - pedidos iguais que chegam enquanto o primeiro ainda roda esperam por ele
//     em vez de abrir outra consulta;
//   - `?fresco=1` ou `?refresh=1` (botão "atualizar") ignoram o cache.

const MAX_ITENS = 60;

function chave(request) {
  const u = new URL(request.url);
  u.searchParams.delete("_");
  u.searchParams.delete("fresco");
  u.searchParams.delete("refresh");
  u.searchParams.sort();
  return `${u.pathname}?${u.searchParams.toString()}`;
}

function resposta(guardada, origem) {
  const headers = new Headers(guardada.headers);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Cache-Dashboard", origem);
  return new Response(guardada.corpo, { status: guardada.status, headers });
}

export function comCache(handler, { ttlMs = 4 * 60 * 1000 } = {}) {
  const prontas = new Map(); // chave -> { quando, status, headers, corpo }
  const rodando = new Map(); // chave -> Promise<guardada>

  return async function GET(request, ...resto) {
    if (request.method && request.method !== "GET") return handler(request, ...resto);
    const k = chave(request);
    const sp = new URL(request.url).searchParams;
    const fresco = sp.get("fresco") === "1" || sp.get("refresh") === "1";

    if (!fresco) {
      const p = prontas.get(k);
      if (p && Date.now() - p.quando < ttlMs) return resposta(p, "HIT");
      const r = rodando.get(k);
      if (r) {
        try {
          return resposta(await r, "ESPERA");
        } catch {
          /* o primeiro falhou: tenta de novo abaixo */
        }
      }
    }

    const tarefa = (async () => {
      const res = await handler(request, ...resto);
      const corpo = await res.text();
      const g = {
        quando: Date.now(),
        status: res.status,
        headers: [...res.headers.entries()],
        corpo,
      };
      if (res.status === 200) {
        prontas.set(k, g);
        if (prontas.size > MAX_ITENS) prontas.delete(prontas.keys().next().value);
      }
      return g;
    })();
    rodando.set(k, tarefa);
    try {
      return resposta(await tarefa, "MISS");
    } finally {
      if (rodando.get(k) === tarefa) rodando.delete(k);
    }
  };
}
