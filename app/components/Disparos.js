"use client";

// app/components/Disparos.js
//
//   <DisparosSection />  -> disparos de e-mail e WhatsApp por fluxo e por dia,
//                           com entrega do WhatsApp e as vendas que vieram deles.
//
// Busca própria em /api/dashboard/disparos?dias=N.

import { Component, useCallback, useEffect, useState } from "react";
import { useAutoRefresh } from "./useAutoRefresh";

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const NUM = new Intl.NumberFormat("pt-BR");
const ok = (v) => v != null && Number.isFinite(v);
const fmtMoney = (v) => (ok(v) ? BRL.format(v) : "—");
const fmtNum = (v) => (ok(v) ? NUM.format(Math.round(v)) : "—");
const fmtPct = (v) => (ok(v) ? (v * 100).toFixed(1).replace(".", ",") + "%" : "—");
const fmtDia = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

const CORES = { "E-mail": "#2c318c", WhatsApp: "#0b8a4f" };
const AZUL_ESCURO = "#2c318c";

const JANELAS = [
  { dias: 1, rot: "hoje" },
  { dias: 7, rot: "7 dias" },
  { dias: 14, rot: "14 dias" },
  { dias: 30, rot: "30 dias" },
];

class Isola extends Component {
  constructor(p) {
    super(p);
    this.state = { erro: null };
  }
  static getDerivedStateFromError(erro) {
    return { erro };
  }
  componentDidCatch(erro, info) {
    console.error("[Disparos] quebrou:", erro, info);
  }
  render() {
    if (this.state.erro) {
      return (
        <div className="table-card" style={{ color: "var(--muted)", fontSize: 13 }}>
          A página de disparos não carregou. Erro:{" "}
          <code>{String(this.state.erro?.message || this.state.erro)}</code>
        </div>
      );
    }
    return this.props.children;
  }
}

function Botao({ ativo, children, ...resto }) {
  return (
    <button
      {...resto}
      style={{
        padding: "6px 12px",
        borderRadius: 6,
        border: "1px solid var(--border)",
        background: ativo ? AZUL_ESCURO : "transparent",
        color: ativo ? "#fff" : "var(--muted)",
        cursor: resto.disabled ? "default" : "pointer",
        font: "inherit",
      }}
    >
      {children}
    </button>
  );
}

function Ponto({ cor }) {
  return (
    <span
      style={{ width: 8, height: 8, borderRadius: 4, background: cor, display: "inline-block", marginRight: 8 }}
    />
  );
}

function Card({ label, value, sub, sub2, cor }) {
  return (
    <div className="card">
      <div className="label" style={{ display: "flex", alignItems: "center" }}>
        {cor && <Ponto cor={cor} />}
        {label}
      </div>
      <div className="value">{value}</div>
      {sub && <div className="sub">{sub}</div>}
      {sub2 && <div className="sub">{sub2}</div>}
    </div>
  );
}

// Barrinhas de envios por dia, na mesma escala dentro da linha.
function Mini({ serie }) {
  const max = Math.max(1, ...serie);
  return (
    <span style={{ display: "inline-flex", alignItems: "flex-end", gap: 1, height: 18 }} aria-hidden="true">
      {serie.map((v, i) => (
        <span
          key={i}
          style={{
            width: 4,
            height: v > 0 ? Math.max(2, (v / max) * 18) : 1,
            background: v > 0 ? "#5b7cfa" : "var(--border)",
            borderRadius: 1,
          }}
        />
      ))}
    </span>
  );
}

