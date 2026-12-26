"use client";

// app/components/Reembolsos.js
//
//   <ReembolsosSection />  -> página de reembolsos: total do período, taxa,
//                             dia a dia, por produto, meio, motivo e mês.
//
// Monta sozinha o próprio fetch em /api/dashboard/reembolsos. Só leitura.

import { Component, useCallback, useEffect, useState } from "react";
import { useAutoRefresh } from "./useAutoRefresh";

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const NUM = new Intl.NumberFormat("pt-BR");
const ok = (v) => v != null && Number.isFinite(v);
const fmtMoney = (v) => (ok(v) ? BRL.format(v) : "—");
const fmtNum = (v) => (ok(v) ? NUM.format(Math.round(v)) : "—");
const fmtPct = (v) => (ok(v) ? (v * 100).toFixed(2).replace(".", ",") + "%" : "—");
const fmtDia = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const fmtMes = (m) =>
  new Date(`${m}-15T12:00:00Z`)
    .toLocaleDateString("pt-BR", { month: "short", year: "2-digit", timeZone: "UTC" })
    .replace(".", "");
const fmtTempo = (d) => {
  if (!ok(d)) return "—";
  if (d < 1) {
    const h = Math.round(d * 24);
    return h < 1 ? "menos de 1 h" : `${h} h`;
  }
  const n = Math.round(d);
  return `${n} dia${n === 1 ? "" : "s"}`;
};

const AZUL = "#2c318c";
const VERMELHO = "#d12f2f";

class Isola extends Component {
  constructor(p) {
    super(p);
    this.state = { erro: null };
  }
  static getDerivedStateFromError(erro) {
    return { erro };
  }
  componentDidCatch(erro, info) {
    console.error("[Reembolsos] quebrou:", erro, info);
  }
  render() {
    if (this.state.erro) {
      return (
        <div className="table-card" style={{ color: "var(--muted)", fontSize: 13 }}>
          A página de reembolsos não carregou. Erro:{" "}
          <code>{String(this.state.erro?.message || this.state.erro)}</code>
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
        background: ativo ? AZUL : "transparent",
        color: ativo ? "#fff" : "var(--muted)",
        cursor: resto.disabled ? "default" : "pointer",
        font: "inherit",
      }}
    >
      {children}
    </button>
  );
}

// Reembolso a mais é ruim: subir fica vermelho, cair fica verde.
function Delta({ atual, antes }) {
  if (!ok(atual) || !ok(antes) || antes === 0) return null;
  const v = (atual - antes) / antes;
  if (Math.abs(v) < 0.005) return null;
  return (
    <span style={{ color: v > 0 ? "var(--red)" : "var(--green)", marginLeft: 6, whiteSpace: "nowrap" }}>
      {v > 0 ? "▲" : "▼"} {Math.abs(v * 100).toFixed(0)}%
    </span>
  );
}

function Card({ label, value, sub, cor, delta }) {
  return (
    <div className="card">
      <div className="label">{label}</div>
      <div className="value" style={cor ? { color: cor } : undefined}>
        {value}
      </div>
      <div className="sub">
        {sub}
        {delta}
      </div>
    </div>
  );
}

function Titulo({ children }) {
  return (
    <div className="section-title">
      <span className="dot" style={{ background: VERMELHO }} />
      {children}
    </div>
  );
}

const Vazio = ({ colunas }) => (
  <tr>
    <td colSpan={colunas} style={{ color: "var(--muted)", textAlign: "left" }}>
      Nenhum reembolso no período.
    </td>
  </tr>
);

