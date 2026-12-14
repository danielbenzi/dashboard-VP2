// app/api/dashboard/produtos/route.js
//
// Rota independente: /api/dashboard/produtos
// Não encosta em nenhum outro route.js.
//
// Venda e CONVERSÃO por produto, com o produto do Postgres, e de qual campanha
// cada cobrança veio. Três perguntas:
//
//   1. Quanto cada produto cria de cobrança, quanto paga, e a que taxa?
//      -> tabela base de transações, por data de CRIAÇÃO (é a base em que a
//         conversão fecha: criada no período, paga ou não).
//   2. A conversão mudou contra o período anterior? Por culpa de quem?
//      -> cada produto ganha a sua contribuição em pontos percentuais,
//         separada em "converteu pior" (taxa) e "pesou mais no total" (mix).
//   3. Qual campanha traz cobrança de qual produto, e quem converte abaixo?
//      -> a transação guarda o gclid; o relatório de cliques do Google Ads
//         (Windsor) diz de qual campanha é cada gclid. O cruzamento é feito
//         aqui, em memória. Nenhum identificador de clique sai no payload.
//
// Env (todas já existentes ou opcionais):
//   DATABASE_URL, WINDSOR_API_KEY
//   DB_TX_TABLE          = public.transactions
//   DB_AMOUNT_DIVISOR    = 100   (a tabela base guarda centavos)
//   DB_STATUS_PAGOS      = paid,approved
//   DB_STATUS_IGNORA     = refunded,chargeback
//   DB_PRODUTO_COL       = nome da coluna de produto, se não for detectada
//   PRODUTOS_MAX_DIAS_CLIQUE = 14  (acima disso não cruza com campanha)

import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TZ = "America/Sao_Paulo";
const listaEnv = (n, p) =>
  (process.env[n] || p).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const STATUS_PAGOS = listaEnv("DB_STATUS_PAGOS", "paid,approved");
const STATUS_IGNORA = listaEnv("DB_STATUS_IGNORA", "refunded,chargeback");
const DIVISOR = Number(process.env.DB_AMOUNT_DIVISOR || 100) || 1;
const MAX_DIAS_CLIQUE = Number(process.env.PRODUTOS_MAX_DIAS_CLIQUE || 14) || 14;
// O clique vem antes da compra. Dois dias para trás pegam quem clicou e só
// fechou depois; mais que isso custa um relatório inteiro por dia a mais.
const DIAS_ANTES_DO_CLIQUE = 2;

const r2 = (v) => Number(Number(v).toFixed(2));
const addDias = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const diasEntre = (de, ate) =>
  Math.round((new Date(`${ate}T12:00:00Z`) - new Date(`${de}T12:00:00Z`)) / 86400000) + 1;

// ---------------------------------------------------------------- Postgres

async function detectaColunas(client, tabela) {
  const [schema, nome] = tabela.includes(".") ? tabela.split(".") : ["public", tabela];
  const { rows } = await client.query(
    `SELECT column_name, data_type FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = $2`,
    [schema.replace(/"/g, ""), nome.replace(/"/g, "")]
  );
  if (!rows.length) throw new Error(`tabela ${tabela} não encontrada`);
  const acha = (c) =>
    c
      .filter(Boolean)
      .map((x) => rows.find((r) => r.column_name.toLowerCase() === String(x).toLowerCase()))
      .find(Boolean);

  const data = acha(["createdAtBr", "createdAt", "created_at", "criadoEm"]);
  const status = acha(["status", "paymentStatus", "situacao"]);
  if (!data) throw new Error(`nenhuma coluna de criação em ${tabela}`);
  if (!status) throw new Error(`nenhuma coluna de status em ${tabela}`);
  const valor = acha(["amount", "value", "valor", "total"]);
  const produto = acha([
    process.env.DB_PRODUTO_COL,
    "productName",
    "product_name",
    "produto",
    "product",
    "plano",
  ]);
  const nomeDe = (c) => (c ? c.column_name : null);
  return {
    data: data.column_name,
    dataTipo: data.data_type,
    status: status.column_name,
    valor: nomeDe(valor),
    produto: nomeDe(produto),
    gclid: nomeDe(acha(["gclid"])),
    gbraid: nomeDe(acha(["gbraid"])),
    wbraid: nomeDe(acha(["wbraid"])),
    id: nomeDe(acha(["id"])),
    // jsonb de metadados: o click id pode estar lá dentro
    metadata: (() => {
      const m = acha(["metadata"]);
      return m && /json/i.test(m.data_type) ? m.column_name : null;
    })(),
  };
}

