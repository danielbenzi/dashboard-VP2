// app/reembolsos/page.js
//
// Página própria dos reembolsos (Pix e cartão): /reembolsos

import { Topo } from "../components/Topo";
import { ReembolsosSection } from "../components/Reembolsos";

export const metadata = {
  title: "Reembolsos — Verifica Processo",
};

export default function ReembolsosPage() {
  return (
    <div className="wrap">
      <Topo ativa="/reembolsos" />
      <div className="topbar">
        <div className="title">
          <h1>Reembolsos</h1>
          <p>Quanto voltou para o cliente, de quais produtos e por quê · Pix e cartão</p>
        </div>
      </div>
      <ReembolsosSection />
    </div>
  );
}