function PorDia({ serie }) {
  const [hover, setHover] = useState(null);
  if (!serie?.length) return null;
  const W = 1000;
  const H = 190;
  const pad = { t: 10, r: 12, b: 24, l: 56 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const max = Math.max(...serie.map((p) => p.valor));
  const passoY = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000].find((p) => max <= p * 4) || max / 4;
  const topo = passoY * Math.max(1, Math.ceil(max / passoY));
  const marcas = Array.from({ length: Math.round(topo / passoY) + 1 }, (_, i) => i * passoY);
  const y = (v) => pad.t + ih - (v / topo) * ih;
  const faixa = iw / serie.length;
  const larg = Math.max(1, Math.min(24, faixa - 3));
  const passo = Math.ceil(serie.length / 12);
  const h = hover != null ? serie[hover] : null;
  return (
    <div onMouseLeave={() => setHover(null)}>
      <div style={{ color: "var(--muted)", fontSize: 12, minHeight: 18, marginBottom: 4, display: "flex" }}>
        <span>Valor reembolsado por dia</span>
        {h && (
          <span style={{ color: "var(--text)", marginLeft: "auto", fontVariantNumeric: "tabular-nums" }}>
            {fmtDia(h.date)} · {fmtMoney(h.valor)} · {fmtNum(h.n)} reembolso(s)
          </span>
        )}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: "block" }} role="img" aria-label="Valor reembolsado por dia">
        {marcas.map((m) => (
          <g key={m}>
            <line x1={pad.l} x2={W - pad.r} y1={y(m)} y2={y(m)} stroke="#e3e8fa" />
            <text x={pad.l - 8} y={y(m) + 4} fill="#6b6d82" fontSize="11" textAnchor="end">
              R$ {fmtNum(m)}
            </text>
          </g>
        ))}
        {serie.map((p, i) => {
          const cx = pad.l + faixa * i + faixa / 2;
          return (
            <g key={p.date}>
              {p.valor > 0 && (
                <rect
                  x={cx - larg / 2}
                  y={y(p.valor)}
                  width={larg}
                  height={y(0) - y(p.valor)}
                  rx="2"
                  fill={VERMELHO}
                  opacity={hover == null || hover === i ? 1 : 0.5}
                />
              )}
              {i % passo === 0 && (
                <text x={cx} y={H - 6} fill="#6b6d82" fontSize="10" textAnchor="middle">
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

function Grupo({ rotulo, linhas, total }) {
  return (
    <div className="table-card table-scroll" style={{ flex: "1 1 380px", minWidth: 0 }}>
      <table className="day-table">
        <thead>
          <tr>
            <th>{rotulo}</th>
            <th>Reembolsos</th>
            <th>Valor</th>
            <th>% do valor</th>
          </tr>
        </thead>
        <tbody>
          {!linhas.length && <Vazio colunas={4} />}
          {linhas.map((x) => (
            <tr key={x.nome}>
              <td>{x.nome}</td>
              <td>{fmtNum(x.n)}</td>
              <td>{fmtMoney(x.valor)}</td>
              <td>{total > 0 ? fmtPct(x.valor / total) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Conteudo() {
  const [dias, setDias] = useState(30);
  const [intervalo, setIntervalo] = useState(null);
  const [de, setDe] = useState("");
  const [ate, setAte] = useState("");
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [carregando, setCarregando] = useState(true);
  const [em, setEm] = useState(null);

  const busca = useCallback(
    (fresco) => {
      setCarregando(true);
      setErr(null);
      const qs = intervalo ? `from=${intervalo.de}&to=${intervalo.ate}` : `dias=${dias}`;
      fetch(`/api/dashboard/reembolsos?${qs}${fresco === true ? "&fresco=1" : ""}`, { cache: "no-store" })
        .then((r) => r.json())
        .then((j) => (j.erro ? setErr(j.erro) : (setD(j), setEm(Date.now()))))
        .catch((e) => setErr(String(e?.message || e)))
        .finally(() => setCarregando(false));
    },
    [dias, intervalo]
  );

  useEffect(() => {
    busca();
  }, [busca]);
  useAutoRefresh(busca);

  // Os campos de data acompanham o período que a API de fato devolveu.
  useEffect(() => {
    if (d?.periodo) {
      setDe(d.periodo.de);
      setAte(d.periodo.ate);
    }
  }, [d]);

  const estiloData = {
    background: "var(--panel-2)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: 6,
    padding: "5px 8px",
    font: "inherit",
    colorScheme: "light",
  };
  const a = d?.atual;
  const p = d?.anterior;

  return (
    <>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 14 }}>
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
        <input type="date" aria-label="Data inicial" value={de} max={ate || undefined} onChange={(e) => setDe(e.target.value)} style={estiloData} />
        <span style={{ color: "var(--muted)" }}>a</span>
        <input type="date" aria-label="Data final" value={ate} min={de || undefined} onChange={(e) => setAte(e.target.value)} style={estiloData} />
        <Botao
          ativo={Boolean(intervalo)}
          disabled={!(de && ate && de <= ate)}
          onClick={() => setIntervalo({ de, ate })}
        >
          aplicar
        </Botao>
        <span style={{ marginLeft: "auto" }}>
          <Botao disabled={carregando} onClick={() => busca(true)}>
            {carregando ? "atualizando…" : "atualizar"}
          </Botao>
        </span>
      </div>

      {carregando && !d && <div className="table-card loading">Carregando…</div>}
      {err && <div className="banner">Reembolsos indisponíveis: {err}</div>}

      {d && (
        <>
          <div className="cards cards-4">
            <Card
              label="Valor reembolsado"
              value={fmtMoney(a.valor)}
              cor={a.valor > 0 ? "var(--red)" : undefined}
              sub={`${fmtPct(a.taxaValor)} da receita do período`}
              delta={<Delta atual={a.valor} antes={p.valor} />}
            />
            <Card
              label="Reembolsos"
              value={fmtNum(a.n)}
              sub={`ticket médio ${fmtMoney(a.ticket)}`}
              delta={<Delta atual={a.n} antes={p.n} />}
            />
            <Card
              label="Taxa de reembolso"
              value={fmtPct(a.taxa)}
              sub={`${fmtNum(a.n)} em ${fmtNum(a.vendas)} vendas · antes ${fmtPct(p.taxa)}`}
            />
            <Card label="Tempo até reembolsar" value={fmtTempo(a.medianaDias)} sub="metade sai em até esse tempo após o pagamento" />
          </div>

          <div className="legend" style={{ display: "block", lineHeight: 1.5, marginTop: 10 }}>
            <strong style={{ color: "var(--text)" }}>
              {fmtDia(d.periodo.de)} a {fmtDia(d.periodo.ate)}
            </strong>
            , comparado com {fmtDia(d.periodoAnterior.de)} a {fmtDia(d.periodoAnterior.ate)}. Conta pela data do
            reembolso, não da venda. A taxa é reembolsos feitos no período ÷ vendas pagas no período.
            {d.estimadasNoPeriodo > 0 &&
              ` Em ${fmtNum(d.estimadasNoPeriodo)} caso(s) o sistema não gravou a data do reembolso; usamos a última alteração da venda.`}
          </div>

          {d.soNoStripe.n > 0 && (
            <div className="banner" style={{ marginTop: 10 }}>
              {fmtNum(d.soNoStripe.n)} reembolso(s) do período, {fmtMoney(d.soNoStripe.valor)}, foram feitos no Stripe e
              não estão marcados como reembolso no nosso sistema. Já estão somados aqui.
              {d.soNoStripe.aindaPagas.n > 0 &&
                ` ${fmtNum(d.soNoStripe.aindaPagas.n)} deles (${fmtMoney(d.soNoStripe.aindaPagas.valor)}) ainda contam como receita na Visão geral.`}
            </div>
          )}
          {d.avisos.map((t) => (
            <div key={t} className="banner" style={{ marginTop: 10 }}>
              {t}
            </div>
          ))}

          <Titulo>Dia a dia</Titulo>
          <div className="table-card">
            <PorDia serie={d.serie} />
          </div>

          <Titulo>Por produto</Titulo>
          <div className="table-card table-scroll">
            <table className="day-table">
              <thead>
                <tr>
                  <th>Produto</th>
                  <th>Reembolsos</th>
                  <th>Valor</th>
                  <th>% do valor</th>
                  <th>Vendas pagas</th>
                  <th>Taxa</th>
                </tr>
              </thead>
              <tbody>
                {!d.produtos.length && <Vazio colunas={6} />}
                {d.produtos.map((x) => (
                  <tr key={x.nome}>
                    <td>{x.nome}</td>
                    <td>{fmtNum(x.n)}</td>
                    <td>{fmtMoney(x.valor)}</td>
                    <td>{a.valor > 0 ? fmtPct(x.valor / a.valor) : "—"}</td>
                    <td>{x.vendas ? fmtNum(x.vendas) : "—"}</td>
                    <td style={x.taxa > 2 * a.taxa && x.n > 2 ? { color: "var(--red)" } : undefined}>{fmtPct(x.taxa)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="legend" style={{ display: "block", marginTop: 10 }}>
              Taxa em vermelho: mais que o dobro da média, com pelo menos 3 reembolsos.
            </div>
          </div>

          <Titulo>Meio de pagamento e motivo</Titulo>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <Grupo rotulo="Meio" linhas={d.meios} total={a.valor} />
            <Grupo rotulo="Motivo" linhas={d.motivos} total={a.valor} />
          </div>
          <div className="legend" style={{ display: "block", lineHeight: 1.5, marginTop: 10 }}>
            O motivo é o que a equipe escreveu ao reembolsar, agrupado por palavras-chave. O texto original não aparece
            aqui porque pode citar o cliente.
          </div>

          <Titulo>Mês a mês</Titulo>
          <div className="table-card table-scroll">
            <table className="day-table">
              <thead>
                <tr>
                  <th>Mês</th>
                  <th>Reembolsos</th>
                  <th>Valor</th>
                  <th>Vendas pagas</th>
                  <th>Taxa</th>
                  <th>% da receita</th>
                </tr>
              </thead>
              <tbody>
                {[...d.mensal].reverse().map((m) => (
                  <tr key={m.mes}>
                    <td>{fmtMes(m.mes)}</td>
                    <td>{fmtNum(m.n)}</td>
                    <td>{fmtMoney(m.valor)}</td>
                    <td>{fmtNum(m.vendas)}</td>
                    <td>{fmtPct(m.taxa)}</td>
                    <td>{fmtPct(m.taxaValor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <Titulo>Reembolsos do período</Titulo>
          <div className="table-card table-scroll" style={{ maxHeight: 460, overflowY: "auto" }}>
            <table className="day-table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Produto</th>
                  <th>Valor</th>
                  <th>Meio</th>
                  <th>Motivo</th>
                  <th>Depois do pagamento</th>
                </tr>
              </thead>
              <tbody>
                {!d.lista.length && <Vazio colunas={6} />}
                {d.lista.map((x, i) => (
                  <tr key={i}>
                    <td>
                      {fmtDia(x.dia)}
                      {x.estimada ? "*" : ""}
                    </td>
                    <td>{x.produto}</td>
                    <td>{fmtMoney(x.valor)}</td>
                    <td>{x.meio}</td>
                    <td>{x.motivo}</td>
                    <td>{fmtTempo(x.diasAte)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="legend" style={{ display: "block", marginTop: 10 }}>
            * data estimada pela última alteração da venda.
            {a.n > d.lista.length && ` Mostrando os ${fmtNum(d.lista.length)} mais recentes de ${fmtNum(a.n)}.`}
            {em && ` Atualizado às ${new Date(em).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`} ·
            atualiza sozinho a cada 15 min
          </div>
        </>
      )}
    </>
  );
}

export function ReembolsosSection() {
  return (
    <Isola>
      <Conteudo />
    </Isola>
  );
}
