// app/assinaturas/page.js
//
// Página própria das assinaturas do Stripe: /assinaturas

import Link from "next/link";
import { AssinaturasSection } from "../components/Assinaturas";

export const metadata = {
  title: "Assinaturas — Verifica Processo",
};

export default function AssinaturasPage() {
  return (
    <div className="wrap">
      <nav className="abas">
        <Link className="aba" href="/">
          Visão geral
        </Link>
        <Link className="aba" href="/campanhas">
          Campanhas
        </Link>
        <Link className="aba" href="/produtos">
          Produtos
        </Link>
        <span className="aba ativa">Assinaturas</span>
      </nav>
      <div className="topbar">
        <div className="title">
          <h1>Assinaturas</h1>
          <p>Assinantes ativos, receita recorrente, entradas e saídas · Stripe</p>
        </div>
      </div>
      <AssinaturasSection />
    </div>
  );
}
