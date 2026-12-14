"use client";

// app/components/Produtos.js
//
//   <ProdutosSection />  -> venda e conversão por produto (produto do banco),
//                           quem mexeu na conversão e de qual campanha veio
//                           cada cobrança.
//
// Monta sozinha o próprio fetch em /api/dashboard/produtos.

import { Component, Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useAutoRefresh } from "./useAutoRefresh";

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const NUM = new Intl.NumberFormat("pt-BR");
const ok = (v) => v != null && Number.isFinite(v);
const fmtMoney = (v) => (ok(v) ? BRL.format(v) : "—");
const fmtNum = (v) => (ok(v) ? NUM.format(Math.round(v)) : "—");
const fmtPct = (v) => (ok(v) ? (v * 100).toFixed(1).replace(".", ",") + "%" : "—");
const fmtDia = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
// pontos percentuais com sinal: "+1,2 pp"
const fmtPP = (v) =>
  ok(v) ? `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v * 100).toFixed(1).replace(".", ",")} pp` : "—";
// vendas a mais ou a menos, com sinal
const fmtVendas = (v) =>
  ok(v) ? `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1).replace(".", ",")}` : "—";
const corSinal = (v, limiar = 0) =>
  !ok(v) || Math.abs(v) <= limiar ? undefined : v > 0 ? "var(--green)" : "var(--red)";

const AZUL_ESCURO = "#2c318c";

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
    console.error("[Produtos] quebrou:", erro, info);
  }
  render() {
    if (this.state.erro) {
      return (
        <div className="table-card" style={{ color: "var(--muted)", fontSize: 13 }}>
          <strong style={{ color: "var(--amber)" }}>A página de produtos não carregou.</strong>{" "}
          Erro: <code>{String(this.state.erro?.message || this.state.erro)}</code>
        </div>
      );
    }
    return this.props.children;
  }
}

const JANELAS = [
  { dias: 1, rot: "hoje" },
  { dias: 7, rot: "7 dias" },
  { dias: 14, rot: "14 dias" },
  { dias: 30, rot: "30 dias" },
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

// Barra de conversão com o traço da referência (média do produto ou geral).
function BarraConv({ valor, referencia }) {
  if (!ok(valor)) return <>—</>;
  const pior = ok(referencia) && valor < referencia;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
      <span
        aria-hidden="true"
        style={{
          position: "relative",
          width: 64,
          height: 8,
          borderRadius: 4,
          background: "var(--border)",
          flex: "0 0 auto",
        }}
      >
        <span
          style={{
            display: "block",
            width: `${Math.min(100, valor * 100)}%`,
            height: "100%",
            borderRadius: 4,
            background: pior ? "var(--red)" : "#5b7cfa",
          }}
        />
        {ok(referencia) && (
          <span
            style={{
              position: "absolute",
              top: -2,
              left: `calc(${Math.min(100, referencia * 100)}% - 1px)`,
              width: 2,
              height: 12,
              background: "var(--text)",
            }}
          />
        )}
      </span>
      <span style={{ fontVariantNumeric: "tabular-nums" }}>{fmtPct(valor)}</span>
    </span>
  );
}

