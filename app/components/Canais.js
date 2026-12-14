"use client";

// app/components/Canais.js
//
//   <CanaisSection de="AAAA-MM-DD" ate="AAAA-MM-DD" tick={n} />
//
// Vendas por canal de origem (e-mail, WhatsApp, Google Ads…), no mesmo
// período da Visão geral. Busca própria em /api/dashboard/canais.

import { Component, Fragment, useEffect, useState } from "react";

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const NUM = new Intl.NumberFormat("pt-BR");
const ok = (v) => v != null && Number.isFinite(v);
const fmtMoney = (v) => (ok(v) ? BRL.format(v) : "—");
const fmtNum = (v) => (ok(v) ? NUM.format(Math.round(v)) : "—");
const fmtPct = (v) => (ok(v) ? (v * 100).toFixed(1).replace(".", ",") + "%" : "—");
const fmtDia = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

// Variação contra o período anterior, em %; cor só quando há base.
function Delta({ atual, antes, sufixo = "" }) {
  if (!ok(atual) || !ok(antes) || antes === 0) return null;
  const v = (atual - antes) / Math.abs(antes);
  if (!Number.isFinite(v) || Math.abs(v) < 0.005) return null;
  return (
    <span style={{ color: v > 0 ? "var(--green)" : "var(--red)", marginLeft: 6 }}>
      {v > 0 ? "▲" : "▼"} {Math.abs(v * 100).toFixed(0)}%{sufixo}
    </span>
  );
}

class Isola extends Component {
  constructor(p) {
    super(p);
    this.state = { erro: null };
  }
  static getDerivedStateFromError(erro) {
    return { erro };
  }
  componentDidCatch(erro, info) {
    console.error("[Canais] quebrou:", erro, info);
  }
  render() {
    if (this.state.erro) {
      return (
        <div className="table-card" style={{ color: "var(--muted)", fontSize: 13 }}>
          A seção de vendas por canal não carregou. Erro:{" "}
          <code>{String(this.state.erro?.message || this.state.erro)}</code>
        </div>
      );
    }
    return this.props.children;
  }
}

// Card de um canal em destaque (e-mail, WhatsApp).
function CardCanal({ c, cor }) {
  if (!c) return null;
  const a = c.anterior;
  return (
    <div className="card">
      <div className="label" style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ width: 8, height: 8, borderRadius: 4, background: cor, display: "inline-block" }} />
        {c.canal}
      </div>
      <div className="value">{fmtMoney(c.receita)}</div>
      <div className="sub">
        {fmtNum(c.pagas)} venda(s) · {fmtPct(c.fatiaReceita)} da receita
        <Delta atual={c.receita} antes={a?.receita} />
      </div>
      <div className="sub">
        conversão {fmtPct(c.conversao)} ({fmtNum(c.pagas)} de {fmtNum(c.criadas)}) · ticket{" "}
        {fmtMoney(c.ticket)}
      </div>
    </div>
  );
}

const CORES = {
  "E-mail": "#2c318c",
  WhatsApp: "#0b8a4f",
  "Google Ads": "#5b7cfa",
  Outros: "#c2700a",
  "Sem origem": "#9aa0b8",
};

