// app/components/Topo.js
//
// Logo da marca e abas de navegação, iguais em todas as páginas.

import Link from "next/link";
import { Notificacoes } from "./Notificacoes";

const ABAS = [
  { href: "/", rot: "Visão geral" },
  { href: "/campanhas", rot: "Campanhas" },
  { href: "/produtos", rot: "Produtos" },
  { href: "/assinaturas", rot: "Assinaturas" },
  { href: "/reembolsos", rot: "Reembolsos" },
  { href: "/disparos", rot: "Disparos" },
];

export function Topo({ ativa }) {
  return (
    <>
      <div className="marca">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo-verifica-processo.svg" alt="Verifica Processo" />
        <span>Dashboard</span>
        <Notificacoes />
        <form method="post" action="/api/entrar" style={{ marginLeft: 8 }}>
          <button type="submit" name="sair" value="1" className="btn-dia">
            sair
          </button>
        </form>
      </div>
      <nav className="abas">
        {ABAS.map((a) =>
          a.href === ativa ? (
            <span key={a.href} className="aba ativa">
              {a.rot}
            </span>
          ) : (
            <Link key={a.href} className="aba" href={a.href}>
              {a.rot}
            </Link>
          )
        )}
      </nav>
    </>
  );
}
