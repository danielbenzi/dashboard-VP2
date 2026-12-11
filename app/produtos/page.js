// app/produtos/page.js
//
// Página própria de venda e conversão por produto: /produtos

import { Topo } from "../components/Topo";
import { ProdutosSection } from "../components/Produtos";

export const metadata = {
  title: "Produtos — Verifica Processo",
};

export default function ProdutosPage() {
  return (
    <div className="wrap">
      <Topo ativa="/produtos" />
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
