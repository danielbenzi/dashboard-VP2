"use client";

// app/components/Assinaturas.js
//
//   <AssinaturasSection />  -> página de assinaturas do Stripe: foto de agora
//                              (ativas, MRR), movimento do período (novas,
//                              encerradas, churn) e caixa das faturas.
//
// Monta sozinha o próprio fetch em /api/dashboard/assinaturas.

import { Component, useCallback, useEffect, useState } from "react";
import { useAutoRefresh } from "./useAutoRefresh";

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const NUM = new Intl.NumberFormat("pt-BR");
const fmtMoney = (v) => (v == null || !Number.isFinite(v) ? "—" : BRL.format(v));
const fmtNum = (v) => (v == null || !Number.isFinite(v) ? "—" : NUM.format(Math.round(v)));
const fmtPct = (v) =>
  v == null || !Number.isFinite(v) ? "—" : (v * 100).toFixed(1).replace(".", ",") + "%";
const fmtDia = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

const ROXO = "#7c3aed";
const AZUL_ESCURO = "#2c318c";
const C_NOVAS = "#0b8a4f";
const C_SAIDAS = "#d12f2f";
const C_EIXO = "#6b6d82";
const C_GRADE = "#e3e8fa";

// Se esta seção quebrar, quebra só ela — nunca o dashboard inteiro.
class Isola extends Component {
  constructor(p) {
    super(p);
    this.state = { erro: null };
  }
  static getDerivedStateFromError(erro) {
    return { erro };
  }
  componentDidCatch(erro, info) {
    console.error("[Assinaturas] quebrou:", erro, info);
  }
  render() {
    if (this.state.erro) {
      return (
        <div className="table-card" style={{ color: "var(--muted)", fontSize: 13 }}>
          <strong style={{ color: "var(--amber)" }}>A página de assinaturas não carregou.</strong>{" "}
          Erro: <code>{String(this.state.erro?.message || this.state.erro)}</code>
        </div>
      );
    }
    return this.props.children;
  }
}

const JANELAS = [
  { dias: 7, rot: "7 dias" },
  { dias: 30, rot: "30 dias" },
  { dias: 90, rot: "90 dias" },
];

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

function Card({ label, value, sub, cor }) {
  return (
    <div className="card">
      <div className="label">{label}</div>
      <div className="value" style={cor ? { color: cor } : undefined}>
        {value}
      </div>
      {sub && <div className="sub">{sub}</div>}
    </div>
  );
}

