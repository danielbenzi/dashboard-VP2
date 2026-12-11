// app/campanhas/page.js
//
// Página própria da aba Campanhas: /campanhas

import { Topo } from "../components/Topo";
import { CampanhasSection } from "../components/Campanhas";

export const metadata = {
  title: "Campanhas — Verifica Processo",
};

export default function CampanhasPage() {
  return (
    <div className="wrap">
      <Topo ativa="/campanhas" />
      <div className="topbar">
        <div className="title">
          <h1>Campanhas</h1>
          <p>ROAS, vendas e gasto por campanha, produto e tipo · Google Ads + Postgres</p>
        </div>
      </div>
      <CampanhasSection />
    </div>
  );
}