// A view de pagas tem gclid mesmo quando a tabela base não tem. Serve de
// último recurso — mas só cobre cobrança PAGA.
async function detectaView(client, view) {
  const [schema, nome] = view.includes(".") ? view.split(".") : ["public", view];
  const { rows } = await client.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = $2`,
    [schema.replace(/"/g, ""), nome.replace(/"/g, "")]
  );
  const tem = (c) => rows.some((r) => r.column_name === c);
  if (!tem("id") || !tem("gclid")) return null;
  return { view, gclid: "gclid", gbraid: tem("gbraid") ? "gbraid" : null, wbraid: tem("wbraid") ? "wbraid" : null };
}

// Dia LOCAL de Brasília respeitando o tipo da coluna (igual à rota de horas).
// `p` é o prefixo da tabela ("t." quando há join).
export function exprLocal(col, tipo, p = "") {
  const q = `${p}"${col}"`;
  if (/Br$/.test(col)) return q;
  if (/with time zone/i.test(tipo)) return `(${q} AT TIME ZONE '${TZ}')`;
  return `((${q} AT TIME ZONE 'UTC') AT TIME ZONE '${TZ}')`;
}

const exprProduto = (cols, p = "") =>
  cols.produto
    ? `COALESCE(NULLIF(btrim(${p}"${cols.produto}"::text), ''), 'sem produto')`
    : `'sem produto'::text`;
const exprStatus = (cols, p = "") => `lower(btrim(${p}"${cols.status}"::text))`;
const exprValor = (cols, divisor, p = "") =>
  cols.valor ? `(COALESCE(${p}"${cols.valor}", 0)::numeric / ${divisor})` : `0::numeric`;

// Onde procurar um identificador de clique, em ordem: coluna da tabela base,
// chave dentro do jsonb de metadados, coluna da view de pagas.
export function exprClique(chave, cols, view) {
  const fontes = [];
  if (cols[chave]) fontes.push(`NULLIF(btrim(t."${cols[chave]}"::text), '')`);
  if (cols.metadata) fontes.push(`NULLIF(btrim(t."${cols.metadata}"::jsonb ->> '${chave}'), '')`);
  if (view?.[chave]) fontes.push(`NULLIF(btrim(v."${view[chave]}"::text), '')`);
  return fontes.length ? `COALESCE(${fontes.join(", ")})` : `NULL::text`;
}

// Uma linha por cobrança criada no período, já sem os status ignorados.
// $1 de, $2 ate, $3 status ignorados, $4 status pagos
export function buildLinhasSql(tabela, cols, view = null, divisor = DIVISOR) {
  const ts = exprLocal(cols.data, cols.dataTipo, "t.");
  const st = exprStatus(cols, "t.");
  const usaView = Boolean(view && cols.id);
  const v = usaView ? view : null;
  return `
    SELECT ${exprProduto(cols, "t.")}              AS produto,
           (${st} = ANY($4::text[]))               AS paga,
           ${exprValor(cols, divisor, "t.")}       AS valor,
           ${exprClique("gclid", cols, v)}         AS gclid,
           (${exprClique("gbraid", cols, v)} IS NOT NULL
             OR ${exprClique("wbraid", cols, v)} IS NOT NULL) AS outro_clique
      FROM ${tabela} t
      ${usaView ? `LEFT JOIN ${view.view} v ON v."id" = t."${cols.id}"` : ""}
     WHERE ${ts} >= $1::timestamp
       AND ${ts} <  ($2::timestamp + interval '1 day')
       AND NOT (${st} = ANY($3::text[]))`;
}

// O período anterior só precisa do total por produto.
export function buildAnteriorSql(tabela, cols, divisor = DIVISOR) {
  const ts = exprLocal(cols.data, cols.dataTipo);
  const st = exprStatus(cols);
  return `
    SELECT ${exprProduto(cols)}                                  AS produto,
           count(*)                                              AS criadas,
           count(*) FILTER (WHERE ${st} = ANY($4::text[]))       AS pagas,
           COALESCE(sum(${exprValor(cols, divisor)})
                    FILTER (WHERE ${st} = ANY($4::text[])), 0)   AS receita
      FROM ${tabela}
     WHERE ${ts} >= $1::timestamp
       AND ${ts} <  ($2::timestamp + interval '1 day')
       AND NOT (${st} = ANY($3::text[]))
     GROUP BY 1`;
}

// ---------------------------------------------------------------- Windsor

// Relatório de cliques de UM dia: gclid -> campanha. Um dia tem dezenas de
// milhares de linhas, por isso é um pedido por dia.
async function cliquesDoDia(dia, sinal) {
  const key = process.env.WINDSOR_API_KEY;
  const res = await fetch(
    `https://connectors.windsor.ai/google_ads?api_key=${encodeURIComponent(key)}` +
      `&date_from=${dia}&date_to=${dia}&fields=click_view_gclid,campaign,date&_renderer=json`,
    { signal: sinal, cache: "no-store" }
  );
  if (!res.ok) throw new Error(`Windsor ${res.status}`);
  const json = JSON.parse(await res.text());
  return Array.isArray(json) ? json : json?.data || [];
}

