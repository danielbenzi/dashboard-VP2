"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Topo } from "./components/Topo";
import { useAutoRefresh } from "./components/useAutoRefresh";
import { CanaisSection } from "./components/Canais";
import { ConversaoHojeSection, ConversaoHistoricoSection } from "./components/ConversaoHoras";

const BRL = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});
const NUM = new Intl.NumberFormat("pt-BR");

function fmtMoney(v) {
  if (v == null || !Number.isFinite(v)) return "—";
  return BRL.format(v);
}
function fmtNum(v) {
  if (v == null || !Number.isFinite(v)) return "—";
  return NUM.format(Math.round(v));
}
function fmtPct(v) {
  if (v == null || !Number.isFinite(v)) return "—";
  return (v * 100).toFixed(1).replace(".", ",") + "%";
}
function fmtRoas(v) {
  if (v == null || !Number.isFinite(v)) return "—";
  return v.toFixed(2) + "x";
}
// variação vs período anterior. `melhorQuando` diz para que lado é bom:
// "maior" (receita, ROAS), "menor" (CPA) ou null (gasto — nem bom nem ruim).
function Delta({ atual, anterior, melhorQuando }) {
  if (
    atual == null || anterior == null ||
    !Number.isFinite(atual) || !Number.isFinite(anterior) || anterior === 0
  ) {
    return null;
  }
  const variacao = (atual - anterior) / Math.abs(anterior);
  if (!Number.isFinite(variacao)) return null;
  const subiu = variacao > 0;
  const bom = melhorQuando === "maior" ? subiu : melhorQuando === "menor" ? !subiu : null;
  const cor = bom == null ? "var(--muted)" : bom ? "var(--green)" : "var(--red)";
  return (
    <div className="sub" style={{ color: cor }}>
      {subiu ? "▲" : "▼"} {Math.abs(variacao * 100).toFixed(1).replace(".", ",")}%
      <span style={{ color: "var(--muted)" }}> vs mês passado</span>
    </div>
  );
}

function fmtDate(d) {
  return `${d.slice(8, 10)}/${d.slice(5, 7)}`;
}

// datas sempre em America/Sao_Paulo (mesmo fuso usado pela API)
const TZ = "America/Sao_Paulo";
function today() {
  return new Date().toLocaleDateString("en-CA", { timeZone: TZ });
}
function firstOfMonth() {
  const [y, m] = today().split("-");
  return `${y}-${m}-01`;
}
function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toLocaleDateString("en-CA", { timeZone: TZ });
}