// Tabela com cabeçalho ordenável e uma linha de detalhe que abre ao clicar.
function Tabela({ colunas, linhas, chave, ordemInicial, detalhe, rodape }) {
  const [ordem, setOrdem] = useState(ordemInicial);
  const [aberta, setAberta] = useState(null);
  const ordenadas = useMemo(() => {
    const col = colunas.find((c) => c.id === ordem.id);
    const val = col?.valor || (() => null);
    return [...linhas].sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      const c = typeof va === "string" ? va.localeCompare(vb, "pt-BR") : va - vb;
      return ordem.desc ? -c : c;
    });
  }, [linhas, colunas, ordem]);

  return (
    <div className="table-scroll">
      <table className="day-table">
        <thead>
          <tr>
            {colunas.map((c) => {
              const ativa = ordem.id === c.id;
              return (
                <th key={c.id} aria-sort={ativa ? (ordem.desc ? "descending" : "ascending") : "none"}>
                  <button
                    type="button"
                    title={c.dica || "Ordenar por esta coluna"}
                    onClick={() =>
                      setOrdem((o) =>
                        o.id === c.id ? { id: c.id, desc: !o.desc } : { id: c.id, desc: !c.texto }
                      )
                    }
                    style={{ all: "unset", cursor: "pointer", color: ativa ? "var(--text)" : "inherit" }}
                  >
                    {c.rot}
                    {ativa ? (ordem.desc ? " ▼" : " ▲") : ""}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {ordenadas.map((l) => {
            const id = l[chave];
            const abre = Boolean(detalhe);
            const estaAberta = abre && aberta === id;
            return (
              <Fragment key={id}>
                <tr>
                  {colunas.map((c, i) => (
                    <td key={c.id} style={c.estilo?.(l)}>
                      {i === 0 && abre ? (
                        <button
                          type="button"
                          onClick={() => setAberta(estaAberta ? null : id)}
                          aria-expanded={estaAberta}
                          style={{ all: "unset", cursor: "pointer", color: "var(--text)" }}
                        >
                          <span style={{ color: "var(--muted)", marginRight: 6 }}>
                            {estaAberta ? "▾" : "▸"}
                          </span>
                          {c.celula(l)}
                        </button>
                      ) : (
                        c.celula(l)
                      )}
                    </td>
                  ))}
                </tr>
                {estaAberta && (
                  <tr>
                    <td
                      colSpan={colunas.length}
                      style={{ background: "var(--panel-2)", padding: "12px 16px" }}
                    >
                      {detalhe(l)}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
        {rodape && (
          <tfoot>
            <tr>
              {colunas.map((c) => (
                <td key={c.id}>{c.total ? c.total(rodape) : ""}</td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

// Sub-tabela simples dentro da linha aberta.
function Sub({ titulo, cabecalho, linhas }) {
  return (
    <div style={{ whiteSpace: "normal" }}>
      <div style={{ color: "var(--muted)", fontSize: 12, marginBottom: 6 }}>{titulo}</div>
      <table className="day-table" style={{ width: "auto", minWidth: "60%" }}>
        <thead>
          <tr>
            {cabecalho.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {linhas.map((l, i) => (
            <tr key={i}>
              {l.map((c, j) => (
                <td key={j} style={j === 0 ? { color: "var(--text)" } : undefined}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Conteudo() {
  const [dias, setDias] = useState(7);
  const [intervalo, setIntervalo] = useState(null);
  const [de, setDe] = useState("");
  const [ate, setAte] = useState("");
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [carregando, setCarregando] = useState(true);
  const [em, setEm] = useState(null);
  const [aba, setAba] = useState("produtos");

  const busca = useCallback(() => {
    setCarregando(true);
    setErr(null);
    const qs = intervalo ? `from=${intervalo.de}&to=${intervalo.ate}` : `dias=${dias}`;
    fetch(`/api/dashboard/produtos?${qs}`, { cache: "no-store" })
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

  const t = d?.total;
  const convGeral = t?.conversao;
  const cob = d?.cobertura;

  const colunasProduto = [
    { id: "produto", rot: "Produto", texto: true, valor: (p) => p.produto, celula: (p) => p.produto, total: () => "Total" },
    { id: "criadas", rot: "Criadas", valor: (p) => p.criadas, celula: (p) => fmtNum(p.criadas), total: (x) => fmtNum(x.criadas) },
    { id: "pagas", rot: "Pagas", valor: (p) => p.pagas, celula: (p) => fmtNum(p.pagas), total: (x) => fmtNum(x.pagas) },
    {
      id: "conversao",
      rot: "Conversão",
      dica: "pagas ÷ criadas; o traço é a conversão geral",
      valor: (p) => p.conversao,
      celula: (p) => <BarraConv valor={p.conversao} referencia={convGeral} />,
      total: (x) => fmtPct(x.conversao),
    },
    {
      id: "antes",
      rot: "Conv. anterior",
      valor: (p) => p.anterior?.conversao ?? null,
      celula: (p) => fmtPct(p.anterior?.conversao),
      total: (x) => fmtPct(x.anterior?.conversao),
    },
    {
      id: "delta",
      rot: "Variação",
      dica: "conversão de agora menos a do período anterior",
      valor: (p) => (ok(p.conversao) && ok(p.anterior?.conversao) ? p.conversao - p.anterior.conversao : null),
      celula: (p) => {
        const v = ok(p.conversao) && ok(p.anterior?.conversao) ? p.conversao - p.anterior.conversao : null;
        return <span style={{ color: corSinal(v, 0.002) }}>{fmtPP(v)}</span>;
      },
      total: () => <span style={{ color: corSinal(d?.variacaoConversao, 0.002) }}>{fmtPP(d?.variacaoConversao)}</span>,
    },
    {
      id: "efeito",
      rot: "Peso na conversão geral",
      dica: "quanto este produto mexeu na conversão geral, em pontos percentuais",
      valor: (p) => p.efeito,
      celula: (p) => (
        <span style={{ color: corSinal(p.efeito, 0.0005), fontWeight: 600 }}>{fmtPP(p.efeito)}</span>
      ),
      total: () => fmtPP(d?.variacaoConversao),
    },
    { id: "receita", rot: "Receita", valor: (p) => p.receita, celula: (p) => fmtMoney(p.receita), total: (x) => fmtMoney(x.receita) },
    { id: "ticket", rot: "Ticket", valor: (p) => p.ticket, celula: (p) => fmtMoney(p.ticket), total: (x) => fmtMoney(x.ticket) },
    { id: "fatia", rot: "% das criadas", valor: (p) => p.fatia, celula: (p) => fmtPct(p.fatia) },
  ];

  const colunasOrigem = [
    {
      id: "origem",
      rot: "Campanha / origem",
      texto: true,
      valor: (o) => o.origem,
      celula: (o) => o.origem,
      estilo: (o) => (o.campanha ? undefined : { fontStyle: "italic" }),
      total: () => "Total",
    },
    { id: "criadas", rot: "Criadas", valor: (o) => o.criadas, celula: (o) => fmtNum(o.criadas), total: (x) => fmtNum(x.criadas) },
    { id: "pagas", rot: "Pagas", valor: (o) => o.pagas, celula: (o) => fmtNum(o.pagas), total: (x) => fmtNum(x.pagas) },
    {
      id: "conversao",
      rot: "Conversão",
      dica: "pagas ÷ criadas; o traço é a conversão geral",
      valor: (o) => o.conversao,
      celula: (o) => <BarraConv valor={o.conversao} referencia={convGeral} />,
      total: (x) => fmtPct(x.conversao),
    },
    {
      id: "esperada",
      rot: "Esperada pelo mix",
      dica: "conversão que esta origem teria se cada produto convertesse aqui na média dele",
      valor: (o) => (o.criadas > 0 ? o.esperadas / o.criadas : null),
      celula: (o) => fmtPct(o.criadas > 0 ? o.esperadas / o.criadas : null),
    },
    {
      id: "impacto",
      rot: "Vendas a mais / a menos",
      dica: "pagas menos as esperadas pelo mix de produtos",
      valor: (o) => o.impacto,
      celula: (o) => (
        <span style={{ color: corSinal(o.impacto, 0.5), fontWeight: 600 }}>{fmtVendas(o.impacto)}</span>
      ),
    },
    { id: "receita", rot: "Receita", valor: (o) => o.receita, celula: (o) => fmtMoney(o.receita), total: (x) => fmtMoney(x.receita) },
    { id: "ticket", rot: "Ticket", valor: (o) => o.ticket, celula: (o) => fmtMoney(o.ticket), total: (x) => fmtMoney(x.ticket) },
    { id: "fatia", rot: "% das criadas", valor: (o) => o.fatia, celula: (o) => fmtPct(o.fatia) },
  ];

  return (
    <>
      <div className="table-card">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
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

        {carregando && !d && (
          <div className="loading">
            Carregando… (cruzar as cobranças com os cliques do Google Ads leva alguns segundos)
          </div>
        )}
        {err && <div className="banner">Produtos indisponíveis: {err}</div>}

        {d && (
          <>
            <div className="cards" style={{ marginBottom: 12 }}>
              <Card label="Cobranças criadas" value={fmtNum(t.criadas)} sub={`${fmtNum(t.anterior?.criadas)} no período anterior`} />
              <Card label="Pagas" value={fmtNum(t.pagas)} sub={`${fmtNum(t.anterior?.pagas)} no período anterior`} />
              <Card
                label="Conversão"
                value={fmtPct(t.conversao)}
                sub={
                  <>
                    <span style={{ color: corSinal(d.variacaoConversao, 0.002) }}>
                      {fmtPP(d.variacaoConversao)}
                    </span>{" "}
                    contra {fmtPct(t.anterior?.conversao)}
                  </>
                }
              />
              <Card label="Receita" value={fmtMoney(t.receita)} sub={`ticket ${fmtMoney(t.ticket)}`} />
            </div>

            <div className="legend" style={{ display: "block", lineHeight: 1.5 }}>
              <strong style={{ color: "var(--text)" }}>
                {fmtDia(d.periodo.de)} a {fmtDia(d.periodo.ate)}, comparado com{" "}
                {fmtDia(d.periodoAnterior.de)} a {fmtDia(d.periodoAnterior.ate)}.
              </strong>{" "}
              Tudo vem do <strong>banco</strong>, pela data em que a cobrança foi{" "}
              <strong>criada</strong>: conversão é cobrança paga dividida por cobrança criada.
              {d.cruzouComCampanha && cob && (
                <>
                  {" "}
                  A campanha de cada cobrança vem do click id gravado na transação, cruzado com
                  o relatório de cliques do Google Ads: {fmtPct(cob.fracaoComGclid)} das cobranças
                  têm click id e, dessas, {fmtPct(cob.fracaoLocalizada)} foram localizadas numa
                  campanha.
                </>
              )}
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
                {d.avisos.map((a, i) => (
                  <div key={i}>{a}</div>
                ))}
              </div>
            )}

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
              {[
                ["produtos", "Por produto"],
                ["origens", "Por campanha"],
                ["ofensores", "Quem puxa para baixo"],
              ].map(([k, rot]) => (
                <Botao key={k} ativo={aba === k} onClick={() => setAba(k)}>
                  {rot}
                </Botao>
              ))}
            </div>

            {aba === "produtos" && (
              <>
                <div className="legend" style={{ display: "block", marginBottom: 8, lineHeight: 1.5 }}>
                  <strong>Peso na conversão geral</strong> é quanto cada produto mexeu na
                  conversão total contra o período anterior, em pontos percentuais: junta ter
                  convertido melhor ou pior com ter pesado mais ou menos no total. A soma da
                  coluna dá a variação geral. Clique num produto para ver de quais campanhas
                  vêm as cobranças dele.
                </div>
                <Tabela
                  chave="produto"
                  colunas={colunasProduto}
                  linhas={d.produtos}
                  ordemInicial={{ id: "receita", desc: true }}
                  rodape={t}
                  detalhe={(p) => (
                    <>
                      <div style={{ color: "var(--muted)", fontSize: 12, marginBottom: 8, whiteSpace: "normal" }}>
                        Da variação de {fmtPP(p.efeito)} deste produto, {fmtPP(p.efeitoTaxa)} vêm de
                        ele ter convertido {p.efeitoTaxa < 0 ? "pior" : "melhor"} e{" "}
                        {fmtPP(p.efeitoMix)} de ter pesado {p.efeitoMix < 0 ? "de um jeito que puxa para baixo" : "de um jeito que ajuda"} no
                        total.
                      </div>
                      <Sub
                        titulo={`De onde vêm as cobranças de "${p.produto}" (conversão do produto: ${fmtPct(p.conversao)})`}
                        cabecalho={["Campanha / origem", "Criadas", "Pagas", "Conversão", "Vendas a mais / a menos", "Receita"]}
                        linhas={p.origens.map((o) => [
                          o.origem,
                          fmtNum(o.criadas),
                          fmtNum(o.pagas),
                          <BarraConv key="c" valor={o.conversao} referencia={p.conversao} />,
                          <span key="i" style={{ color: corSinal(o.impacto, 0.5) }}>{fmtVendas(o.impacto)}</span>,
                          fmtMoney(o.receita),
                        ])}
                      />
                    </>
                  )}
                />
              </>
            )}

            {aba === "origens" && (
              <>
                <div className="legend" style={{ display: "block", marginBottom: 8, lineHeight: 1.5 }}>
                  Conversão real de cada campanha, medida no banco. <strong>Esperada pelo mix</strong>{" "}
                  é a conversão que ela teria se cada produto convertesse ali na média dele: tira
                  da conta o fato de a campanha vender um produto que já converte pouco.{" "}
                  <strong>Vendas a mais / a menos</strong> é a diferença em número de vendas.
                  Clique numa campanha para ver os produtos.
                </div>
                <Tabela
                  chave="origem"
                  colunas={colunasOrigem}
                  linhas={d.origens}
                  ordemInicial={{ id: "criadas", desc: true }}
                  rodape={t}
                  detalhe={(o) => (
                    <Sub
                      titulo={`Produtos das cobranças de "${o.origem}"`}
                      cabecalho={["Produto", "Criadas", "Pagas", "Conversão aqui", "Conversão do produto", "Receita"]}
                      linhas={o.produtos.map((p) => {
                        const ref = d.produtos.find((x) => x.produto === p.produto)?.conversao;
                        return [
                          p.produto,
                          fmtNum(p.criadas),
                          fmtNum(p.pagas),
                          <BarraConv key="c" valor={p.conversao} referencia={ref} />,
                          fmtPct(ref),
                          fmtMoney(p.receita),
                        ];
                      })}
                    />
                  )}
                />
              </>
            )}

            {aba === "ofensores" && (
              <>
                <div className="legend" style={{ display: "block", marginBottom: 8, lineHeight: 1.5 }}>
                  Combinações de produto e campanha que mais tiram vendas por converter abaixo da
                  média do próprio produto. Só entram combinações com pelo menos 20 cobranças
                  criadas, para a taxa não ser acaso.
                </div>
                {d.ofensores.length === 0 ? (
                  <div className="legend">
                    Nenhuma combinação com amostra suficiente está abaixo da média do produto.
                  </div>
                ) : (
                  <div className="table-scroll">
                    <table className="day-table">
                      <thead>
                        <tr>
                          <th>Produto</th>
                          <th>Campanha / origem</th>
                          <th>Criadas</th>
                          <th>Pagas</th>
                          <th>Conversão</th>
                          <th>Conversão do produto</th>
                          <th>Vendas a menos</th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.ofensores.map((o) => (
                          <tr key={`${o.produto}|${o.origem}`}>
                            <td style={{ color: "var(--text)" }}>{o.produto}</td>
                            <td style={{ textAlign: "left" }}>{o.origem}</td>
                            <td>{fmtNum(o.criadas)}</td>
                            <td>{fmtNum(o.pagas)}</td>
                            <td>
                              <BarraConv valor={o.conversao} referencia={o.conversaoDoProduto} />
                            </td>
                            <td>{fmtPct(o.conversaoDoProduto)}</td>
                            <td className="neg" style={{ fontWeight: 600 }}>
                              {fmtVendas(o.impacto)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}

            <div style={{ color: "var(--muted)", fontSize: 11.5, marginTop: 10 }}>
              atualizado às{" "}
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
          </>
        )}
      </div>
    </>
  );
}

export function ProdutosSection() {
  return (
    <Isola>
      <Conteudo />
    </Isola>
  );
}