// Novas e encerradas por dia, lado a lado, no mesmo eixo de contagem.
function Movimento({ serie }) {
  const [hover, setHover] = useState(null);
  const pontos = serie || [];
  if (!pontos.length) return null;

  const W = 1000;
  const H = 200;
  const pad = { t: 10, r: 12, b: 24, l: 36 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const max = Math.max(1, ...pontos.map((p) => Math.max(p.novas, p.encerradas)));
  // eixo em inteiros: meia assinatura não existe
  const topo = max <= 4 ? max : Math.ceil(max / 4) * 4;
  const marcas = max <= 4 ? Array.from({ length: max + 1 }, (_, i) => i) : [0, topo / 4, topo / 2, (3 * topo) / 4, topo];
  const y = (v) => pad.t + ih - (v / topo) * ih;
  const faixa = iw / pontos.length;
  const largura = Math.max(1, Math.min(14, faixa / 2 - 2));
  const passo = Math.ceil(pontos.length / 12);
  const h = hover != null ? pontos[hover] : null;

  return (
    <div onMouseLeave={() => setHover(null)}>
      <div
        style={{
          display: "flex",
          gap: 16,
          flexWrap: "wrap",
          color: "var(--muted)",
          fontSize: 12,
          marginBottom: 4,
          minHeight: 18,
        }}
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <i style={{ width: 10, height: 10, borderRadius: 2, background: C_NOVAS, display: "inline-block" }} />
          Novas
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <i style={{ width: 10, height: 10, borderRadius: 2, background: C_SAIDAS, display: "inline-block" }} />
          Encerradas
        </span>
        {h && (
          <span style={{ color: "var(--text)", marginLeft: "auto", fontVariantNumeric: "tabular-nums" }}>
            {fmtDia(h.date)} · {fmtNum(h.novas)} nova(s) · {fmtNum(h.encerradas)} encerrada(s)
          </span>
        )}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: "block" }}>
        {marcas.map((m) => (
          <g key={m}>
            <line x1={pad.l} x2={W - pad.r} y1={y(m)} y2={y(m)} stroke={C_GRADE} />
            <text x={pad.l - 8} y={y(m) + 4} fill={C_EIXO} fontSize="11" textAnchor="end">
              {m}
            </text>
          </g>
        ))}
        {pontos.map((p, i) => {
          const cx = pad.l + faixa * i + faixa / 2;
          return (
            <g key={p.date}>
              {hover === i && (
                <rect x={pad.l + faixa * i} y={pad.t} width={faixa} height={ih} fill="rgba(44,49,140,0.06)" />
              )}
              {p.novas > 0 && (
                <rect x={cx - largura - 1} y={y(p.novas)} width={largura} height={y(0) - y(p.novas)} rx="2" fill={C_NOVAS} />
              )}
              {p.encerradas > 0 && (
                <rect x={cx + 1} y={y(p.encerradas)} width={largura} height={y(0) - y(p.encerradas)} rx="2" fill={C_SAIDAS} />
              )}
              {i % passo === 0 && (
                <text x={cx} y={H - 6} fill={C_EIXO} fontSize="10" textAnchor="middle">
                  {fmtDia(p.date)}
                </text>
              )}
              <rect
                x={pad.l + faixa * i}
                y={pad.t}
                width={faixa}
                height={ih}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

const METRICAS_MENSAIS = [
  { chave: "ativas", rot: "Ativas no fim do mês", fmt: fmtNum },
  { chave: "novas", rot: "Novas", fmt: fmtNum },
  { chave: "encerradas", rot: "Encerradas", fmt: fmtNum },
  { chave: "mrr", rot: "Valor por mês", fmt: fmtMoney },
];
const fmtMes = (m) =>
  new Date(`${m}-15T12:00:00Z`)
    .toLocaleDateString("pt-BR", { month: "short", year: "2-digit", timeZone: "UTC" })
    .replace(".", "");

// Cada plano numa linha, cada mês numa coluna. Um botão troca o que a célula
// mostra — quatro tabelas iguais lado a lado ninguém lê.
function MesAMes({ mensal }) {
  const [metrica, setMetrica] = useState("ativas");
  if (!mensal?.meses?.length) return null;
  const m = METRICAS_MENSAIS.find((x) => x.chave === metrica);
  const ultimo = mensal.meses.length - 1;
  const celula = (v, atual) => (
    <td key={atual} style={v[metrica] ? undefined : { color: "var(--muted)" }}>
      {v[metrica] ? m.fmt(v[metrica]) : "—"}
    </td>
  );
  return (
    <>
      <div className="section-title">
        <span className="dot" style={{ background: ROXO }} />
        Planos mês a mês
      </div>
      <div className="table-card">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
          {METRICAS_MENSAIS.map((x) => (
            <Botao key={x.chave} ativo={metrica === x.chave} onClick={() => setMetrica(x.chave)}>
              {x.rot}
            </Botao>
          ))}
        </div>
        <div className="table-scroll">
          <table className="day-table">
            <thead>
              <tr>
                <th>Plano</th>
                {mensal.meses.map((mes, i) => (
                  <th key={mes}>
                    {fmtMes(mes)}
                    {i === ultimo ? " (até hoje)" : ""}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {mensal.planos.map((p) => (
                <tr key={p.chave}>
                  <td style={{ color: "var(--text)", whiteSpace: "nowrap" }}>
                    {p.nome}
                    <div style={{ color: "var(--muted)", fontSize: 11 }}>
                      {fmtMoney(p.valor)} / {p.ciclo}
                    </div>
                  </td>
                  {p.meses.map((v, i) => celula(v, mensal.meses[i]))}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                {mensal.total.map((v, i) => celula(v, mensal.meses[i]))}
              </tr>
            </tfoot>
          </table>
        </div>
        <div className="legend" style={{ display: "block", marginTop: 10, lineHeight: 1.5 }}>
          Desde a primeira assinatura, sem depender do período escolhido acima. Ativas e valor
          por mês são a foto do último dia de cada mês; no mês corrente, a de agora. Aqui &quot;ativa&quot;
          é toda assinatura ainda não encerrada naquela data.
        </div>
      </div>
    </>
  );
}

function Conteudo() {
  // Ou um atalho (`dias`) ou um intervalo escolhido (`intervalo`), nunca os dois.
  const [dias, setDias] = useState(30);
  const [intervalo, setIntervalo] = useState(null);
  const [de, setDe] = useState("");
  const [ate, setAte] = useState("");
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [carregando, setCarregando] = useState(true);
  const [em, setEm] = useState(null);

  const busca = useCallback(() => {
    setCarregando(true);
    setErr(null);
    const qs = intervalo ? `from=${intervalo.de}&to=${intervalo.ate}` : `dias=${dias}`;
    fetch(`/api/dashboard/assinaturas?${qs}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => (j.erro ? setErr(j.erro) : (setD(j), setEm(Date.now()))))
      .catch((e) => setErr(String(e?.message || e)))
      .finally(() => setCarregando(false));
  }, [dias, intervalo]);

  useEffect(() => {
    busca();
  }, [busca]);

  // a cada 15 minutos, sozinho; o botão "atualizar" fica para a pressa
  useAutoRefresh(busca);

  // Os campos de data acompanham o período que a API de fato devolveu.
  useEffect(() => {
    if (d?.periodo) {
      setDe(d.periodo.de);
      setAte(d.periodo.ate);
    }
  }, [d]);

  const intervaloValido = Boolean(de && ate && de <= ate);
  const estiloData = {
    background: "var(--panel-2)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: 6,
    padding: "5px 8px",
    font: "inherit",
    colorScheme: "light",
  };

  const a = d?.agora;
  const m = d?.movimento;
  // Pix avulso não é assinatura: fica num bloco próprio, fora dos totais
  const avulso = d?.avulso;
  const c = d?.caixa;
  const periodo = d ? `${fmtDia(d.periodo.de)} a ${fmtDia(d.periodo.ate)}` : "";

  return (
    <>
      {carregando && !d && <div className="table-card loading">Carregando…</div>}
      {err && <div className="banner">Assinaturas indisponíveis: {err}</div>}

      {d && (
        <>
          <div className="section-title">
            <span className="dot" style={{ background: ROXO }} />
            Agora
          </div>
          <div className="cards">
            <Card
              label="Assinaturas ativas"
              value={fmtNum(a.ativas)}
              sub={`${fmtNum(d.porMeio.cartao.ativas)} no cartão (${fmtNum(a.emAtraso)} em atraso) · ${fmtNum(d.porMeio.pixAuto.ativas)} Pix Automático`}
            />
            <Card
              label="Receita recorrente (MRR)"
              value={fmtMoney(a.mrr)}
              sub="cartão + Pix Automático, por mês"
              cor="var(--green)"
            />
            <Card label="Ticket mensal" value={fmtMoney(a.ticketMensal)} sub="MRR ÷ assinaturas ativas" />
            <Card
              label="Cancelamento marcado"
              value={fmtNum(a.aCancelar)}
              sub={`${fmtMoney(a.mrrACancelar)} por mês saem no fim do ciclo`}
              cor={a.aCancelar > 0 ? "var(--amber)" : undefined}
            />
          </div>
          {d.porMeio && (
            <div className="table-card table-scroll" style={{ marginTop: 12 }}>
              <table className="day-table">
                <thead>
                  <tr>
                    <th>Meio de pagamento</th>
                    <th>Ativas</th>
                    <th>Valor por mês</th>
                    <th>Ticket mensal</th>
                    <th>Novas no período</th>
                    <th>Encerradas no período</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    ["Cartão (Stripe)", d.porMeio.cartao],
                    ["Pix Automático (Woovi)", d.porMeio.pixAuto],
                  ].map(([rot, x]) => (
                    <tr key={rot}>
                      <td>{rot}</td>
                      <td>{fmtNum(x.ativas)}</td>
                      <td>{fmtMoney(x.mrr)}</td>
                      <td>{fmtMoney(x.ticketMensal)}</td>
                      <td>{fmtNum(x.novas)}</td>
                      <td>{fmtNum(x.encerradas)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="legend" style={{ display: "block", lineHeight: 1.5, marginTop: 10 }}>
            Conta só o que cobra sozinho todo mês: cartão no Stripe e Pix Automático na Woovi (com
            &quot;· Pix&quot; no nome). No cartão, ativas inclui as que estão em atraso enquanto o Stripe
            ainda tenta cobrar. O MRR usa o preço cheio do plano, sem cupons. O Pix avulso não entra
            aqui: está num bloco próprio no fim da página.
          </div>

          <div className="section-title">
            <span className="dot" style={{ background: ROXO }} />
            Movimento no período
          </div>

          <div className="table-card">
            <div
              style={{
                display: "flex",
                gap: 8,
                flexWrap: "wrap",
                alignItems: "center",
                marginBottom: 12,
              }}
            >
              {JANELAS.map((j) => (
                <Botao
                  key={j.dias}
                  ativo={!intervalo && dias === j.dias}
                  onClick={() => {
                    setIntervalo(null);
                    setDias(j.dias);
                  }}
                >
                  {j.rot}
                </Botao>
              ))}
              <input
                type="date"
                aria-label="Data inicial"
                value={de}
                max={ate || undefined}
                onChange={(e) => setDe(e.target.value)}
                style={estiloData}
              />
              <span style={{ color: "var(--muted)" }}>a</span>
              <input
                type="date"
                aria-label="Data final"
                value={ate}
                min={de || undefined}
                onChange={(e) => setAte(e.target.value)}
                style={estiloData}
              />
              <Botao
                ativo={Boolean(intervalo)}
                onClick={() => {
                  if (!intervaloValido) return;
                  setDias(null);
                  setIntervalo({ de, ate });
                }}
                disabled={!intervaloValido || carregando}
              >
                aplicar
              </Botao>
              <span style={{ flex: 1 }} />
              <Botao ativo={false} onClick={busca} disabled={carregando}>
                {carregando ? "atualizando…" : "atualizar"}
              </Botao>
            </div>

            <div className="cards" style={{ marginBottom: 14 }}>
              <Card
                label="Novas"
                value={fmtNum(m.novas)}
                sub={`${fmtNum(d.porMeio.cartao.novas)} no cartão · ${fmtNum(d.porMeio.pixAuto.novas)} Pix Automático`}
                cor="var(--green)"
              />
              <Card
                label="Encerradas"
                value={fmtNum(m.encerradas)}
                sub={`${fmtNum(d.porMeio.cartao.encerradas)} no cartão · ${fmtNum(d.porMeio.pixAuto.encerradas)} Pix Automático`}
                cor={m.encerradas > 0 ? "var(--red)" : undefined}
              />
              <Card
                label="Saldo"
                value={(m.saldo > 0 ? "+" : "") + fmtNum(m.saldo)}
                sub="novas − encerradas"
                cor={m.saldo > 0 ? "var(--green)" : m.saldo < 0 ? "var(--red)" : undefined}
              />
              <Card
                label="Churn"
                value={fmtPct(m.churn)}
                sub={
                  m.churn == null
                    ? "sem assinantes no início do período"
                    : `${fmtNum(m.saidasDaBase)} de ${fmtNum(m.ativasNoInicio)} que já assinavam`
                }
              />
              <Card
                label="Recebido"
                value={fmtMoney(c.total)}
                sub={`${fmtNum(c.totalFaturas)} fatura(s) paga(s) no cartão · Pix fora desta conta`}
              />
            </div>

            <div className="legend" style={{ display: "block", lineHeight: 1.5 }}>
              <strong style={{ color: "var(--text)" }}>{periodo}.</strong> Encerrada é a assinatura
              que de fato acabou no período; pedido de cancelamento que ainda vale até o fim do
              ciclo aparece em &quot;cancelamento marcado&quot; ({fmtNum(m.pedidosCancelamento)}{" "}
              pedido(s) no período). Do recebido, {fmtMoney(c.primeira.valor)} são de primeira
              cobrança ({fmtNum(c.primeira.faturas)}) e {fmtMoney(c.renovacao.valor)} de renovação (
              {fmtNum(c.renovacao.faturas)})
              {c.outras.faturas > 0 && (
                <>
                  , mais {fmtMoney(c.outras.valor)} de ajustes e trocas de plano (
                  {fmtNum(c.outras.faturas)})
                </>
              )}
              .
            </div>

            {d.avisos?.length > 0 && (
              <div
                style={{
                  border: "1px solid rgba(180,83,9,0.35)",
                  borderRadius: 8,
                  padding: "8px 12px",
                  margin: "0 0 12px",
                  color: "var(--muted)",
                  fontSize: 12.5,
                  lineHeight: 1.5,
                }}
              >
                {d.avisos.map((x, i) => (
                  <div key={i}>{x}</div>
                ))}
              </div>
            )}

            <Movimento serie={d.serie} />
          </div>

          <div className="section-title">
            <span className="dot" style={{ background: ROXO }} />
            Por plano
          </div>
          <div className="table-card">
            <div className="table-scroll">
              <table className="day-table">
                <thead>
                  <tr>
                    <th>Plano</th>
                    <th>Preço</th>
                    <th>Ativas</th>
                    <th>Valor por mês</th>
                    <th>% do valor</th>
                    <th>Novas</th>
                    <th>Encerradas</th>
                    <th>Cancel. marcado</th>
                  </tr>
                </thead>
                <tbody>
                  {d.planos.map((p) => (
                    <tr key={p.chave}>
                      <td style={{ color: "var(--text)" }}>{p.nome}</td>
                      <td>
                        {fmtMoney(p.valor)} / {p.ciclo}
                      </td>
                      <td>{fmtNum(p.ativas)}</td>
                      <td>{fmtMoney(p.mrr)}</td>
                      <td>{a.mrr > 0 ? fmtPct(p.mrr / a.mrr) : "—"}</td>
                      <td className={p.novas > 0 ? "pos" : undefined}>{fmtNum(p.novas)}</td>
                      <td className={p.encerradas > 0 ? "neg" : undefined}>
                        {fmtNum(p.encerradas)}
                      </td>
                      <td>{fmtNum(p.aCancelar)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td>Total</td>
                    <td />
                    <td>{fmtNum(a.ativas)}</td>
                    <td>{fmtMoney(a.mrr)}</td>
                    <td />
                    <td>{fmtNum(m.novas)}</td>
                    <td>{fmtNum(m.encerradas)}</td>
                    <td>{fmtNum(a.aCancelar)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <div className="legend" style={{ display: "block", marginTop: 10 }}>
              Novas e encerradas são do período {periodo}; ativas e valor por mês são de agora.
            </div>
          </div>

          <MesAMes mensal={d.mensal} />

          {avulso && (
            <>
              <div className="section-title">
                <span className="dot" style={{ background: "#c2700a" }} />
                Pix avulso · não é assinatura
              </div>
              <div className="table-card">
                <div className="table-scroll">
                  <table className="day-table">
                    <thead>
                      <tr>
                        <th>Produto</th>
                        <th>Preço</th>
                        <th>Com acesso agora</th>
                        <th>Compras novas</th>
                        <th>Acessos encerrados</th>
                      </tr>
                    </thead>
                    <tbody>
                      {avulso.planos.map((p) => (
                        <tr key={p.chave}>
                          <td style={{ color: "var(--text)" }}>{p.nome}</td>
                          <td>
                            {fmtMoney(p.valor)} / {p.ciclo}
                          </td>
                          <td>{fmtNum(p.ativas)}</td>
                          <td>{fmtNum(p.novas)}</td>
                          <td>{fmtNum(p.encerradas)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td>Total</td>
                        <td />
                        <td>{fmtNum(avulso.ativas)}</td>
                        <td>{fmtNum(avulso.novas)}</td>
                        <td>{fmtNum(avulso.encerradas)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                <div className="legend" style={{ display: "block", marginTop: 10, lineHeight: 1.5 }}>
                  A pessoa pagou 2 ou 3 meses de uma vez e só continua se pagar de novo. Na Woovi aparece
                  entre as cobranças, não entre as assinaturas, e por isso fica fora dos totais acima.
                  Compras e encerrados são do período {periodo}; o acesso conta até o fim do período pago,
                  com 3 dias de folga.
                </div>
              </div>
            </>
          )}

          <div className="section-title">
            <span className="dot" style={{ background: ROXO }} />
            Situação de todas as assinaturas
          </div>
          <div className="table-card">
            <div className="table-scroll">
              <table className="day-table">
                <thead>
                  <tr>
                    <th>Situação</th>
                    <th>Assinaturas</th>
                    <th>% do total</th>
                  </tr>
                </thead>
                <tbody>
                  {d.status.map((s) => (
                    <tr key={s.status}>
                      <td style={{ color: "var(--text)" }}>{s.rotulo}</td>
                      <td>{fmtNum(s.total)}</td>
                      <td>{fmtPct(s.total / (d.totalNoStripe || 1))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ color: "var(--muted)", fontSize: 11.5, marginTop: 10 }}>
              {fmtNum(d.totalNoStripe)} assinatura(s) desde o início (Stripe + Pix) · atualizado às{" "}
              {em
                ? new Date(em).toLocaleTimeString("pt-BR", {
                    timeZone: "America/Sao_Paulo",
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : "—"}
              {" "}
              · atualiza sozinho a cada 15 min
            </div>
          </div>
        </>
      )}
    </>
  );
}

export function AssinaturasSection() {
  return (
    <Isola>
      <Conteudo />
    </Isola>
  );
}