// Busca vários dias com no máximo `paralelo` pedidos ao mesmo tempo. Um dia
// que falha não derruba os outros: fica registrado em `falhas`.
export async function mapaDeCliques(dias, sinal, paralelo = 4, busca = cliquesDoDia) {
  const mapa = new Map();
  const falhas = [];
  let proximo = 0;
  const operario = async () => {
    while (proximo < dias.length) {
      const dia = dias[proximo++];
      try {
        for (const l of await busca(dia, sinal)) {
          const id = l.click_view_gclid;
          if (id) mapa.set(String(id), String(l.campaign ?? "").trim() || "(sem nome)");
        }
      } catch (e) {
        falhas.push({ dia, erro: e?.name === "AbortError" ? "demorou demais" : String(e?.message || e) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(paralelo, dias.length) }, operario));
  return { mapa, falhas };
}

// ---------------------------------------------------------------- cálculo

export const ORIGEM = {
  SEM_CLIQUE: "Sem clique de anúncio",
  NAO_LOCALIZADO: "Google Ads · clique não localizado",
  OUTRO_ID: "Google Ads · iOS/app (sem campanha)",
  NAO_CRUZADO: "Google Ads · não cruzado",
};

const zero = () => ({ criadas: 0, pagas: 0, receita: 0 });
const soma = (a, l) => {
  a.criadas++;
  if (l.paga) {
    a.pagas++;
    a.receita += Number(l.valor) || 0;
  }
  return a;
};
const fecha = (o) => ({
  criadas: o.criadas,
  pagas: o.pagas,
  receita: r2(o.receita),
  conversao: o.criadas > 0 ? o.pagas / o.criadas : null,
  ticket: o.pagas > 0 ? r2(o.receita / o.pagas) : null,
});

// De onde veio a cobrança. `mapa` nulo = cruzamento desligado (período longo).
export function origemDe(l, mapa) {
  if (l.gclid) {
    if (!mapa) return ORIGEM.NAO_CRUZADO;
    return mapa.get(String(l.gclid)) || ORIGEM.NAO_LOCALIZADO;
  }
  if (l.outro_clique) return ORIGEM.OUTRO_ID;
  return ORIGEM.SEM_CLIQUE;
}

export function montaProdutos(linhas, mapa, anteriorLinhas) {
  const total = zero();
  const porProduto = new Map();
  const porOrigem = new Map();
  const cruz = new Map(); // "produto|origem"
  const pega = (m, k) => m.get(k) || m.set(k, zero()).get(k);

  let comGclid = 0;
  let localizados = 0;
  let naoPagas = 0;
  let naoPagasComGclid = 0;
  for (const l of linhas) {
    const origem = origemDe(l, mapa);
    if (!l.paga) naoPagas++;
    if (l.gclid) {
      comGclid++;
      if (!l.paga) naoPagasComGclid++;
      if (mapa && mapa.has(String(l.gclid))) localizados++;
    }
    soma(total, l);
    soma(pega(porProduto, l.produto), l);
    soma(pega(porOrigem, origem), l);
    soma(pega(cruz, `${l.produto}|${origem}`), l);
  }

  const convGeral = total.criadas > 0 ? total.pagas / total.criadas : null;

  // ---- período anterior, por produto
  const ant = new Map();
  const totalAnt = zero();
  for (const a of anteriorLinhas || []) {
    const o = {
      criadas: Number(a.criadas) || 0,
      pagas: Number(a.pagas) || 0,
      receita: Number(a.receita) || 0,
    };
    ant.set(a.produto, o);
    totalAnt.criadas += o.criadas;
    totalAnt.pagas += o.pagas;
    totalAnt.receita += o.receita;
  }
  const convGeralAnt = totalAnt.criadas > 0 ? totalAnt.pagas / totalAnt.criadas : null;

  // ---- produto × origem
  const origensDoProduto = (produto, convProduto) =>
    [...cruz.entries()]
      .filter(([k]) => k.startsWith(`${produto}|`))
      .map(([k, v]) => {
        const f = fecha(v);
        return {
          origem: k.slice(produto.length + 1),
          ...f,
          // vendas a mais (+) ou a menos (−) do que se esta origem convertesse
          // na média do produto
          impacto: convProduto == null ? null : r2(v.pagas - v.criadas * convProduto),
        };
      })
      .sort((a, b) => b.criadas - a.criadas);

  const produtos = [...porProduto.entries()]
    .map(([produto, v]) => {
      const f = fecha(v);
      const a = ant.get(produto);
      const fa = a ? fecha(a) : null;
      // Quanto este produto mexeu na conversão GERAL, em pontos percentuais.
      //   taxa: converteu melhor ou pior do que antes
      //   mix : pesou mais ou menos no total (um produto que converte abaixo da
      //         média e cresce puxa o geral para baixo sem ter piorado)
      let efeitoTaxa = null;
      let efeitoMix = null;
      if (total.criadas > 0 && totalAnt.criadas > 0 && convGeralAnt != null) {
        const s1 = v.criadas / total.criadas;
        const s0 = (a?.criadas || 0) / totalAnt.criadas;
        const c1 = f.conversao ?? 0;
        // produto novo: sem taxa anterior, todo o efeito é de mix
        const c0 = fa?.conversao ?? c1;
        efeitoTaxa = s1 * (c1 - c0);
        efeitoMix = (s1 - s0) * (c0 - convGeralAnt);
      }
      return {
        produto,
        ...f,
        fatia: total.criadas > 0 ? v.criadas / total.criadas : null,
        anterior: fa,
        efeitoTaxa,
        efeitoMix,
        efeito: efeitoTaxa == null ? null : efeitoTaxa + efeitoMix,
        origens: origensDoProduto(produto, f.conversao),
      };
    })
    .sort((a, b) => b.receita - a.receita || b.criadas - a.criadas);

  // ---- origem (campanha), com o esperado pelo MIX de produtos dela
  const convDoProduto = new Map(produtos.map((p) => [p.produto, p.conversao]));
  const origens = [...porOrigem.entries()]
    .map(([origem, v]) => {
      const f = fecha(v);
      const doProduto = [...cruz.entries()]
        .filter(([k]) => k.endsWith(`|${origem}`))
        .map(([k, x]) => ({ produto: k.slice(0, k.length - origem.length - 1), ...fecha(x) }))
        .sort((a, b) => b.criadas - a.criadas);
      // pagas esperadas se cada produto convertesse aqui na sua própria média:
      // tira o efeito de a campanha vender um produto que converte mal de todo jeito
      const esperadas = doProduto.reduce(
        (a, p) => a + p.criadas * (convDoProduto.get(p.produto) ?? 0),
        0
      );
      return {
        origem,
        campanha: !Object.values(ORIGEM).includes(origem),
        ...f,
        fatia: total.criadas > 0 ? v.criadas / total.criadas : null,
        esperadas: r2(esperadas),
        impacto: r2(v.pagas - esperadas),
        produtos: doProduto,
      };
    })
    .sort((a, b) => b.criadas - a.criadas);

  // ---- quem mais puxa para baixo: produto × campanha com amostra mínima
  const ofensores = produtos
    .flatMap((p) =>
      p.origens
        .filter((o) => o.criadas >= 20 && o.impacto != null && o.impacto < 0)
        .map((o) => ({
          produto: p.produto,
          origem: o.origem,
          criadas: o.criadas,
          pagas: o.pagas,
          conversao: o.conversao,
          conversaoDoProduto: p.conversao,
          impacto: o.impacto,
        }))
    )
    .sort((a, b) => a.impacto - b.impacto)
    .slice(0, 15);

  return {
    total: { ...fecha(total), anterior: totalAnt.criadas > 0 ? fecha(totalAnt) : null },
    variacaoConversao:
      convGeral != null && convGeralAnt != null ? convGeral - convGeralAnt : null,
    produtos,
    origens,
    ofensores,
    cobertura: {
      cobrancas: total.criadas,
      comGclid,
      localizados,
      fracaoComGclid: total.criadas > 0 ? comGclid / total.criadas : null,
      fracaoLocalizada: comGclid > 0 ? localizados / comGclid : null,
      // Se o click id só existe nas pagas, a conversão por campanha não vale:
      // faltam justamente as cobranças que não converteram.
      soPagasTemClique: comGclid > 0 && naoPagas > 0 && naoPagasComGclid === 0,
      naoPagasComGclid,
    },
  };
}

// ---------------------------------------------------------------- handler

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const semCache = { "Cache-Control": "no-store" };
  if (!process.env.DATABASE_URL) {
    return NextResponse.json(
      { erro: "DATABASE_URL não configurada." },
      { status: 400, headers: semCache }
    );
  }

  const hoje = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
  const ate = searchParams.get("to") || hoje;
  const de =
    searchParams.get("from") || addDias(ate, -(Math.max(1, Number(searchParams.get("dias")) || 7) - 1));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || de > ate) {
    return NextResponse.json(
      { erro: "Período inválido: use from e to no formato AAAA-MM-DD." },
      { status: 400, headers: semCache }
    );
  }
  const nDias = diasEntre(de, ate);
  const antes = { de: addDias(de, -nDias), ate: addDias(de, -1) };

  const tabela = process.env.DB_TX_TABLE || "public.transactions";
  const avisos = [];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 42000);

  const { Client } = await import("pg");
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: /sslmode=disable/.test(process.env.DATABASE_URL || "")
      ? false
      : { rejectUnauthorized: false },
  });

  try {
    await client.connect();

    // ?debug=canais — onde a origem da venda (e-mail, WhatsApp…) está gravada.
    // Devolve só NOMES de coluna e de chave dos metadados, e, apenas para
    // chaves com nome de canal (utm, source, origem, canal…), os rótulos mais
    // comuns com contagem. Nenhum dado de cliente: chaves com nome de e-mail,
    // telefone, documento ou id nunca têm valor lido.
    if (searchParams.get("debug") === "canais") {
      const [sc, nm] = tabela.includes(".") ? tabela.split(".") : ["public", tabela];
      const colunas = (
        await client.query(
          `SELECT column_name, data_type FROM information_schema.columns
            WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position`,
          [sc.replace(/"/g, ""), nm.replace(/"/g, "")]
        )
      ).rows;
      const meta = colunas.find((c) => c.column_name === "metadata" && /json/i.test(c.data_type));
      const criacao = colunas.find((c) => /^createdAt$|^created_at$/i.test(c.column_name));
      const CANAL = /utm|source|origem|origin|canal|channel|medium|ref|campanha|campaign|via|from/i;
      const PESSOAL = /mail|phone|fone|whats|cpf|cnpj|doc|name|nome|id$|_id|token|key|ip|address|endereco/i;
      let chaves = null;
      const rotulos = {};
      if (meta && criacao) {
        const janela = `t."${criacao.column_name}" >= now() - interval '30 days'`;
        const obj = `CASE WHEN jsonb_typeof(t."metadata"::jsonb) = 'object' THEN t."metadata"::jsonb ELSE '{}'::jsonb END`;
        chaves = (
          await client.query(
            `SELECT k AS chave, count(*)::int AS linhas
               FROM ${tabela} t, LATERAL jsonb_object_keys(${obj}) k
              WHERE ${janela} GROUP BY 1 ORDER BY 2 DESC LIMIT 100`
          )
        ).rows;
        for (const { chave } of chaves) {
          if (!CANAL.test(chave) || PESSOAL.test(chave)) continue;
          rotulos[chave] = (
            await client.query(
              `SELECT left(t."metadata"::jsonb ->> $1, 40) AS valor, count(*)::int AS linhas
                 FROM ${tabela} t
                WHERE ${janela} AND jsonb_typeof(t."metadata"::jsonb) = 'object'
                  AND t."metadata"::jsonb ? $1
                GROUP BY 1 ORDER BY 2 DESC LIMIT 15`,
              [chave]
            )
          ).rows;
        }
      }
      // colunas de texto com nome de canal: só os rótulos mais comuns
      for (const c of colunas) {
        if (!CANAL.test(c.column_name) || PESSOAL.test(c.column_name) || !/char|text/i.test(c.data_type)) continue;
        if (!criacao) break;
        rotulos[`coluna:${c.column_name}`] = (
          await client.query(
            `SELECT left("${c.column_name}"::text, 40) AS valor, count(*)::int AS linhas
               FROM ${tabela}
              WHERE "${criacao.column_name}" >= now() - interval '30 days'
              GROUP BY 1 ORDER BY 2 DESC LIMIT 15`
          )
        ).rows;
      }
      return NextResponse.json(
        { tabela, colunas: colunas.map((c) => c.column_name), chavesMetadados: chaves, rotulos },
        { headers: semCache }
      );
    }

    const cols = await detectaColunas(client, tabela);
    if (!cols.produto) {
      avisos.push(
        `A tabela ${tabela} não tem uma coluna de produto reconhecida — tudo cai em "sem produto". ` +
          `Informe o nome da coluna em DB_PRODUTO_COL.`
      );
    }

    const view = await detectaView(
      client,
      process.env.DB_PAID_VIEW || "public.vw_transactions_paid"
    ).catch(() => null);
    const temClique = Boolean(cols.gclid || cols.metadata || (view && cols.id));

    // Cruzar com campanha custa um relatório de cliques por dia.
    const cruza =
      temClique && Boolean(process.env.WINDSOR_API_KEY) && nDias <= MAX_DIAS_CLIQUE;
    if (!temClique) {
      avisos.push(
        `Não achei o click id (gclid) nem na tabela ${tabela}, nem nos metadados, nem na view ` +
          `de pagas — não dá para ligar a cobrança à campanha.`
      );
    } else if (nDias > MAX_DIAS_CLIQUE) {
      avisos.push(
        `Período de ${nDias} dias: o cruzamento com campanha só é feito até ${MAX_DIAS_CLIQUE} dias ` +
          `(é um relatório de cliques por dia). A conversão por produto continua completa.`
      );
    }
    const diasClique = [];
    if (cruza) {
      for (let d = addDias(de, -DIAS_ANTES_DO_CLIQUE); d <= ate; d = addDias(d, 1)) diasClique.push(d);
    }

    const params = (p) => [p.de, p.ate, STATUS_IGNORA, STATUS_PAGOS];
    const [linhas, anterior, cliques] = await Promise.all([
      client.query(buildLinhasSql(tabela, cols, view), params({ de, ate })),
      client.query(buildAnteriorSql(tabela, cols), params(antes)),
      cruza ? mapaDeCliques(diasClique, ctrl.signal) : Promise.resolve(null),
    ]);

    if (cliques?.falhas?.length) {
      avisos.push(
        `O relatório de cliques não veio para ${cliques.falhas.length} dia(s) ` +
          `(${cliques.falhas.map((f) => f.dia.slice(8, 10) + "/" + f.dia.slice(5, 7)).join(", ")}): ` +
          `as cobranças desses cliques aparecem como "clique não localizado".`
      );
    }

    const bloco = montaProdutos(linhas.rows, cliques ? cliques.mapa : null, anterior.rows);
    if (bloco.cobertura.soPagasTemClique) {
      avisos.push(
        "O click id só existe nas cobranças PAGAS (as não pagas não guardam). Por isso a " +
          "conversão por campanha não vale: aqui a campanha mostra de onde vieram as VENDAS de " +
          "cada produto, não a taxa de conversão dela."
      );
    }

    // ?resumo=1 devolve só o topo de cada lista, sem os detalhamentos: serve
    // para conferir a rota sem baixar a matriz inteira.
    if (searchParams.get("resumo") === "1") {
      bloco.produtos = bloco.produtos.slice(0, 8).map(({ origens, ...p }) => p);
      bloco.origens = bloco.origens.slice(0, 10).map(({ produtos, ...o }) => o);
      bloco.ofensores = bloco.ofensores.slice(0, 6);
    }

    return NextResponse.json(
      {
        periodo: { de, ate, dias: nDias },
        periodoAnterior: antes,
        cruzouComCampanha: cruza,
        ...bloco,
        colunas: {
          tabela,
          data: cols.data,
          produto: cols.produto,
          // de onde saiu o click id, sem expor mais do que isso
          clique: [
            cols.gclid && "coluna",
            cols.metadata && "metadados",
            view && cols.id && "view de pagas",
          ].filter(Boolean),
        },
        avisos,
        geradoEm: new Date().toISOString(),
      },
      { headers: semCache }
    );
  } catch (e) {
    return NextResponse.json(
      { erro: String(e?.message || e) },
      { status: 500, headers: semCache }
    );
  } finally {
    clearTimeout(timer);
    await client.end().catch(() => {});
  }
}