export default function Page() {
  const [from, setFrom] = useState(firstOfMonth());
  const [to, setTo] = useState(today());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState(null);
  const abortRef = useRef(null);

  // force=true (botão Atualizar): manda ?refresh=1, que faz a API ignorar
  // todos os caches e buscar os dados na hora
  async function load(f = from, t = to, force = false) {
    // cancela request anterior ainda em andamento
    if (abortRef.current) abortRef.current.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    // rede de segurança: a API tem orçamento próprio (~45s) e sempre responde
    // antes disso; se mesmo assim nada voltar, aborta com mensagem clara em vez
    // de deixar a tela em "Carregando…" para sempre
    let timedOut = false;
    const killer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, 60000);

    setLoading(true);
    setErr(null);
    try {
      const res = await fetch(
        `/api/dashboard?from=${f}&to=${t}${force ? "&refresh=1" : ""}`,
        {
          signal: ctrl.signal,
          cache: "no-store",
        }
      );
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* resposta não-JSON (ex.: página de erro 504 da Vercel) */
      }
      if (!res.ok) {
        throw new Error(
          json?.error ||
            (res.status === 504
              ? "O servidor demorou demais para responder. Tente novamente."
              : `Falha ao carregar (HTTP ${res.status})`)
        );
      }
      if (!json) throw new Error("Resposta inválida do servidor.");
      setData(json);
    } catch (e) {
      if (e.name === "AbortError") {
        // abortado pela rede de segurança (≠ cancelado por um request novo)
        if (!timedOut) return;
        setErr("O servidor demorou demais para responder. Tente novamente.");
      } else {
        setErr(e.message);
      }
    } finally {
      clearTimeout(killer);
      if (abortRef.current === ctrl) setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A cada 15 minutos a página se atualiza sozinha, no período que está na
  // tela. `tick` avisa as seções com busca própria (meta, projeção, mês a mês
  // e recompra) para buscarem de novo; os dados antigos ficam na tela até os
  // novos chegarem.
  const [tick, setTick] = useState(0);

  // Upsells do período que está na tela (busca própria, leve)
  const [upsells, setUpsells] = useState(null);
  const pDe = data?.period?.from;
  const pAte = data?.period?.to;
  useEffect(() => {
    if (!pDe || !pAte) return;
    let vivo = true;
    fetch(`/api/dashboard/upsells?from=${pDe}&to=${pAte}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => vivo && setUpsells(j?.erro ? { erro: j.erro } : j))
      .catch((e) => vivo && setUpsells({ erro: String(e?.message || e) }));
    return () => {
      vivo = false;
    };
  }, [pDe, pAte, tick]);
  useAutoRefresh(() => {
    load(from, to);
    setTick((n) => n + 1);
  });

  function applyPreset(p) {
    const t = today();
    let f = firstOfMonth();
    if (p === "7d") f = daysAgo(6);
    else if (p === "30d") f = daysAgo(29);
    setFrom(f);
    setTo(t);
    load(f, t);
  }

  return (
    <div className="wrap">
      <Topo ativa="/" />
      <div className="topbar">
        <div className="title">
          <h1>Visão geral</h1>
          <p>
            Gasto, transações, CPA, ROAS e receita paga · Google Ads + AbacatePay
            + PushinPay + Stripe
            {data?.updatedAt && (
              <>
                {" "}
                · atualizado{" "}
                {new Date(data.updatedAt).toLocaleString("pt-BR", {
                  timeZone: TZ,
                })}{" "}
                · atualiza sozinho a cada 15 min
              </>
            )}
          </p>
        </div>
        <div className="controls">
          <select onChange={(e) => applyPreset(e.target.value)} defaultValue="mes">
            <option value="mes">Mês atual</option>
            <option value="7d">Últimos 7 dias</option>
            <option value="30d">Últimos 30 dias</option>
          </select>
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          <button
            className="btn"
            onClick={() => load(from, to, true)}
            disabled={loading}
          >
            {loading ? "Carregando…" : "Atualizar"}
          </button>
        </div>
      </div>

      {err && (
        <div className="banner">
          Erro: {err}{" "}
          <button className="btn" onClick={() => load(from, to, true)}>
            Tentar de novo
          </button>
        </div>
      )}
      {data?.errors?.length > 0 && (
        <div className="banner">
          Algumas fontes não responderam (números podem estar incompletos):
          <ul>
            {data.errors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      )}
      {/* Diagnóstico ≠ falha. Fica fora do banner vermelho para o vermelho
          continuar significando "tem número faltando". */}
      {data?.notes?.length > 0 && (
        <div className="nota">
          Observações (não afetam os números):
          <ul>
            {data.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>
      )}

      {loading && !data && <div className="loading">Carregando dados…</div>}

      {data && (
        <>
          <MetaSection tick={tick} />
          <Section brand={data.total} color="#2c318c" title="Total" upsells={upsells} />
          <CanaisSection de={data.period?.from} ate={data.period?.to} tick={tick} />
          <ProjecaoSection tick={tick} />
          <ConversaoHojeSection />
          <ConversaoHistoricoSection />
          <MonthlySection tick={tick} />
          <RepeatSection tick={tick} />
        </>
      )}
    </div>
  );
}

// "2026-Q4" -> "4º tri/26"; "2026-12-25" -> "25/12/26"
const triBR = (t) => `${t.slice(-1)}º tri/${t.slice(2, 4)}`;
const dataBR = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(2, 4)}`;

function TaxBlock({ brand }) {
  const lucro = brand.net;
  const det = brand.taxDetalhe;
  const margem = brand.revenue > 0 ? (lucro / brand.revenue) * 100 : null;
  const fixos = brand.custosFixos || [];
  return (
    <>
    <div className="cards" style={{ marginTop: 12 }}>
      <Card
        label="Imposto gerado no período"
        value={fmtMoney(brand.tax)}
        valueColor="var(--red)"
        sub={
          brand.taxRate != null ? (
            <>
              {fmtPct(brand.taxRate)} do faturado · {(brand.regimes || []).join(" + ")}
              {det && det.mensal + det.trimestral > 0 && (
                <span style={{ display: "block", marginTop: 6, lineHeight: 1.5 }}>
                  <strong style={{ color: "var(--text)" }}>Mensal</strong> (PIS, COFINS, ISS):{" "}
                  {fmtMoney(det.mensal)}
                  {det.meses?.length > 0 &&
                    ` · ${det.meses.map((m) => `${m.mes.slice(5, 7)}/${m.mes.slice(2, 4)} vence ${dataBR(m.vencimento)}`).join(", ")}`}
                  <br />
                  <strong style={{ color: "var(--text)" }}>Trimestral</strong> (IRPJ, CSLL):{" "}
                  {fmtMoney(det.trimestral)}
                  {det.trimestres?.length > 0 &&
                    ` · ${det.trimestres.map((t) => `${triBR(t.trimestre)} vence ${dataBR(t.vencimento)}`).join(", ")}`}
                  {det.simples > 0 && (
                    <>
                      <br />
                      <strong style={{ color: "var(--text)" }}>Simples</strong> (DAS, até ago/26):{" "}
                      {fmtMoney(det.simples)}
                    </>
                  )}
                </span>
              )}
            </>
          ) : null
        }
      />
      <Card
        label="Custos fixos"
        value={fmtMoney(brand.fixedCost)}
        valueColor="var(--red)"
        sub={fixos.length ? fixos.map((c) => c.nome).join(" + ") : null}
      />
      <Card
        label="Lucro líquido"
        value={fmtMoney(lucro)}
        valueColor={lucro >= 0 ? "var(--green)" : "var(--red)"}
        sub={
          margem != null
            ? `${margem.toFixed(1).replace(".", ",")}% · receita − mídia − imposto − fixos`
            : null
        }
      />
    </div>
      {det && det.trimestral > 0 && (
        <div className="legend" style={{ display: "block", lineHeight: 1.5, marginTop: 10 }}>
          O imposto aparece pelo que o período <strong>gerou</strong>, não pelo que sai do caixa
          agora. No Lucro Presumido ele é pago em duas partes: PIS, COFINS e ISS todo mês, no mês
          seguinte; IRPJ e CSLL de uma vez por trimestre, até o último dia útil do mês seguinte ao
          fim do trimestre (ou em até 3 quotas mensais). Por isso a parte trimestral vai se
          acumulando nos três meses e só sai do caixa depois. Datas sem considerar feriados;
          confirme os vencimentos com a contabilidade.
        </div>
      )}
    </>
  );
}

// Fechamento projetado do mês corrente (?projecao=1).
// Colunas = cenários, linhas = métricas: com 3 colunas isso lê melhor do que a
// tabela normal, porque o que interessa é comparar o mesmo número entre elas.
// A projeção alimenta duas seções (meta no topo, projeção mais abaixo): uma
// busca só, compartilhada, em vez de duas chamadas iguais à rota.
let projecaoEmCurso = null;
let projecaoTick = null;
const buscaProjecao = (tick = 0) => {
  if (!projecaoEmCurso || projecaoTick !== tick) {
    projecaoTick = tick;
    projecaoEmCurso = fetch("/api/dashboard?projecao=1", { cache: "no-store" }).then((r) =>
      r.json()
    );
    // falhou? a próxima montagem tenta de novo
    projecaoEmCurso.catch(() => {
      projecaoEmCurso = null;
    });
  }
  return projecaoEmCurso;
};

// "sábado −51%, domingo −62% e feriado em dia útil −21%": quanto cada dia
// fraco rende contra um dia útil típico. Vazio quando a rota não mediu o
// índice (histórico curto: tudo vale 1,00).
function textoFimDeSemana(dds) {
  const idx = dds?.revenue;
  if (!idx || dds.medido === false || idx.every((v) => v === 1)) return null;
  const p = (v) => `${v >= 1 ? "+" : "−"}${Math.abs((v - 1) * 100).toFixed(0)}%`;
  const fer = dds.feriado?.revenue;
  return (
    `sábado ${p(idx[6])}, domingo ${p(idx[0])}` +
    (fer != null ? ` e feriado em dia útil ${p(fer)}` : "") +
    " de receita contra um dia útil típico"
  );
}

// Alcance da meta do mês. A meta é o resultado do dia 1 repetido em todos os
// dias do mês; aqui ela é comparada com o realizado e com o fechamento
// projetado no ritmo atual.
function MetaSection({ tick = 0 }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let vivo = true;
    buscaProjecao(tick)
      .then((j) => {
        if (!vivo) return;
        if (j.erro) setErr(j.erro);
        else {
          setErr(null);
          setD(j);
        }
      })
      .catch((e) => vivo && setErr(e.message))
      .finally(() => vivo && setLoading(false));
    return () => {
      vivo = false;
    };
  }, [tick]);

  const titulo = (
    <div className="section-title">
      <span className="dot" style={{ background: "var(--green)" }} />
      Alcance da meta do mês
    </div>
  );
  if (loading) {
    return (
      <>
        {titulo}
        <div className="table-card loading">Carregando…</div>
      </>
    );
  }
  // Sem dia fechado (dia 1 do mês) ainda não existe meta: a seção avisa e sai.
  if (err || !d?.meta) {
    return (
      <>
        {titulo}
        <div className="table-card" style={{ color: "var(--muted)", fontSize: 13 }}>
          {err
            ? `Meta indisponível: ${err}`
            : "A meta do mês aparece quando o dia 1 fechar."}
        </div>
      </>
    );
  }

  const meta = d.meta;
  const real = d.realizado;
  // A meta é igual em todos os dias, então o esperado é a proporção de dias
  // fechados.
  const esperado = (d.diasDecorridos - 1) / d.diasDoMes;
  const fds = textoFimDeSemana(d.diaDaSemana);
  const feriados = (meta.feriados || []).filter((f) => f.diaUtil);
  const itens = [
    { rot: "Receita", campo: "revenue" },
    { rot: "Take rate", campo: "takeRate" },
    { rot: "Lucro líquido", campo: "net" },
  ];
  const pct = (v) => (v == null || !Number.isFinite(v) ? "—" : fmtPct(v));
  const cor = (ok) => (ok ? "var(--green)" : "var(--red)");

  return (
    <>
      {titulo}
      <div className="table-card">
        <div className="legend" style={{ display: "block", lineHeight: 1.5 }}>
          <strong style={{ color: "var(--text)" }}>
            Meta = resultado do dia {fmtDate(meta.base)} repetido nos {d.diasDoMes} dias do mês
          </strong>
          <div style={{ marginTop: 4 }}>
            {fmtMoney(meta.mediaDiaria.revenue)} de receita e{" "}
            {fmtMoney(meta.mediaDiaria.spend)} de investimento por dia, igual em todos os dias:
            a meta não desconta fim de semana nem feriado e não se move ao longo do mês. A
            barra mostra quanto dela já foi realizado; o traço marca onde o mês deveria estar
            hoje ({d.diasDecorridos - 1} de {d.diasDoMes} dias fechados).
          </div>
        </div>

        <div className="cards">
          {itens.map(({ rot, campo }) => {
            const alvo = meta[campo];
            const feito = alvo > 0 ? real[campo] / alvo : null;
            const largura = Math.max(0, Math.min(1, feito || 0)) * 100;
            return (
              <div className="card" key={campo}>
                <div className="label">{rot}</div>
                <div className="value">{pct(feito)}</div>
                <div className="sub">
                  {fmtMoney(real[campo])} de {fmtMoney(alvo)}
                </div>
                <div
                  role="img"
                  aria-label={`${rot}: ${pct(feito)} da meta realizado; esperado até hoje ${pct(esperado)}`}
                  style={{
                    position: "relative",
                    height: 8,
                    borderRadius: 4,
                    background: "var(--panel-2)",
                    margin: "10px 0 8px",
                  }}
                >
                  <div
                    style={{
                      width: `${largura}%`,
                      height: "100%",
                      borderRadius: 4,
                      background: cor(feito != null && feito >= esperado),
                    }}
                  />
                  <div
                    title={`esperado até hoje: ${pct(esperado)}`}
                    style={{
                      position: "absolute",
                      top: -3,
                      left: `calc(${Math.min(100, esperado * 100)}% - 1px)`,
                      width: 2,
                      height: 14,
                      background: "var(--text)",
                    }}
                  />
                </div>
              </div>
            );
          })}
          <div className="card">
            <div className="label">ROAS</div>
            <div
              className="value"
              style={{
                color:
                  real.roas != null && meta.roas != null
                    ? cor(real.roas >= meta.roas)
                    : undefined,
              }}
            >
              {fmtRoas(real.roas)}
            </div>
            <div className="sub">meta {fmtRoas(meta.roas)} (ROAS do dia 1)</div>
          </div>
        </div>

        <div className="legend" style={{ display: "block", lineHeight: 1.5, marginTop: 18 }}>
          <strong style={{ color: "var(--text)" }}>Onde o mês chega no ritmo atual</strong>
          <div style={{ marginTop: 4 }}>
            Os dias já fechados somados à projeção dos dias que faltam, em dois cenários:
            o ritmo de todos os dias fechados do mês e o ritmo só dos últimos 7.{" "}
            {textoFimDeSemana(d.diaDaSemana) ? (
              <>
                O que ainda vai ser vendido é projetado pelo <strong>dia da semana</strong> e
                pelos feriados: nas últimas 8 semanas, {fds}.
                {feriados.length > 0 &&
                  ` Feriados em dia útil neste mês: ${feriados
                    .map((f) => `${fmtDate(f.date)} ${f.nome}`)
                    .join(", ")}.`}
              </>
            ) : (
              <>Ainda sem histórico para ajustar por dia da semana: vale a média simples.</>
            )}
          </div>
        </div>
        <div className="table-scroll">
          <table className="day-table">
            <thead>
              <tr>
                <th />
                <th>Meta</th>
                {d.cenarios.map((c) => (
                  <th key={c.nome} colSpan={3} style={{ textAlign: "right" }}>
                    {c.nome}
                    <div style={{ color: "var(--muted)", fontWeight: 400 }}>
                      base: {c.diasNaBase} dia{c.diasNaBase === 1 ? "" : "s"} ·{" "}
                      {fmtMoney(c.mediaDiaria.revenue)}/dia
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {itens.map(({ rot, campo }) => (
                <tr key={campo}>
                  <td style={{ whiteSpace: "nowrap" }}>{rot}</td>
                  <td>{fmtMoney(meta[campo])}</td>
                  {d.cenarios.map((c) => {
                    const alvo = meta[campo];
                    const razao = alvo > 0 ? c[campo] / alvo : null;
                    const dif = c[campo] - alvo;
                    const bate = razao != null && razao >= 1;
                    return (
                      <Fragment key={c.nome}>
                        <td style={{ fontWeight: 600 }}>{fmtMoney(c[campo])}</td>
                        <td style={{ color: cor(bate) }}>{pct(razao)} da meta</td>
                        <td style={{ color: cor(bate) }}>
                          {dif >= 0 ? "+" : "−"}
                          {fmtMoney(Math.abs(dif))}
                        </td>
                      </Fragment>
                    );
                  })}
                </tr>
              ))}
              <tr>
                <td>ROAS</td>
                <td>{fmtRoas(meta.roas)}</td>
                {d.cenarios.map((c) => {
                  const bate = c.roas != null && meta.roas != null && c.roas >= meta.roas;
                  return (
                    <Fragment key={c.nome}>
                      <td style={{ fontWeight: 600, color: cor(bate) }}>{fmtRoas(c.roas)}</td>
                      <td />
                      <td />
                    </Fragment>
                  );
                })}
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function ProjecaoSection({ tick = 0 }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let vivo = true;
    buscaProjecao(tick)
      .then((j) => {
        if (!vivo) return;
        if (j.erro) setErr(j.erro);
        else {
          setErr(null);
          setD(j);
        }
      })
      .catch((e) => vivo && setErr(e.message))
      .finally(() => vivo && setLoading(false));
    return () => {
      vivo = false;
    };
  }, [tick]);

  const colunas = d ? [d.realizado, ...d.cenarios] : [];
  // Mês seguinte: ao lado, o fechamento projetado do mês corrente como régua.
  const nomeMes = (mes) =>
    new Date(`${mes}-15T12:00:00Z`).toLocaleDateString("pt-BR", {
      month: "long",
      timeZone: "UTC",
    });
  const prox = d?.proximoMes;
  const colunasProx = prox
    ? [
        { ...d.cenarios[0], nome: `${nomeMes(d.mes)} (fechamento projetado)`, diasNaBase: null },
        ...prox.cenarios.map((c) => ({ ...c, nome: `${nomeMes(prox.mes)} · ${c.nome}` })),
      ]
    : [];
  const tabela = (cols) => (
    <div className="table-scroll">
      <table className="day-table">
        <thead>
          <tr>
            <th />
            {cols.map((c) => (
              <th key={c.nome} style={{ textAlign: "right" }}>
                {c.nome}
                {c.diasNaBase != null && (
                  <div style={{ color: "var(--muted)", fontWeight: 400 }}>
                    base: {c.diasNaBase} dia{c.diasNaBase === 1 ? "" : "s"} ·{" "}
                    {fmtMoney(c.mediaDiaria.revenue)}/dia
                  </div>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {linhas.map((l) => (
            <tr key={l.rot}>
              <td style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>{l.rot}</td>
              {cols.map((c) => (
                <td
                  key={c.nome}
                  className={l.cls ? l.cls(c) : undefined}
                  style={l.forte ? { fontWeight: 600 } : undefined}
                >
                  {l.get(c)}
                  {l.sub?.(c) && (
                    <span style={{ color: "var(--muted)", fontWeight: 400 }}> {l.sub(c)}</span>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  const linhas = [
    { rot: "Investimento", get: (c) => fmtMoney(c.spend), cls: () => "neg" },
    { rot: "Receita", get: (c) => fmtMoney(c.revenue) },
    {
      rot: "Take rate",
      get: (c) => fmtMoney(c.takeRate),
      cls: (c) => (c.takeRate >= 0 ? "pos" : "neg"),
    },
    {
      rot: "Imposto",
      get: (c) => fmtMoney(c.tax),
      sub: (c) => (c.taxRate != null ? fmtPct(c.taxRate) : null),
      cls: () => "neg",
    },
    { rot: "Custos fixos", get: (c) => fmtMoney(c.fixedCost), cls: () => "neg" },
    {
      rot: "Lucro líquido",
      get: (c) => fmtMoney(c.net),
      sub: (c) => (c.margem != null ? fmtPct(c.margem) + " de margem" : null),
      cls: (c) => (c.net >= 0 ? "pos" : "neg"),
      forte: true,
    },
    { rot: "ROAS", get: (c) => fmtRoas(c.roas) },
  ];

  return (
    <>
      <div className="section-title">
        <span className="dot" style={{ background: "var(--amber)" }} />
        Projeção do mês
      </div>

      {loading && <div className="table-card loading">Carregando…</div>}
      {err && <div className="banner">Projeção indisponível: {err}</div>}

      {d && (
        <div className="table-card">
          <div className="legend" style={{ display: "block", lineHeight: 1.5 }}>
            <strong style={{ color: "var(--text)" }}>
              Como o mês fecha se o ritmo continuar
            </strong>
            <div style={{ marginTop: 4 }}>
              {d.diasDecorridos} de {d.diasDoMes} dias corridos. A média diária usa
              só os dias <strong>fechados</strong> (1 a {d.diasDecorridos - 1}) —
              hoje está pela metade e puxaria o ritmo para baixo.
              {textoFimDeSemana(d.diaDaSemana) &&
                ` Os dias que faltam são projetados pelo dia da semana e pelos feriados (${textoFimDeSemana(d.diaDaSemana)}), não pela média simples.`}
              {" "}O imposto da projeção é <strong>recalculado</strong> sobre a receita
              projetada, não multiplicado: o adicional de IRPJ só incide acima de{" "}
              R$ 20 mil de lucro presumido por mês do trimestre, então a alíquota
              efetiva sobe conforme o mês cresce.
              {d.custosFixos?.length > 0 &&
                ` Nos cenários, ${d.custosFixos.map((c) => c.nome).join(" + ")} entram cheios (${fmtMoney(d.custoFixoMensal)}); no realizado, só a parte proporcional aos dias já corridos.`}
            </div>
          </div>
          {tabela(colunas)}

          {prox && (
            <>
              <div
                className="legend"
                style={{ display: "block", lineHeight: 1.5, marginTop: 20 }}
              >
                <strong style={{ color: "var(--text)" }}>
                  E {nomeMes(prox.mes)}, se o ritmo de hoje se mantiver
                </strong>
                <div style={{ marginTop: 4 }}>
                  O mesmo ritmo de receita e investimento, aplicado aos {prox.dias} dias de{" "}
                  {nomeMes(prox.mes)} com o peso de cada dia da semana e dos feriados. É uma régua, não uma
                  previsão: não considera feriados, sazonalidade nem mudança de verba. O imposto é
                  recalculado na sequência do trimestre e os custos fixos entram cheios.
                </div>
              </div>
              {tabela(colunasProx)}
            </>
          )}
        </div>
      )}
    </>
  );
}

// Tabela mês a mês. Rota separada (?mensal=1), buscada em paralelo.
function MonthlySection({ tick = 0 }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let vivo = true;
    fetch("/api/dashboard?mensal=1&meses=12", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        if (!vivo) return;
        if (j.erro) setErr(j.erro);
        else {
          setErr(null);
          setD(j);
        }
      })
      .catch((e) => vivo && setErr(e.message))
      .finally(() => vivo && setLoading(false));
    return () => {
      vivo = false;
    };
  }, [tick]);

  const fmtMes = (m) => {
    const [y, mm] = m.split("-");
    const nomes = ["jan","fev","mar","abr","mai","jun","jul","ago","set","out","nov","dez"];
    return `${nomes[Number(mm) - 1]}/${y.slice(2)}`;
  };

  return (
    <>
      <div className="section-title">
        <span className="dot" style={{ background: "#2c318c" }} />
        Mês a mês
      </div>

      {loading && <div className="table-card loading">Carregando…</div>}
      {err && <div className="banner">Mês a mês indisponível: {err}</div>}

      {d && (
        <div className="table-card">
          <div className="legend" style={{ display: "block", lineHeight: 1.5 }}>
            <strong style={{ color: "var(--text)" }}>Todos os meses</strong>
            <div style={{ marginTop: 4 }}>
              O mês corrente ({fmtMes(d.mesIncompleto)}) está <strong>incompleto</strong> —
              não leia como queda.
              {d.custosFixos?.length > 0 &&
                ` Custos fixos (${d.custosFixos.map((c) => c.nome).join(" + ")}) entram cheios no mês fechado e proporcionais no mês corrente.`}
              {d.semFunil && " O funil não respondeu; criadas e conversão ficam em —."}
            </div>
          </div>
          <div className="table-scroll">
            <table className="day-table">
              <thead>
                <tr>
                  <th>Mês</th>
                  <th>Gasto</th>
                  <th>Receita</th>
                  <th>Take rate</th>
                  <th>Transações</th>
                  <th>Ticket</th>
                  <th>CPA</th>
                  <th>ROAS</th>
                  <th>Criadas</th>
                  <th>Conversão</th>
                  <th>Imposto</th>
                  <th>Fixos</th>
                  <th>Lucro líq.</th>
                </tr>
              </thead>
              <tbody>
                {d.linhas.map((l) => (
                  <tr key={l.mes}>
                    <td>
                      {fmtMes(l.mes)}
                      {l.mes === d.mesIncompleto && (
                        <span style={{ color: "var(--amber)" }}> ·parcial</span>
                      )}
                    </td>
                    <td>{fmtMoney(l.spend)}</td>
                    <td>{fmtMoney(l.revenue)}</td>
                    <td className={l.takeRate >= 0 ? "pos" : "neg"}>
                      {fmtMoney(l.takeRate)}
                    </td>
                    <td>{fmtNum(l.transactions)}</td>
                    <td>{fmtMoney(l.ticket)}</td>
                    <td>{fmtMoney(l.cpa)}</td>
                    <td>{fmtRoas(l.roas)}</td>
                    <td>{l.created > 0 ? fmtNum(l.created) : "—"}</td>
                    <td>{fmtPct(l.conversion)}</td>
                    <td className="neg">
                      {fmtMoney(l.tax)}
                      {l.taxRate != null && (
                        <span style={{ color: "var(--muted)" }}>
                          {" "}
                          {fmtPct(l.taxRate)}
                        </span>
                      )}
                    </td>
                    <td className="neg">{fmtMoney(l.fixedCost)}</td>
                    <td className={l.net >= 0 ? "pos" : "neg"}>{fmtMoney(l.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

// Recompra por e-mail — vem do Postgres (view vw_transactions_paid), não das
// APIs de pagamento. Mesma rota do dashboard, ramo ?repeat=1, mas buscada
// separadamente para não segurar o resto da tela.
function RepeatSection({ tick = 0 }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let vivo = true;
    fetch("/api/dashboard?repeat=1", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        if (!vivo) return;
        if (j.erro) setErr(j.erro);
        else {
          setErr(null);
          setD(j);
        }
      })
      .catch((e) => vivo && setErr(e.message))
      .finally(() => vivo && setLoading(false));
    return () => {
      vivo = false;
    };
  }, [tick]);

  return (
    <>
      <div className="section-title">
        <span className="dot" style={{ background: "var(--amber)" }} />
        Recompra por e-mail
      </div>

      {loading && <div className="table-card loading">Consultando o banco…</div>}

      {err && (
        <div className="banner">
          Recompra indisponível: {err}
        </div>
      )}

      {d && (
        <div className="table-card">
          <div className="legend" style={{ display: "block", lineHeight: 1.5 }}>
            <strong style={{ color: "var(--text)" }}>
              De cada compra, quantas voltaram em até N dias
            </strong>
            <div style={{ marginTop: 4 }}>
              {fmtNum(d.totalCompras)} compras de {fmtNum(d.totalEmails)} e-mails
              nos últimos {d.lookbackDias} dias. Cada compra é uma âncora: a
              pergunta é se aquele e-mail comprou de novo dentro da janela.
            </div>
            <div style={{ marginTop: 4 }}>
              Compras recentes demais para terem completado a janela ficam de
              fora da contagem — por isso "âncoras" cai nas janelas longas. Sem
              isso, 90 dias apareceria menor do que é.
            </div>
            <div style={{ marginTop: 4 }}>
              <strong style={{ color: "var(--amber)" }}>
                As linhas não se comparam entre si.
              </strong>{" "}
              Cada janela usa um conjunto de âncoras diferente (olhe a coluna
              Âncoras): a de 90 dias só enxerga compras de 90+ dias atrás, que
              são outra safra de cliente. Compare cada linha com ela mesma ao
              longo do tempo, não uma com a outra.
            </div>
            {d.minGapMinutos > 0 && (
              <div style={{ marginTop: 4 }}>
                Ignorando recompras em menos de {d.minGapMinutos} min — upsell e
                order bump da mesma sessão não contam.
              </div>
            )}
          </div>
          <div className="table-scroll">
            <table className="day-table">
              <thead>
                <tr>
                  <th>Janela</th>
                  <th>Âncoras</th>
                  <th>Com recompra</th>
                  <th>Taxa</th>
                  <th></th>
                  <th>Compras por e-mail</th>
                </tr>
              </thead>
              <tbody>
                {d.janelas.map((j) => (
                  <tr key={j.dias}>
                    <td>{j.dias} dias</td>
                    <td>{fmtNum(j.ancoras)}</td>
                    <td>{fmtNum(j.comRecompra)}</td>
                    <td>{fmtPct(j.taxa)}</td>
                    <td style={{ width: "34%" }}>
                      <span className="bar">
                        <i style={{ width: `${Math.min(100, (j.taxa || 0) * 100)}%` }} />
                      </span>
                    </td>
                    <td>
                      {j.comprasPorEmail == null
                        ? "—"
                        : j.comprasPorEmail.toFixed(2).replace(".", ",")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {d.quandoVoltam?.total > 0 && (
            <>
              <div
                className="legend"
                style={{ display: "block", lineHeight: 1.5, marginTop: 22 }}
              >
                <strong style={{ color: "var(--text)" }}>
                  Quando acontece a próxima compra
                </strong>
                <div style={{ marginTop: 4 }}>
                  Das {fmtNum(d.quandoVoltam.total)} compras que tiveram uma
                  seguinte, quanto tempo passou até ela. Os dois primeiros baldes
                  são upsell e order bump da mesma sessão, não alguém voltando —
                  é o tamanho deles que diz se a taxa lá de cima está inflada.
                </div>
              </div>
              <div className="table-scroll">
                <table className="day-table">
                  <thead>
                    <tr>
                      <th>Intervalo até a próxima</th>
                      <th>Compras</th>
                      <th>Fatia</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.quandoVoltam.baldes.map((b, i) => (
                      <tr key={b.rotulo}>
                        <td>{b.rotulo}</td>
                        <td>{fmtNum(b.n)}</td>
                        <td>{fmtPct(b.fatia)}</td>
                        <td style={{ width: "34%" }}>
                          <span className="bar">
                            <i
                              style={{
                                width: `${Math.min(100, (b.fatia || 0) * 100)}%`,
                                background: i < 2 ? "var(--red)" : "var(--amber)",
                              }}
                            />
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}

function Section({ brand, color, title, upsells }) {
  return (
    <>
      <BrandBlock brand={brand} color={color} upsells={upsells} />
      {brand.tax != null && <TaxBlock brand={brand} />}
      <SourceBreakdown sources={brand.sources} total={brand.revenue} />
      <ChartCard series={brand.series} title={`${title} — dia a dia`} />
      <DayTable
        series={brand.series}
        title={`${title} — tabela dia a dia`}
        comImposto={brand.tax != null}
      />
    </>
  );
}

// De onde veio cada real. Uma fonte com R$ 0,00 (ou ausente da lista) é o
// sinal de que ela está desligada, falhando ou sem chave configurada —
// sem isso, receita faltando parece simplesmente venda fraca.
function SourceBreakdown({ sources, total }) {
  if (!sources || sources.length === 0) return null;
  return (
    <div className="table-card">
      <div className="legend">
        <strong style={{ color: "var(--text)" }}>Receita por fonte</strong>
      </div>
      <div className="table-scroll">
        <table className="day-table">
          <thead>
            <tr>
              <th>Fonte</th>
              <th>Receita</th>
              <th>% do total</th>
              <th>Transações</th>
              <th>Ticket</th>
              <th>Criadas</th>
              <th>Pagas</th>
              <th>Conversão</th>
            </tr>
          </thead>
          <tbody>
            {sources.map((s) => (
              <tr key={s.source}>
                <td>{s.source}</td>
                <td>{fmtMoney(s.revenue)}</td>
                <td>{total > 0 ? ((s.revenue / total) * 100).toFixed(1) + "%" : "—"}</td>
                <td>{fmtNum(s.transactions)}</td>
                <td>
                  {fmtMoney(s.transactions > 0 ? s.revenue / s.transactions : null)}
                </td>
                <td>{s.created > 0 ? fmtNum(s.created) : "—"}</td>
                <td>{s.created > 0 ? fmtNum(s.convPaid) : "—"}</td>
                <td>{fmtPct(s.created > 0 ? s.convPaid / s.created : null)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// Card de upsells: as duas contas, cada uma com a sua pergunta.
function CardUpsells({ u }) {
  if (!u) return <Card label="Upsells" value="…" sub="carregando" />;
  if (u.erro) return <Card label="Upsells" value="—" sub="indisponível" />;
  const cd = u.comprouDepois;
  return (
    <div
      className="card"
      title={
        "Upsell = venda paga de quem já tinha outra compra paga nas " +
        cd.janelaHoras +
        " h anteriores. Embaixo, o que o checkout marca como upsell: inclui produtos " +
        "comprados direto da landing, por isso é bem maior."
      }
    >
      <div className="label">Upsells</div>
      <div className="value">{fmtNum(cd.vendas)}</div>
      <div className="sub">
        compraram de novo em até {cd.janelaHoras} h · {fmtPct(cd.fatiaVendas)} das transações ·{" "}
        {fmtMoney(cd.receita)}
      </div>
      <div className="sub" style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--border)" }}>
        Marcados como upsell pelo sistema: {fmtNum(u.upsells)} ({fmtPct(u.fatiaVendas)}) ·{" "}
        {fmtMoney(u.receita)}
      </div>
    </div>
  );
}

function BrandBlock({ brand, color, upsells }) {
  const takeRate = brand.revenue - brand.spend;
  const margin =
    brand.revenue > 0 ? ((takeRate / brand.revenue) * 100).toFixed(0) : null;
  const ant = brand.anterior || null;
  const d = (campo, melhorQuando) =>
    ant ? (
      <Delta atual={brand[campo]} anterior={ant[campo]} melhorQuando={melhorQuando} />
    ) : null;
  return (
    <>
      <div className="section-title">
        <span className="dot" style={{ background: color }} />
        {brand.name}
      </div>
      <div className="cards cards-4">
        <Card label="Gasto" value={fmtMoney(brand.spend)} delta={d("spend", null)} />
        <Card
          label="Receita paga"
          value={fmtMoney(brand.revenue)}
          delta={d("revenue", "maior")}
        />
        <Card
          label="Take rate"
          value={fmtMoney(takeRate)}
          valueColor={takeRate >= 0 ? "var(--green)" : "var(--red)"}
          sub={margin != null ? `${margin}% da receita` : null}
          delta={
            ant ? (
              <Delta atual={takeRate} anterior={ant.takeRate} melhorQuando="maior" />
            ) : null
          }
        />
        <Card label="ROAS" value={fmtRoas(brand.roas)} delta={d("roas", "maior")} />
        <Card
          label="Transações"
          value={fmtNum(brand.transactions)}
          sub={brand.ticket != null ? `Ticket ${fmtMoney(brand.ticket)}` : null}
          delta={d("transactions", "maior")}
        />
        {upsells !== undefined && <CardUpsells u={upsells} />}
        <Card label="CPA" value={fmtMoney(brand.cpa)} delta={d("cpa", "menor")} />
        <Card
          label="Conversão"
          value={fmtPct(brand.conversion)}
          sub={
            brand.created > 0
              ? `${fmtNum(brand.convPaid)} pagas de ${fmtNum(brand.created)} criadas`
              : "sem dados de cobranças criadas"
          }
          delta={d("conversion", "maior")}
        />
      </div>
    </>
  );
}

function Card({ label, value, sub, valueColor, delta }) {
  return (
    <div className="card">
      <div className="label">{label}</div>
      <div className="value" style={valueColor ? { color: valueColor } : undefined}>
        {value}
      </div>
      {sub && <div className="sub">{sub}</div>}
      {delta}
    </div>
  );
}

// enriquece a série diária com CPA e ROAS calculados
function enrich(series) {
  return (series || []).map((p) => ({
    ...p,
    cpa: p.transactions > 0 ? p.spend / p.transactions : null,
    roas: p.spend > 0 ? p.revenue / p.spend : null,
    takeRate: p.revenue - p.spend,
    conversion: p.created > 0 ? p.convPaid / p.created : null,
  }));
}

function DayTable({ series, title, comImposto }) {
  const rows = useMemo(() => enrich(series).slice().reverse(), [series]);

  if (rows.length === 0) return null;

  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  const tSpend = sum("spend");
  const tRevenue = sum("revenue");
  const tTx = sum("transactions");
  const tCreated = sum("created");
  const tConvPaid = sum("convPaid");
  const tTax = rows.reduce((a, r) => a + (r.tax || 0), 0);
  const tFixo = rows.reduce((a, r) => a + (r.fixedCost || 0), 0);

  return (
    <div className="table-card">
      <div className="legend">
        <strong style={{ color: "var(--text)" }}>{title}</strong>
      </div>
      <div className="table-scroll">
        <table className="day-table">
          <thead>
            <tr>
              <th>Data</th>
              <th>Gasto</th>
              <th>Receita</th>
              <th>Take rate</th>
              <th>Transações</th>
              <th>Ticket</th>
              <th>CPA</th>
              <th>ROAS</th>
              <th>Criadas</th>
              <th>Conversão</th>
              {comImposto && <th>Imposto</th>}
              {comImposto && <th>Fixos</th>}
              {comImposto && <th>Lucro líq.</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.date}>
                <td>{fmtDate(r.date)}</td>
                <td>{fmtMoney(r.spend)}</td>
                <td>{fmtMoney(r.revenue)}</td>
                <td className={r.takeRate >= 0 ? "pos" : "neg"}>
                  {fmtMoney(r.takeRate)}
                </td>
                <td>{fmtNum(r.transactions)}</td>
                <td>
                  {fmtMoney(r.transactions > 0 ? r.revenue / r.transactions : null)}
                </td>
                <td>{fmtMoney(r.cpa)}</td>
                <td>{fmtRoas(r.roas)}</td>
                <td>{r.created > 0 ? fmtNum(r.created) : "—"}</td>
                <td>{fmtPct(r.conversion)}</td>
                {comImposto && <td className="neg">{fmtMoney(r.tax)}</td>}
                {comImposto && <td className="neg">{fmtMoney(r.fixedCost)}</td>}
                {comImposto && (
                  <td className={r.net >= 0 ? "pos" : "neg"}>{fmtMoney(r.net)}</td>
                )}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>Total</td>
              <td>{fmtMoney(tSpend)}</td>
              <td>{fmtMoney(tRevenue)}</td>
              <td className={tRevenue - tSpend >= 0 ? "pos" : "neg"}>
                {fmtMoney(tRevenue - tSpend)}
              </td>
              <td>{fmtNum(tTx)}</td>
              <td>{fmtMoney(tTx > 0 ? tRevenue / tTx : null)}</td>
              <td>{fmtMoney(tTx > 0 ? tSpend / tTx : null)}</td>
              <td>{fmtRoas(tSpend > 0 ? tRevenue / tSpend : null)}</td>
              <td>{tCreated > 0 ? fmtNum(tCreated) : "—"}</td>
              <td>{fmtPct(tCreated > 0 ? tConvPaid / tCreated : null)}</td>
              {comImposto && <td className="neg">{fmtMoney(tTax)}</td>}
              {comImposto && <td className="neg">{fmtMoney(tFixo)}</td>}
              {comImposto && (
                <td className={tRevenue - tSpend - tTax - tFixo >= 0 ? "pos" : "neg"}>
                  {fmtMoney(tRevenue - tSpend - tTax - tFixo)}
                </td>
              )}
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

const C_SPEND = "#2c318c";
const C_REVENUE = "#0b8a4f";
const C_CPA = "#c2700a";
const C_ROAS = "#7c3aed";

function ChartCard({ series, title }) {
  const [hover, setHover] = useState(null);

  const W = 1080;
  const H = 260;
  const pad = { t: 16, r: 48, b: 28, l: 56 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;

  const points = useMemo(() => enrich(series), [series]);

  // eixo esquerdo: R$ (gasto/receita) · eixo direito: CPA (R$) e ROAS (x)
  const maxVal = useMemo(() => {
    let m = 0;
    for (const p of points) m = Math.max(m, p.spend, p.revenue);
    return m || 1;
  }, [points]);
  const maxR = useMemo(() => {
    let m = 0;
    for (const p of points) m = Math.max(m, p.cpa || 0, p.roas || 0);
    return m || 1;
  }, [points]);

  if (points.length === 0) {
    return (
      <div className="chart-card">
        <div className="legend">
          <strong style={{ color: "var(--text)" }}>{title}</strong>
        </div>
        <div className="loading">Sem dados no período.</div>
      </div>
    );
  }

  const x = (i) =>
    pad.l + (points.length === 1 ? iw / 2 : (i / (points.length - 1)) * iw);
  const y = (v) => pad.t + ih - (v / maxVal) * ih;
  const yR = (v) => pad.t + ih - (v / maxR) * ih;

  const linePath = (key, scale = y) =>
    points
      .map((p, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${scale(p[key]).toFixed(1)}`)
      .join(" ");

  // caminho que pula pontos nulos (dias sem transação não têm CPA/ROAS)
  const gapPath = (key, scale) => {
    let d = "";
    let pen = false;
    points.forEach((p, i) => {
      const v = p[key];
      if (v == null || !Number.isFinite(v)) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"} ${x(i).toFixed(1)} ${scale(v).toFixed(1)} `;
      pen = true;
    });
    return d.trim();
  };

  const ticks = 4;
  const gridVals = Array.from({ length: ticks + 1 }, (_, i) => (maxVal / ticks) * i);

  return (
    <div className="chart-card" style={{ position: "relative" }}>
      <div className="legend">
        <strong style={{ color: "var(--text)", marginRight: "auto" }}>
          {title}
        </strong>
        <span>
          <i style={{ background: C_SPEND }} /> Gasto
        </span>
        <span>
          <i style={{ background: C_REVENUE }} /> Receita paga
        </span>
        <span>
          <i style={{ background: C_CPA }} /> CPA
        </span>
        <span>
          <i style={{ background: C_ROAS }} /> ROAS
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        style={{ display: "block" }}
        onMouseLeave={() => setHover(null)}
      >
        {gridVals.map((g, i) => (
          <g key={i}>
            <line
              x1={pad.l}
              x2={W - pad.r}
              y1={y(g)}
              y2={y(g)}
              stroke="#e3e8fa"
              strokeWidth="1"
            />
            <text
              x={pad.l - 8}
              y={y(g) + 4}
              fill="#6b6d82"
              fontSize="11"
              textAnchor="end"
            >
              {g >= 1000 ? (g / 1000).toFixed(1) + "k" : Math.round(g)}
            </text>
            <text
              x={W - pad.r + 8}
              y={y(g) + 4}
              fill="#6b6d82"
              fontSize="11"
              textAnchor="start"
            >
              {(((maxR / ticks) * i) || 0).toFixed(1)}
            </text>
          </g>
        ))}

        <path d={linePath("spend")} fill="none" stroke={C_SPEND} strokeWidth="2.5" />
        <path
          d={linePath("revenue")}
          fill="none"
          stroke={C_REVENUE}
          strokeWidth="2.5"
        />
        <path
          d={gapPath("cpa", yR)}
          fill="none"
          stroke={C_CPA}
          strokeWidth="2"
          strokeDasharray="5 4"
        />
        <path
          d={gapPath("roas", yR)}
          fill="none"
          stroke={C_ROAS}
          strokeWidth="2"
          strokeDasharray="5 4"
        />

        {points.map((p, i) => (
          <g key={i}>
            <circle cx={x(i)} cy={y(p.spend)} r="2.5" fill={C_SPEND} />
            <circle cx={x(i)} cy={y(p.revenue)} r="2.5" fill={C_REVENUE} />
            {p.cpa != null && (
              <circle cx={x(i)} cy={yR(p.cpa)} r="2" fill={C_CPA} />
            )}
            {p.roas != null && (
              <circle cx={x(i)} cy={yR(p.roas)} r="2" fill={C_ROAS} />
            )}
            <rect
              x={x(i) - (iw / points.length) / 2}
              y={pad.t}
              width={iw / points.length}
              height={ih}
              fill="transparent"
              onMouseEnter={() => setHover({ i, px: x(i) })}
            />
          </g>
        ))}

        {points.map((p, i) =>
          i % Math.ceil(points.length / 10) === 0 ? (
            <text
              key={i}
              x={x(i)}
              y={H - 8}
              fill="#6b6d82"
              fontSize="10"
              textAnchor="middle"
            >
              {fmtDate(p.date)}
            </text>
          ) : null
        )}
      </svg>

      {hover && (
        <div
          className="tooltip"
          style={{
            left: `${(hover.px / W) * 100}%`,
            top: 70,
          }}
        >
          <b>{fmtDate(points[hover.i].date)}</b>
          <div className="t-row">Gasto: {fmtMoney(points[hover.i].spend)}</div>
          <div className="t-row">Receita: {fmtMoney(points[hover.i].revenue)}</div>
          <div className="t-row">
            Take rate: {fmtMoney(points[hover.i].takeRate)}
          </div>
          <div className="t-row">
            Transações: {fmtNum(points[hover.i].transactions)}
          </div>
          <div className="t-row">
            Conversão: {fmtPct(points[hover.i].conversion)}
            {points[hover.i].created > 0 &&
              ` (${fmtNum(points[hover.i].convPaid)}/${fmtNum(points[hover.i].created)})`}
          </div>
          <div className="t-row">CPA: {fmtMoney(points[hover.i].cpa)}</div>
          <div className="t-row">ROAS: {fmtRoas(points[hover.i].roas)}</div>
        </div>
      )}
    </div>
  );
}