function Conteudo() {
  const [dias, setDias] = useState(7);
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [carregando, setCarregando] = useState(false);

  const busca = useCallback(() => {
    setCarregando(true);
    fetch(`/api/dashboard/disparos?dias=${dias}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        if (j.erro) setErr(j.erro);
        else {
          setErr(null);
          setD(j);
        }
      })
      .catch((e) => setErr(String(e?.message || e)))
      .finally(() => setCarregando(false));
  }, [dias]);

  useEffect(() => {
    busca();
  }, [busca]);
  useAutoRefresh(busca);

  const controles = (
    <div className="controls" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
      {JANELAS.map((j) => (
        <Botao key={j.dias} ativo={dias === j.dias} disabled={carregando} onClick={() => setDias(j.dias)}>
          {j.rot}
        </Botao>
      ))}
      <Botao onClick={busca} disabled={carregando}>
        {carregando ? "atualizando…" : "atualizar"}
      </Botao>
    </div>
  );

  if (err) {
    return (
      <>
        {controles}
        <div className="banner">Disparos indisponíveis: {err}</div>
      </>
    );
  }
  if (!d) {
    return (
      <>
        {controles}
        <div className="table-card loading">Carregando…</div>
      </>
    );
  }

  const email = d.canais.find((c) => c.canal === "E-mail");
  const wpp = d.canais.find((c) => c.canal === "WhatsApp");
  const vendas = email.vendas + wpp.vendas;
  const receita = email.receita + wpp.receita;

  return (
    <>
      {controles}

      <div className="cards" style={{ marginBottom: 12 }}>
        <Card
          label="E-mails enviados"
          cor={CORES["E-mail"]}
          value={fmtNum(email.envios)}
          sub={`${fmtNum(email.vendas)} venda(s) do pedido · ${fmtMoney(email.receita)}`}
          sub2={`${fmtPct(email.taxa72)} compraram em 72h`}
        />
        <Card
          label="WhatsApp enviados"
          cor={CORES.WhatsApp}
          value={fmtNum(wpp.envios)}
          sub={`entregues ${fmtPct(wpp.taxaEntrega)} · lidas ${fmtPct(wpp.taxaLeitura)} · falhas ${fmtNum(wpp.falhas)}`}
          sub2={`${fmtNum(wpp.vendas)} venda(s) do pedido · ${fmtMoney(wpp.receita)}`}
        />
        <Card
          label="Vendas dos disparos"
          value={fmtMoney(receita)}
          sub={`${fmtNum(vendas)} pedido(s) pagos depois do disparo`}
          sub2="abandono e recompra"
        />
      </div>

      <div className="table-card" style={{ marginBottom: 16 }}>
        <div className="legend" style={{ display: "block", lineHeight: 1.5 }}>
          <strong style={{ color: "var(--text)" }}>
            {fmtDia(d.periodo.de)} a {fmtDia(d.periodo.ate)}
          </strong>
          , pelos logs das réguas no banco. <strong>Vendas do pedido</strong>: o pedido do próprio
          disparo foi pago depois dele (abandono e recompra; no abandono a venda vai para o último
          disparo antes do pagamento). <strong>Compraram em 72h</strong>: a pessoa fez qualquer
          compra paga em até 72h; um mesmo pedido pode contar em mais de um fluxo. Campanhas avulsas
          do Brevo (newsletter, update de dados) não estão no banco e não aparecem aqui.
        </div>
        <div className="table-scroll">
          <table className="day-table">
            <thead>
              <tr>
                <th>Fluxo</th>
                <th>Envios</th>
                <th>Por dia</th>
                <th>Entregues</th>
                <th>Lidas</th>
                <th>Falhas</th>
                <th>Vendas do pedido</th>
                <th>Receita</th>
                <th>Compraram em 72h</th>
              </tr>
            </thead>
            <tbody>
              {d.fluxos.length === 0 && (
                <tr>
                  <td colSpan={9} style={{ color: "var(--muted)" }}>
                    Nenhum disparo no período.
                  </td>
                </tr>
              )}
              {d.fluxos.map((f) => {
                const wa = f.canal === "WhatsApp" && f.comStatus > 0;
                const temVenda = f.fluxo.startsWith("abandono") || f.fluxo.startsWith("recompra");
                return (
                  <tr key={`${f.canal}|${f.fluxo}`}>
                    <td style={{ color: "var(--text)", whiteSpace: "normal" }}>
                      <Ponto cor={CORES[f.canal]} />
                      {f.nome}
                    </td>
                    <td style={{ fontWeight: 600 }}>{fmtNum(f.envios)}</td>
                    <td>
                      <Mini serie={f.porDia} />
                    </td>
                    <td>{wa ? `${fmtNum(f.entregues)} (${fmtPct(f.taxaEntrega)})` : "—"}</td>
                    <td>{wa ? `${fmtNum(f.lidas)} (${fmtPct(f.taxaLeitura)})` : "—"}</td>
                    <td style={{ color: wa && f.falhas > 0 ? "var(--red)" : undefined }}>
                      {wa ? fmtNum(f.falhas) : "—"}
                    </td>
                    <td>{temVenda ? fmtNum(f.vendas) : "—"}</td>
                    <td>{temVenda ? fmtMoney(f.receita) : "—"}</td>
                    <td>
                      {f.transacional ? "—" : `${fmtNum(f.compraram72)} (${fmtPct(f.taxa72)})`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="table-card">
        <div className="legend">Envios por dia</div>
        <div className="table-scroll">
          <table className="day-table">
            <thead>
              <tr>
                <th>Dia</th>
                <th>E-mails</th>
                <th>WhatsApp</th>
                <th>WhatsApp entregues</th>
                <th>Vendas do pedido</th>
                <th>Receita</th>
              </tr>
            </thead>
            <tbody>
              {[...d.dias].reverse().map((x) => (
                <tr key={x.dia}>
                  <td>{fmtDia(x.dia)}</td>
                  <td>{fmtNum(x.email.envios)}</td>
                  <td>{fmtNum(x.whatsapp.envios)}</td>
                  <td>{x.whatsapp.comStatus > 0 ? fmtNum(x.whatsapp.entregues) : "—"}</td>
                  <td>{fmtNum(x.email.vendas + x.whatsapp.vendas)}</td>
                  <td>{fmtMoney(x.email.receita + x.whatsapp.receita)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

export function DisparosSection() {
  return (
    <Isola>
      <Conteudo />
    </Isola>
  );
}
