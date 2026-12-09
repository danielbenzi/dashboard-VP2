// app/produtos/page.js
//
// Página própria de venda e conversão por produto: /produtos

import Link from "next/link";
import { ProdutosSection } from "../components/Produtos";

export const metadata = {
  title: "Produtos — Verifica Processo",
};

export default function ProdutosPage() {
  return (
    <div className="wrap">
      <nav className="abas">
        <Link className="aba" href="/">
          Visão geral
        </Link>
        <Link className="aba" href="/campanhas">
          Campanhas
        </Link>
        <span className="aba ativa">Produtos</span>
        <Link className="aba" href="/assinaturas">
          Assinaturas
        </Link>
      </nav>
      <div className="topbar">
        <div className="title">
          <h1>Produtos</h1>
          <p>Venda e conversão por produto, e de qual campanha vem cada cobrança · Postgres + Google Ads</p>
        </div>
      </div>
      <ProdutosSection />
    </div>
  );
}
