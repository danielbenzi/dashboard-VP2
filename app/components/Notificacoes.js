"use client";

// app/components/Notificacoes.js
//
// Botão de notificações no topo. No iPhone, o push só funciona com o
// dashboard instalado na Tela de Início (iOS 16.4+) e a permissão precisa
// ser pedida num toque do usuário — por isso é um botão, e não automático.

import { useEffect, useState } from "react";

const b64ParaBytes = (b64) => {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const s = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

function ambiente() {
  if (typeof window === "undefined") return {};
  const ua = navigator.userAgent || "";
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const instalado =
    window.navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
  const suporta = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  return { ios, instalado, suporta };
}

export function Notificacoes() {
  const [env, setEnv] = useState({});
  const [estado, setEstado] = useState("carregando"); // carregando | desligado | ligado | negado | sem-suporte
  const [ajuda, setAjuda] = useState(false);
  const [msg, setMsg] = useState("");
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    const e = ambiente();
    setEnv(e);
    if (!e.suporta) {
      setEstado("sem-suporte");
      return;
    }
    if (Notification.permission === "denied") {
      setEstado("negado");
      return;
    }
    navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => setEstado(sub ? "ligado" : "desligado"))
      .catch(() => setEstado("desligado"));
  }, []);

  async function ligar() {
    setOcupado(true);
    setMsg("");
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        setEstado(perm === "denied" ? "negado" : "desligado");
        return;
      }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const { chave, erro } = await fetch("/api/push/assinar").then((r) => r.json());
      if (!chave) throw new Error(erro || "servidor sem chave");
      const sub =
        (await reg.pushManager.getSubscription()) ||
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ParaBytes(chave) }));
      const r = await fetch("/api/push/assinar?teste=1", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sub.toJSON()),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erro || `erro ${r.status}`);
      setEstado("ligado");
      setMsg("Ativadas. Enviamos uma notificação de teste.");
    } catch (e) {
      setMsg(`Não deu para ativar: ${e.message || e}`);
    } finally {
      setOcupado(false);
    }
  }

  async function desligar() {
    setOcupado(true);
    setMsg("");
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await fetch("/api/push/assinar", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        }).catch(() => {});
        await sub.unsubscribe();
      }
      setEstado("desligado");
    } finally {
      setOcupado(false);
    }
  }

  async function testar() {
    setOcupado(true);
    setMsg("");
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (!sub) return setEstado("desligado");
      const r = await fetch("/api/push/assinar?teste=1", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sub.toJSON()),
      });
      setMsg(r.ok ? "Teste enviado." : "O teste falhou.");
    } finally {
      setOcupado(false);
    }
  }

  if (estado === "carregando") return null;

  // iPhone fora do app: o Safari não tem push. Explica como instalar.
  if (estado === "sem-suporte") {
    if (!env.ios || env.instalado) return null;
    return (
      <div className="notif">
        <button type="button" className="btn-dia" onClick={() => setAjuda((v) => !v)}>
          Instalar no iPhone
        </button>
        {ajuda && (
          <div className="notif-ajuda">
            No Safari, toque em <strong>Compartilhar</strong> e depois em{" "}
            <strong>Adicionar à Tela de Início</strong>. Abra o dashboard pelo ícone e toque em{" "}
            <strong>Ativar notificações</strong>.
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="notif">
      {estado === "ligado" ? (
        <>
          <span className="notif-on">Notificações ativas</span>
          <button type="button" className="btn-dia" onClick={testar} disabled={ocupado}>
            testar
          </button>
          <button type="button" className="btn-dia" onClick={desligar} disabled={ocupado}>
            desativar
          </button>
        </>
      ) : estado === "negado" ? (
        <span className="notif-msg">
          Notificações bloqueadas. Libere em Ajustes › Notificações › VP Dashboard.
        </span>
      ) : (
        <button type="button" className="btn" onClick={ligar} disabled={ocupado}>
          {ocupado ? "Ativando…" : "Ativar notificações"}
        </button>
      )}
      {msg && <span className="notif-msg">{msg}</span>}
    </div>
  );
}
