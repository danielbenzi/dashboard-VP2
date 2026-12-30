// app/entrar/page.js — tela de senha do dashboard

import { caminhoSeguro } from "../lib/acesso";

export const metadata = { title: "Entrar — Verifica Processo" };
export const dynamic = "force-dynamic";

const ERROS = {
  senha: "Senha incorreta. Confira e tente de novo.",
  config: "A senha do dashboard ainda não foi configurada no servidor.",
};

export default function Entrar({ searchParams }) {
  const erro = ERROS[searchParams?.erro];
  return (
    <div className="wrap" style={{ maxWidth: 400, paddingTop: "14vh" }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo-verifica-processo.svg" alt="Verifica Processo" style={{ height: 34, marginBottom: 20 }} />
      <form method="post" action="/api/entrar" className="table-card" style={{ padding: 22 }}>
        <h1 style={{ margin: "0 0 14px", fontSize: 20 }}>Dashboard interno</h1>
        <input type="hidden" name="voltar" value={caminhoSeguro(searchParams?.voltar)} />
        <label htmlFor="senha" style={{ display: "block", fontSize: 13, color: "var(--muted)", marginBottom: 6 }}>
          Senha
        </label>
        <input
          id="senha"
          name="senha"
          type="password"
          required
          autoFocus
          autoComplete="current-password"
          autoCapitalize="none"
          style={{
            width: "100%",
            padding: "10px 12px",
            fontSize: 16,
            fontFamily: "inherit",
            border: "1px solid var(--border)",
            borderRadius: 8,
            background: "var(--panel)",
            color: "var(--text)",
          }}
        />
        {erro && (
          <p role="alert" style={{ color: "var(--red)", fontSize: 13, margin: "10px 0 0" }}>
            {erro}
          </p>
        )}
        <button type="submit" className="btn" style={{ width: "100%", marginTop: 14 }}>
          Entrar
        </button>
      </form>
    </div>
  );
}