function Conteudo({ de, ate, tick }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  // E-mail e WhatsApp ficam sempre abertos; clicar num dos outros canais
  // acrescenta o detalhe dele embaixo.
  const [aberto, setAberto] = useState(null);

  useEffect(() => {
    if (!de || !ate) return;
    let vivo = true;
    fetch(`/api/dashboard/canais?from=${de}&to=${ate}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        if (!vivo) return;
        if (j.erro) setErr(j.erro);
        else {
          setErr(null);
          setD(j);
        }
      })
      .catch((e) => vivo && setErr(String(e?.message || e)));
    return () => {
      vivo = false;
    };
  }, [de, ate, tick]);

  const titulo = (
    <div className="section-title">
      <span className="dot" style={{ background: CORES["E-mail"] }} />
      Vendas por canal · e-mail e WhatsApp
    </div>
  );
  if (err) {
    return (
      <>
        {titulo}
        <div className="banner">Vendas por canal indisponíveis: {err}</div>
      </>
    );
  }
  if (!d) {
    return (
      <>
        {titulo}
        <div className="table-card loading">Carregando…</div>
      </>
    );
  }

  const por = Object.fromEntries(d.canais.map((c) => [c.canal, c]));
  const abertos = ["E-mail", "WhatsApp", ...(aberto && !["E-mail", "WhatsApp"].includes(aberto) ? [aberto] : [])];

  return (
    <>
      {titulo}
      <div className="cards" style={{ marginBottom: 12 }}>
        <CardCanal c={por["E-mail"]} cor={CORES["E-mail"]} />
        <CardCanal c={por.WhatsApp} cor={CORES.WhatsApp} />
      </div>

      <div className="table-card">
        <div className="legend" style={{ display: "block", lineHeight: 1.5 }}>
          <strong style={{ color: "var(--text)" }}>
            {fmtDia(d.periodo.de)} a {fmtDia(d.periodo.ate)}
          </strong>
          , comparado com {fmtDia(d.periodoAnterior.de)} a {fmtDia(d.periodoAnterior.ate)}. Pela
          data em que a cobrança foi <strong>criada</strong>, com o canal do link pelo qual a
          pessoa chegou ao checkout: <strong>e-mail</strong> são os links do Brevo (UTM
          sendinblue/brevo), <strong>WhatsApp</strong> são as ofertas enviadas por lá. Uma venda
          que volta por e-mail conta como e-mail mesmo que tenha vindo do Google antes. Clique num
          canal para ver campanhas e produtos.
        </div>
        <div className="table-scroll">
          <table className="day-table">
            <thead>
              <tr>
                <th>Canal</th>
                <th>Criadas</th>
                <th>Vendas</th>
                <th>Conversão</th>
                <th>Receita</th>
                <th>% da receita</th>
                <th>Ticket</th>
                <th>Receita anterior</th>
              </tr>
            </thead>
            <tbody>
              {d.canais.map((c) => (
                <tr key={c.canal}>
                  <td>
                    <button
                      type="button"
                      onClick={() => setAberto(aberto === c.canal ? null : c.canal)}
                      aria-pressed={abertos.includes(c.canal)}
                      style={{
                        all: "unset",
                        cursor: "pointer",
                        color: "var(--text)",
                        fontWeight: abertos.includes(c.canal) ? 600 : 400,
                      }}
                    >
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: 4,
                          background: CORES[c.canal],
                          display: "inline-block",
                          marginRight: 8,
                        }}
                      />
                      {c.canal}
                    </button>
                  </td>
                  <td>{fmtNum(c.criadas)}</td>
                  <td>{fmtNum(c.pagas)}</td>
                  <td>{fmtPct(c.conversao)}</td>
                  <td style={{ fontWeight: 600 }}>
                    {fmtMoney(c.receita)}
                    <Delta atual={c.receita} antes={c.anterior?.receita} />
                  </td>
                  <td>{fmtPct(c.fatiaReceita)}</td>
                  <td>{fmtMoney(c.ticket)}</td>
                  <td style={{ color: "var(--muted)" }}>{fmtMoney(c.anterior?.receita)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td>{fmtNum(d.total.criadas)}</td>
                <td>{fmtNum(d.total.pagas)}</td>
                <td>{fmtPct(d.total.conversao)}</td>
                <td>{fmtMoney(d.total.receita)}</td>
                <td />
                <td>{fmtMoney(d.total.ticket)}</td>
                <td>{fmtMoney(d.total.anterior?.receita)}</td>
              </tr>
            </tfoot>
          </table>
        </div>

        {abertos.map((canal) => {
          const detalhe = por[canal];
          if (!detalhe) return null;
          const comCampanha = detalhe.campanhas.length > 0;
          const blocos = [
            comCampanha && {
              titulo:
                canal === "Outros"
                  ? "Por fonte"
                  : canal === "E-mail"
                  ? "Por campanha de e-mail"
                  : "Por campanha",
              linhas: detalhe.campanhas,
            },
            {
              // sem UTM de campanha, no WhatsApp o produto é a própria oferta
              titulo: canal === "WhatsApp" && !comCampanha ? "Por oferta (produto oferecido)" : "Por produto",
              linhas: detalhe.produtos,
            },
          ].filter(Boolean);
          return (
            <div key={canal} style={{ marginTop: 20 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  fontWeight: 600,
                  marginBottom: 8,
                  paddingTop: 12,
                  borderTop: "1px solid var(--border)",
                }}
              >
                <span style={{ width: 8, height: 8, borderRadius: 4, background: CORES[canal], display: "inline-block" }} />
                {canal}
                <span style={{ color: "var(--muted)", fontWeight: 400, fontSize: 12.5 }}>
                  · {fmtNum(detalhe.pagas)} venda(s) de {fmtNum(detalhe.criadas)} · {fmtMoney(detalhe.receita)}
                </span>
              </div>
              <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))" }}>
                {blocos.map((bloco) => (
                  <Fragment key={bloco.titulo}>
                    <div>
                      <div style={{ color: "var(--muted)", fontSize: 12, marginBottom: 6 }}>{bloco.titulo}</div>
                      {bloco.linhas.length === 0 ? (
                        <div className="legend">Nenhuma cobrança deste canal no período.</div>
                      ) : (
                        <div className="table-scroll">
                          <table className="day-table">
                            <thead>
                              <tr>
                                <th>{bloco.titulo.replace("Por ", "")}</th>
                                <th>Criadas</th>
                                <th>Vendas</th>
                                <th>Conversão</th>
                                <th>Receita</th>
                              </tr>
                            </thead>
                            <tbody>
                              {bloco.linhas.slice(0, 15).map((x) => (
                                <tr key={x.nome}>
                                  <td style={{ color: "var(--text)", whiteSpace: "normal", overflowWrap: "anywhere" }}>
                                    {x.nome.replaceAll("_", " ")}
                                  </td>
                                  <td>{fmtNum(x.criadas)}</td>
                                  <td>{fmtNum(x.pagas)}</td>
                                  <td>{fmtPct(x.conversao)}</td>
                                  <td>{fmtMoney(x.receita)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </Fragment>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

export function CanaisSection(props) {
  return (
    <Isola>
      <Conteudo {...props} />
    </Isola>
  );
}
