"use client";

// app/components/useAutoRefresh.js
//
// Atualização automática: chama `fn` a cada 15 minutos enquanto a aba está
// visível. Aba escondida não gasta chamada; ao voltar para ela, se o prazo já
// passou, atualiza na hora. O botão "atualizar" de cada tela continua valendo
// para quando não der para esperar.

import { useEffect, useRef } from "react";

export const AUTO_REFRESH_MS = 15 * 60 * 1000;

export function useAutoRefresh(fn, ms = AUTO_REFRESH_MS) {
  // sempre a versão mais nova de `fn`, sem reiniciar o relógio a cada render
  const atual = useRef(fn);
  atual.current = fn;

  useEffect(() => {
    let ultimo = Date.now();
    const seVenceu = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - ultimo < ms) return;
      ultimo = Date.now();
      atual.current();
    };
    // Confere a cada 30 s em vez de um timer de 15 min: computador que dormiu
    // ou aba que ficou em segundo plano atrasam timers longos.
    const t = setInterval(seVenceu, 30000);
    document.addEventListener("visibilitychange", seVenceu);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", seVenceu);
    };
  }, [ms]);
}
