// app/disparos/page.js
//
// Página própria dos disparos de e-mail e WhatsApp: /disparos

import { Topo } from "../components/Topo";
import { DisparosSection } from "../components/Disparos";

export const metadata = {
  title: "Disparos — Verifica Processo",
};

export default function DisparosPage() {
  return (
    <div className="wrap">
      <Topo ativa="/disparos" />
      <div className="topbar">
        <div className="title">
          <h1>Disparos</h1>
          <p>E-mail e WhatsApp por fluxo, entrega e vendas que vieram deles · Postgres</p>
        </div>
      </div>
      <DisparosSection />
    </div>
  );
}
