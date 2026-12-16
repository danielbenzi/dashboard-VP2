// app/assinaturas/page.js
//
// Página própria das assinaturas (Stripe e Pix): /assinaturas

import { Topo } from "../components/Topo";
import { AssinaturasSection } from "../components/Assinaturas";

export const metadata = {
  title: "Assinaturas — Verifica Processo",
};

export default function AssinaturasPage() {
  return (
    <div className="wrap">
      <Topo ativa="/assinaturas" />
      <div className="topbar">
        <div className="title">
          <h1>Assinaturas</h1>
          <p>Assinantes ativos, receita recorrente, entradas e saídas · Stripe e Pix (Woovi)</p>
        </div>
      </div>
      <AssinaturasSection />
    </div>
  );
}
