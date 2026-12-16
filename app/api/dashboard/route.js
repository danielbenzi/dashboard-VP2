import { comCache } from "../../lib/cacheRota";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

const WINDSOR_BASE = "https://connectors.windsor.ai/google_ads";
const ABACATE_V2 = "https://api.abacatepay.com/v2";
const ABACATE_V1 = "https://api.abacatepay.com/v1";
const STRIPE_BASE = "https://api.stripe.com/v1";
const PUSHIN_BASE = process.env.PUSHIN_BASE || "https://api.pushinpay.com.br/api";

// O Windsor guarda a resposta de CADA URL de conector por 6 HORAS. Sem pedir
// refresh, um plano com atualização horária não adianta nada: a chamada volta
// do cache com dado velho. `refresh_interval` define de quanto em quanto tempo
// ele rebusca da origem e `refresh_since` a janela recente reprocessada.
// Ex.: ...&refresh_since=3d&refresh_interval=1h
const WINDSOR_REFRESH_INTERVAL = process.env.WINDSOR_REFRESH_INTERVAL || "1h";
const WINDSOR_REFRESH_SINCE = process.env.WINDSOR_REFRESH_SINCE || "3d";
const WINDSOR_REFRESH =
  `&refresh_since=${encodeURIComponent(WINDSOR_REFRESH_SINCE)}` +
  `&refresh_interval=${encodeURIComponent(WINDSOR_REFRESH_INTERVAL)}`;

// Timeout por chamada externa. O Abacate às vezes passa de 8s para responder;
// como o orçamento global já protege a rota do 504, dá para ser mais paciente
// aqui do que seria seguro sem ele.
const FETCH_TIMEOUT_MS = 12000;
// Orçamento GLOBAL da rota. Precisa ficar confortavelmente abaixo de maxDuration,
// senão o Vercel mata a função no meio e o gateway devolve 504.
const BUDGET_MS = Number(process.env.DASHBOARD_BUDGET_MS || 50000);
// Tentativas por chamada ao Abacate (a API falha de forma intermitente)
const MAX_ATTEMPTS = 3;
// Teto de páginas por listagem (caminho de fallback).
const MAX_PAGES = 120;
// Registros por página no fallback paginado. A API aceita até 100, mas página
// grande demora mais — com 100 até a PRIMEIRA página estourava o timeout.
const ABACATE_PAGE_LIMIT = String(
  Math.min(100, Math.max(1, Number(process.env.ABACATE_PAGE_LIMIT) || 50))
);
// startDate filtra por data de CRIAÇÃO, mas o dashboard conta pela data de
// PAGAMENTO: um checkout criado dia 30 e pago dia 2 precisa entrar.
const ABACATE_LOOKBACK_DAYS = Number(process.env.ABACATE_LOOKBACK_DAYS || 7);
// Endpoints de receita do Abacate (fallback), na ordem de prioridade.
const ABACATE_PATHS = (
  process.env.ABACATE_ENDPOINTS ||
  "/checkouts/list,/transparents/list,/payment-links/list,/subscriptions/list"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
// ---------- PushinPay ----------
// A doc pública da PushinPay só descreve POST /pix/cashIn, GET /transaction/{id}
// e GET /cashOut — não há endpoint de listagem documentado. O painel tem a tela
// de transações, então o endpoint existe; como o caminho não é público, ele fica
// em variável de ambiente. Se a sua conta usar outro caminho/nomes de parâmetro,
// muda aqui pelo ambiente, sem tocar no código.
const PUSHIN_LIST_PATH = process.env.PUSHIN_LIST_PATH || "/transactions";
// nomes dos parâmetros de data aceitos pelo endpoint de listagem
const PUSHIN_PARAM_FROM = process.env.PUSHIN_PARAM_FROM || "start_date";
const PUSHIN_PARAM_TO = process.env.PUSHIN_PARAM_TO || "end_date";
// 100 (o teto da maioria dessas APIs) em vez de 50: sem o filtro de status a
// listagem traz também os PIX não pagos, então página pequena estoura o teto de
// páginas antes de terminar o mês.
const PUSHIN_PAGE_LIMIT = String(
  Math.min(100, Math.max(1, Number(process.env.PUSHIN_PAGE_LIMIT) || 100))
);
// Teto de páginas SÓ da PushinPay (o MAX_PAGES geral é do fallback do Abacate).
// Quem para de verdade é o ORÇAMENTO da fonte; isto é rede de segurança. Como a
// API ignora `per_page` e devolve ~15 por página, um mês passa fácil de 300
// páginas — com a busca em paralelo, 600 cabe no tempo.
const PUSHIN_MAX_PAGES = Math.max(1, Number(process.env.PUSHIN_MAX_PAGES) || 600);
// Orçamento PRÓPRIO da PushinPay. A listagem pode ter centenas de páginas; sem
// um teto por fonte ela come o tempo das outras e leva a rota ao 504.
const PUSHIN_BUDGET_MS = Math.max(
  3000,
  Number(process.env.PUSHIN_BUDGET_MS) || 20000
);
// Páginas buscadas ao mesmo tempo quando o paginador informa `last_page`.
// Medido em produção: a API ignora `per_page` e devolve ~15 registros por
// página (o padrão do Laravel), então um mês vira centenas de páginas. Em
// série isso não cabe em tempo nenhum; em paralelo cabe.
// 4, não 8: com 8 a API respondeu HTTP 429 (limite de taxa) em produção. A
// varredura ainda reduz sozinha se levar 429 mesmo assim.
const PUSHIN_CONCORRENCIA = Math.min(
  16,
  Math.max(1, Number(process.env.PUSHIN_CONCURRENCY) || 4)
);
// A PushinPay é uma API Laravel: status vem minúsculo ('paid'), valores em centavos.
const PUSHIN_PAID = (process.env.PUSHIN_PAID_STATUS || "paid").toLowerCase();

// ---------- Recompra por e-mail (Postgres) ----------
// Mesma rota, ramo separado (?repeat=1): a consulta é pesada e o frontend a
// chama em paralelo, então ela não pode entrar no payload principal e atrasar
// a tela nem disputar o orçamento das APIs de pagamento.
const REPEAT_VIEW = process.env.REPEAT_VIEW || "public.vw_transactions_paid";
const REPEAT_JANELAS = (process.env.REPEAT_WINDOWS || "7,14,21,28,30,60,90")
  .split(",")
  .map((n) => parseInt(String(n).trim(), 10))
  .filter((n) => Number.isInteger(n) && n > 0 && n <= 3650)
  .sort((a, b) => a - b);
// Quanto histórico entra como ÂNCORA. Não segue o seletor de período do topo:
// com "mês atual" a janela de 90 dias ficaria sem nenhuma âncora elegível (ver
// censura abaixo) e a tabela viria vazia.
const REPEAT_LOOKBACK_DIAS = Math.max(
  1,
  Number(process.env.REPEAT_LOOKBACK_DAYS) || 365
);
// Intervalo MÍNIMO entre duas compras para a segunda contar como recompra.
// O fluxo pós-pagamento do VP (upsell, order bump, reload, retry) gera uma
// transação NOVA com o mesmo e-mail minutos depois da primeira — isso é a mesma
// venda, não alguém voltando. Padrão 0 = conta tudo, para o número não mudar
// sem você mandar. Suba para 60 (1h) ou 1440 (24h) depois de olhar a
// distribuição de "quando acontece a próxima compra".
const REPEAT_MIN_GAP_MIN = Math.max(
  0,
  Number(process.env.REPEAT_MIN_GAP_MINUTES) || 0
);
const REPEAT_CACHE_TTL_MS = 10 * 60 * 1000;

// ---------- Receita a partir do Postgres ----------
// O dashboard reconstruía o histórico raspando as APIs de gateway a cada
// carregamento: ~460 chamadas HTTP para montar 8 dias. Isso deu timeout,
// depois 429, e não existe valor de concorrência que caiba nos dois limites.
// O dado já está no banco — é a mesma fonte que a régua de reconsulta e a
// conversão offline do Google Ads usam. Uma query no lugar de 460 chamadas.
//
// 'api' (padrão) mantém o comportamento antigo. 'db' lê do Postgres e NÃO
// chama gateway nenhum — o que também mata o 401 do AbacatePay.
const REVENUE_SOURCE = (process.env.REVENUE_SOURCE || "api").toLowerCase();
const DB_PAID_VIEW = process.env.DB_PAID_VIEW || REPEAT_VIEW;
// Valor em centavos no banco? Não adivinho: o ?debug=fontes mostra a razão
// entre banco e API e diz se isto precisa virar 100.
const DB_AMOUNT_DIVISOR = Number(process.env.DB_AMOUNT_DIVISOR) || 1;
// Funil criadas x pagas: a view de pagas não serve (só tem as pagas). Vem da
// tabela base, a mesma que os fluxos de e-mail já leem direto.
const DB_TX_TABLE = process.env.DB_TX_TABLE || "public.transactions";
const DB_PAID_STATUSES = (process.env.DB_PAID_STATUSES || "paid,approved")
  .split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
// Estornadas não são "cobrança não convertida" — elas converteram e voltaram.
// Ficam fora dos dois lados do funil, igual à regra usada no Abacate.
const DB_IGNORED_STATUSES = (process.env.DB_IGNORED_STATUSES || "refunded,chargeback")
  .split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
// As colunas de data do banco guardam UTC cru (padrão do Prisma), menos as que
// terminam em "Br". Sem converter, venda da madrugada cai no dia errado.
const DB_TZ_CONVERTE = (process.env.DB_TX_TZ || "utc").toLowerCase() !== "none";
const repeatCache = new Map(); // lookback -> { at, payload }

// ---------- Impostos ----------
// Regime muda no meio da série: Simples Nacional até ago/26, Lucro Presumido
// de set/26 em diante. O corte é por DATA, então a mesma tabela dia a dia
// mistura os dois — cada dia usa o regime que valia nele.
const IMPOSTO_ATIVO = (process.env.IMPOSTO_ATIVO || "1") !== "0";
const IMPOSTO_CORTE_PRESUMIDO = process.env.IMPOSTO_CORTE_PRESUMIDO || "2026-09-01";

// Lucro Presumido — serviços (presunção 32%), ISS-DF 2%
const LP = {
  pis: Number(process.env.LP_PIS) || 0.0065,
  cofins: Number(process.env.LP_COFINS) || 0.03,
  iss: Number(process.env.LP_ISS) || 0.02,
  presuncao: Number(process.env.LP_PRESUNCAO) || 0.32,
  irpj: Number(process.env.LP_IRPJ) || 0.15,
  csll: Number(process.env.LP_CSLL) || 0.09,
  adicional: Number(process.env.LP_ADICIONAL) || 0.1,
  // O adicional de 10% incide sobre a base presumida que passa de R$ 20 mil
  // POR MÊS do período de apuração (Lei 9.430/96, art. 4º). Trimestre cheio =
  // 60 mil. Mas o trimestre em que a empresa ENTRA no Presumido tem menos
  // meses: set/26 sozinho no Q3 dá limite de 20 mil, não 60 mil.
  limiteMensal: Number(process.env.LP_LIMITE_ADICIONAL_MES) || 20000,
};

// Simples Nacional — Anexo V. Efetiva = (RBT12 × nominal − dedução) ÷ RBT12,
// então ela sobe conforme o faturamento dos últimos 12 meses cresce.
const SIMPLES_ANEXO_V = [
  { ate: 180000, aliq: 0.155, ded: 0 },
  { ate: 360000, aliq: 0.18, ded: 4500 },
  { ate: 720000, aliq: 0.195, ded: 9900 },
  { ate: 1800000, aliq: 0.205, ded: 17100 },
  { ate: 3600000, aliq: 0.23, ded: 62100 },
  { ate: Infinity, aliq: 0.305, ded: 540000 },
];
function efetivaSimples(rbt12) {
  if (!(rbt12 > 0)) return SIMPLES_ANEXO_V[0].aliq;
  const faixa = SIMPLES_ANEXO_V.find((f) => rbt12 <= f.ate);
  return Math.max(0, (rbt12 * faixa.aliq - faixa.ded) / rbt12);
}

const trimestreDe = (data) =>
  `${data.slice(0, 4)}-Q${Math.floor((Number(data.slice(5, 7)) - 1) / 3) + 1}`;

// Limite do adicional no trimestre daquele dia: R$ 20 mil por mês do período,
// contando só os meses já sob Lucro Presumido.
function limiteAdicionalDoTrimestre(data) {
  const ano = Number(data.slice(0, 4));
  const mes = Number(data.slice(5, 7));
  const primeiro = Math.floor((mes - 1) / 3) * 3 + 1;
  const corteMes = `${IMPOSTO_CORTE_PRESUMIDO.slice(0, 7)}-01`;
  let meses = 0;
  for (let i = 0; i < 3; i++) {
    const ym = `${ano}-${String(primeiro + i).padStart(2, "0")}-01`;
    if (ym >= corteMes) meses++;
  }
  return LP.limiteMensal * Math.max(1, meses);
}

// Calcula o imposto de cada dia. `dias` precisa começar no PRIMEIRO DIA DO
// TRIMESTRE (não na data que o dashboard mostra), senão o acumulado do
// adicional começa zerado e o imposto sai menor do que é.
function calculaImpostos(dias, rbt12PorMes) {
  let acumBase = 0;
  let trimestre = null;
  let limite = 0;
  return dias.map((d) => {
    const tri = trimestreDe(d.date);
    if (tri !== trimestre) {
      trimestre = tri;
      acumBase = 0;
      limite = limiteAdicionalDoTrimestre(d.date);
    }
    if (d.date >= IMPOSTO_CORTE_PRESUMIDO) {
      const base = d.revenue * LP.presuncao;
      acumBase += base;
      // só a parte da base DO DIA que passou dos 60 mil acumulados
      const excedente = Math.max(0, Math.min(acumBase - limite, base));
      const detalhe = {
        pis: d.revenue * LP.pis,
        cofins: d.revenue * LP.cofins,
        iss: d.revenue * LP.iss,
        irpj: base * LP.irpj,
        adicionalIrpj: excedente * LP.adicional,
        csll: base * LP.csll,
      };
      const imposto = Object.values(detalhe).reduce((a, b) => a + b, 0);
      return {
        date: d.date,
        revenue: d.revenue,
        regime: "Lucro Presumido",
        imposto,
        detalhe,
        limiteAdicional: limite,
        aliquotaEfetiva: d.revenue > 0 ? imposto / d.revenue : null,
      };
    }
    const rbt12 = rbt12PorMes[d.date.slice(0, 7)] || 0;
    const efetiva = efetivaSimples(rbt12);
    return {
      date: d.date,
      revenue: d.revenue,
      regime: "Simples Nacional (Anexo V)",
      imposto: d.revenue * efetiva,
      aliquotaEfetiva: efetiva,
      rbt12,
    };
  });
}

// ---------- Custos fixos mensais ----------
// Fornecedores de dado que você paga todo mês independente de vender: entram
// no lucro líquido, não no take rate. Formato: "Nome:valor,Nome:valor".
const CUSTOS_FIXOS = (process.env.CUSTOS_FIXOS || "Judir:5000,Escavador:3000")
  .split(",")
  .map((item) => {
    const [nome, valor] = item.split(":");
    return { nome: (nome || "").trim(), valorMensal: Number(valor) || 0 };
  })
  .filter((c) => c.nome && c.valorMensal > 0);
const CUSTO_FIXO_MENSAL = CUSTOS_FIXOS.reduce((a, c) => a + c.valorMensal, 0);

const diasNoMes = (data) =>
  new Date(Date.UTC(Number(data.slice(0, 4)), Number(data.slice(5, 7)), 0)).getUTCDate();

// Rateio por dia: o mensal dividido pelos dias daquele mês. Assim uma janela
// parcial (01 a 14/09) carrega só a fatia proporcional, sem nenhuma conta extra.
const custoFixoDoDia = (data) =>
  CUSTO_FIXO_MENSAL > 0 ? CUSTO_FIXO_MENSAL / diasNoMes(data) : 0;

// Cache em memória (por instância warm da função)
const CACHE_TTL_MS = 2 * 60 * 1000;
const memCache = new Map(); // key -> { at, payload }
// último resultado COMPLETO por janela de datas, usado como fallback
const lastGood = new Map(); // key -> payload
// última listagem boa POR FONTE
const srcCache = new Map(); // key -> { at, items }

const TZ = "America/Sao_Paulo";

// ---------- datas (sempre em America/Sao_Paulo, igual ao frontend) ----------
function todayISO() {
  return new Date().toLocaleDateString("en-CA", { timeZone: TZ });
}
function firstOfMonthISO() {
  const [y, m] = todayISO().split("-");
  return `${y}-${m}-01`;
}

const fmtBRL = (v) =>
  "R$ " + Number(v || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// desloca uma data YYYY-MM-DD em N dias (meio-dia evita borda de fuso)
function shiftDays(dateStr, days) {
  const d = new Date(`${dateStr}T12:00:00-03:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("en-CA", { timeZone: TZ });
}

// Mesma data, um mês atrás. Dia que não existe no mês anterior encosta no
// último (31/03 -> 28/02), senão a comparação pularia para março.
function mesAnterior(dateStr) {
  const [y, m, d] = String(dateStr).split("-").map(Number);
  if (!y || !m || !d) return dateStr;
  const ano = m === 1 ? y - 1 : y;
  const mes = m === 1 ? 12 : m - 1;
  const ultimo = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  const dia = Math.min(d, ultimo);
  return `${ano}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
}

function inRange(dateStr, from, to) {
  if (!dateStr) return false;
  return dateStr >= from && dateStr <= to;
}

// relógio global da requisição
function makeBudget(ms) {
  const end = Date.now() + ms;
  return {
    left: () => end - Date.now(),
    expired: () => Date.now() >= end,
  };
}

// sub-orçamento: limita quanto UMA etapa pode consumir, para um endpoint lento
// não deixar os seguintes sem tempo.
function sliceBudget(parent, ms) {
  const end = Date.now() + ms;
  return {
    left: () => Math.min(parent.left(), end - Date.now()),
    expired: () => parent.expired() || Date.now() >= end,
  };
}

function budgetError() {
  const e = new Error("tempo da requisição esgotado antes de terminar a busca");
  e.name = "BudgetError";
  return e;
}

// fetch com timeout, limitado ao que ainda resta do orçamento global
function tFetch(url, opts = {}, budget) {
  const left = budget ? budget.left() : FETCH_TIMEOUT_MS;
  const ms = Math.min(FETCH_TIMEOUT_MS, left);
  if (ms <= 0) throw budgetError();
  return fetch(url, {
    ...opts,
    cache: "no-store",
    signal: AbortSignal.timeout(ms),
  });
}

// ---------- Google Ads (via Windsor.ai) ----------
async function fetchGoogleAds(from, to, budget) {
  const key = process.env.WINDSOR_API_KEY;
  if (!key) throw new Error("WINDSOR_API_KEY não configurada");

  const fields = [
    "account_name",
    "date",
    "spend",
    "clicks",
    "impressions",
    "conversions",
    "conversion_value",
  ].join(",");

  const url =
    `${WINDSOR_BASE}?api_key=${encodeURIComponent(key)}` +
    `&date_from=${from}&date_to=${to}` +
    `&fields=${fields}` +
    WINDSOR_REFRESH;

  const res = await tFetch(url, {}, budget);
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        "chave WINDSOR_API_KEY inválida ou sem acesso à API de dados do Windsor."
      );
    }
    const t = await res.text();
    throw new Error(`Windsor ${res.status}: ${t.slice(0, 160)}`);
  }
  const json = await res.json();
  const rows = Array.isArray(json) ? json : json.data || [];
  return rows;
}

// Detalhe HORÁRIO do dia corrente. Só faz sentido para o gasto: o Google Ads
// entrega spend/clicks/conversions por hora, enquanto o resumo do Abacate
// agrega por dia.
async function fetchGoogleAdsHourly(day, budget) {
  const key = process.env.WINDSOR_API_KEY;
  if (!key) return [];

  const fields = ["account_name", "date", "hour", "spend", "clicks", "conversions"].join(",");
  const url =
    `${WINDSOR_BASE}?api_key=${encodeURIComponent(key)}` +
    `&date_from=${day}&date_to=${day}` +
    `&fields=${fields}` +
    WINDSOR_REFRESH;

  const res = await tFetch(url, {}, budget);
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`Windsor (hora a hora) ${res.status}: ${t.slice(0, 160)}`);
  }
  const json = await res.json();
  const rows = Array.isArray(json) ? json : json.data || [];

  // agrega por marca + hora (o conector pode devolver mais de uma linha por hora)
  const byKey = new Map();
  for (const r of rows) {
    const name = String(r.account_name || "").trim();
    const hour = Number(r.hour);
    if (!name || !Number.isFinite(hour)) continue;
    const k = `${name}|${hour}`;
    const cur = byKey.get(k) || { name, hour, spend: 0, clicks: 0, conversions: 0 };
    cur.spend += num(r.spend);
    cur.clicks += num(r.clicks);
    cur.conversions += num(r.conversions);
    byKey.set(k, cur);
  }
  return [...byKey.values()].sort((a, b) => a.hour - b.hour);
}

// ---------- AbacatePay ----------
async function abFetch(url, apiKey, budget) {
  let last = null;
  let esperaSugerida = 0; // vem do Retry-After quando a API limita a taxa
  let limitado = false;   // levou 429 em alguma tentativa, mesmo se depois deu certo
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (budget.expired()) break;
    if (attempt > 0) {
      const padrao = 600 * 2 ** (attempt - 1);
      const wait = Math.min(
        Math.max(esperaSugerida, padrao),
        budget.left() - 1000
      );
      if (wait <= 0) break;
      await new Promise((r) => setTimeout(r, wait));
      esperaSugerida = 0;
    }
    try {
      const res = await tFetch(
        url,
        {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
        },
        budget
      );
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* resposta não-JSON */
      }
      const failed = !res.ok || (json && json.success === false);
      if (!failed) return { res, json, text, limitado };
      last = { res, json, text };
      // 429 é o único que PEDE nova tentativa: a API está pedindo para esperar.
      // Se ela disser quanto, obedece.
      if (res.status === 429) {
        limitado = true;
        const ra = Number(res.headers && res.headers.get && res.headers.get("retry-after"));
        esperaSugerida = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 8000) : 0;
        continue;
      }
      // autenticação e rota inexistente não se resolvem com retry — insistir só
      // gasta orçamento que as outras fontes precisam
      if (res.status === 401 || res.status === 403 || res.status === 404) break;
    } catch (e) {
      if (e?.name === "BudgetError") break;
      const isTimeout = e?.name === "TimeoutError";
      last = {
        res: { ok: false, status: 0 },
        json: null,
        text: isTimeout ? "timeout na chamada" : String(e?.message || e),
      };
      // Timeout NÃO se resolve com retry.
      if (isTimeout) break;
    }
  }
  return last
    ? { ...last, limitado }
    : {
        res: { ok: false, status: 0 },
        json: null,
        text: "tempo da requisição esgotado",
        limitado,
      };
}

// converte timestamp (UTC) para a data em America/Sao_Paulo
function txDate(it) {
  const raw = it.paidAt || it.updatedAt || it.createdAt || it.created_at || "";
  if (!raw) return "";
  const d = new Date(raw);
  if (isNaN(d)) return String(raw).slice(0, 10);
  return d.toLocaleDateString("en-CA", { timeZone: TZ });
}

// Converte um timestamp na data YYYY-MM-DD do fuso do dashboard. Só converte de
// fuso quando a string DIZ o fuso ('Z' ou ±hh:mm); sem isso (formato do Laravel,
// "2026-09-01 14:23:11") assume que já está em horário de Brasília — converter
// jogaria a venda para o dia anterior.
function toLocalDate(raw) {
  if (!raw) return "";
  const s = String(raw).trim();
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  return isNaN(d) ? s.slice(0, 10) : d.toLocaleDateString("en-CA", { timeZone: TZ });
}

// ---------- funil: cobranças CRIADAS x PAGAS ----------
// O funil é contado pela data de CRIAÇÃO, dos dois lados: "das cobranças criadas
// no dia X, quantas foram pagas". É um recorte de coorte, diferente do card
// "Transações" (que conta pela data do PAGAMENTO). Por isso os dois números
// podem divergir num mesmo dia — e é assim que tem que ser: cobrança criada dia
// 30 e paga dia 2 conta no funil do dia 30 e na receita do dia 2.
function bumpFunnel(funnel, source, createdRaw, paid) {
  if (!funnel) return;
  const date = toLocalDate(createdRaw);
  if (!date) return;
  const k = `${source}|${date}`;
  const cur = funnel.get(k) || { source, date, created: 0, paid: 0 };
  cur.created += 1;
  if (paid) cur.paid += 1;
  funnel.set(k, cur);
}

// { amount: reais, date: 'YYYY-MM-DD' } — a API devolve centavos
function normalizeTx(it) {
  const cents = it.paidAmount != null ? it.paidAmount : it.amount;
  return { amount: num(cents) / 100, date: txDate(it) };
}

// lista paginada de um recurso v2, com filtro de data no servidor (fallback).
async function listV2(path, paidStatus, apiKey, from, to, budget, onTruncate, useStatusParam = true) {
  const out = [];
  let after = null;
  let truncated = true;
  let truncReason = null;
  let page = 0;

  // Falha no MEIO da paginação não pode descartar o que já foi lido.
  const bail = (err) => {
    if (out.length > 0) {
      if (onTruncate) {
        onTruncate(
          path,
          out.length,
          `parou na página ${page + 1} (${err.message}) — resultado PARCIAL`
        );
      }
      return out;
    }
    throw err;
  };

  for (; page < MAX_PAGES; page++) {
    if (budget.expired()) return bail(budgetError());

    const u = new URL(`${ABACATE_V2}${path}`);
    u.searchParams.set("limit", ABACATE_PAGE_LIMIT);
    if (useStatusParam) u.searchParams.set("status", paidStatus);
    // Filtro de data NO SERVIDOR — sem ele a API varre o histórico inteiro.
    if (from) u.searchParams.set("startDate", shiftDays(from, -ABACATE_LOOKBACK_DAYS));
    if (to) u.searchParams.set("endDate", to);
    if (after) u.searchParams.set("after", after);

    const { res, json, text } = await abFetch(u.toString(), apiKey, budget);
    if (!res.ok || (json && json.success === false)) {
      // 400 nos checkouts, 422 em /subscriptions — em ambos o plano B é listar
      // sem o filtro de status.
      if ((res.status === 400 || res.status === 422) && useStatusParam) {
        return listV2(path, paidStatus, apiKey, from, to, budget, onTruncate, false);
      }
      const tried = useStatusParam ? "" : " (também sem o filtro de status)";
      const err = new Error(
        `HTTP ${res.status} (página ${page + 1})${tried}: ${text.slice(0, 200)}`
      );
      err.status = res.status;
      err.body = text;
      return bail(err);
    }
    const raw = (json && json.data) || [];
    const items = useStatusParam
      ? raw
      : raw.filter((it) => String(it.status).toUpperCase() === paidStatus);
    for (const it of items) out.push(it);

    // pagination.hasMore diz se há mais; pagination.next é o cursor (publicId).
    const pg = (json && json.pagination) || {};
    const fullPage = raw.length >= Number(ABACATE_PAGE_LIMIT);
    if (pg.hasMore === false || (pg.hasMore == null && !fullPage)) {
      truncated = false;
      break;
    }

    const next = pg.next || null;
    if (!next || next === after) {
      // Página CHEIA sem cursor é suspeito: provavelmente há dados fora de alcance.
      truncated = fullPage;
      if (fullPage) {
        truncReason =
          "a API devolveu uma página cheia sem cursor de próxima página (pagination.next)";
      }
      break;
    }
    after = next;
  }
  if (truncated && onTruncate) onTruncate(path, out.length, truncReason);
  return out;
}

// v1: /billing/list devolve TODAS as cobranças numa resposta só — a
// especificação v1 não aceita nenhum parâmetro de consulta. Filtramos PAID aqui.
async function listV1Billings(apiKey, budget, funnel) {
  const { res, json, text } = await abFetch(`${ABACATE_V1}/billing/list`, apiKey, budget);
  if (!res.ok || (json && json.success === false)) {
    const err = new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    err.status = res.status;
    err.body = text;
    throw err;
  }
  const items = (json && json.data) || [];
  // Esta chamada já traz TODAS as cobranças, pagas ou não — é de graça registrar
  // o funil aqui antes de descartar as não pagas.
  for (const b of items) {
    const st = String(b.status).toUpperCase();
    // PENDING/PAID/EXPIRED/CANCELLED contam como criadas; REFUNDED foi paga e
    // depois estornada, então não é uma cobrança "não convertida".
    if (st === "REFUNDED") continue;
    bumpFunnel(funnel, "Abacate", b.createdAt || b.created_at, st === "PAID");
  }
  return items.filter((b) => String(b.status).toUpperCase() === "PAID");
}

// /public-mrr/revenue devolve receita total, total de transações e o detalhe
// por dia do período em UMA chamada, já agregado no servidor (cache de 1h).
async function fetchAbacateRevenueSummary(apiKey, from, to, budget, onMismatch) {
  const u = new URL(`${ABACATE_V2}/public-mrr/revenue`);
  u.searchParams.set("startDate", from);
  u.searchParams.set("endDate", to);

  const { res, json, text } = await abFetch(u.toString(), apiKey, budget);
  if (!res.ok || (json && json.success === false)) {
    const err = new Error(`HTTP ${res.status}: ${String(text).slice(0, 200)}`);
    err.status = res.status;
    err.body = text;
    throw err;
  }

  const d = (json && json.data) || {};
  const perDay = d.transactionsPerDay || {};
  // um "balde" por dia: mesma forma das transações individuais, mas com
  // `count` para o total não sair como 1 por dia
  const out = [];
  for (const [date, v] of Object.entries(perDay)) {
    const amount = num(v && v.amount) / 100;
    const count = num(v && v.count);
    if (count <= 0 && amount <= 0) continue;
    out.push({ amount, count, date, source: "Abacate" });
  }

  // CONFERÊNCIA: usamos o detalhe por dia (para ter a série do gráfico), então
  // ele PRECISA bater com o total do período — senão a receita sairia menor
  // em silêncio.
  const somaDias = out.reduce((a, x) => a + x.amount, 0);
  const totalApi = num(d.totalRevenue) / 100;
  const txDias = out.reduce((a, x) => a + x.count, 0);
  const txApi = num(d.totalTransactions);
  const tolerancia = Math.max(0.01 * Math.max(out.length, 1), totalApi * 0.001);
  if (onMismatch && totalApi > 0 && Math.abs(somaDias - totalApi) > tolerancia) {
    onMismatch(
      `o detalhe por dia soma R$ ${somaDias.toFixed(2)}, mas a API informa ` +
        `R$ ${totalApi.toFixed(2)} no período (${txDias} vs ${txApi} transações) ` +
        `— usando o detalhe, pode haver receita fora da série diária.`
    );
  }
  return out;
}

// Listagem detalhada v2 — último recurso.
async function fetchAbacateByListing(apiKey, from, to, warnings, brandLabel, budget, funnel) {
  if (!apiKey) return [];

  try {
    // Obs.: /pix/list NÃO entra aqui — lista transferências PIX ENVIADAS.
    const paths = ABACATE_PATHS;
    // Fatias PONDERADAS: o primeiro endpoint é o obrigatório e concentra a receita.
    const MAIN_WEIGHT = 0.7;
    const weights = paths.map((_, i) =>
      i === 0 ? MAIN_WEIGHT : (1 - MAIN_WEIGHT) / Math.max(1, paths.length - 1)
    );
    const settled = [];
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      const restWeight = weights.slice(i).reduce((a, b) => a + b, 0);
      const share = Math.floor((budget.left() * weights[i]) / restWeight);
      const slice = sliceBudget(budget, share);
      const cacheKey = `${apiKey.slice(0, 12)}:${p}:${from}:${to}`;
      try {
        const onTruncate = (pth, n, reason) =>
          warnings.push(
            `Abacate (${brandLabel}${pth}): ` +
              `${reason || `atingiu o limite de ${MAX_PAGES} páginas`} — ` +
              `${n} transações contabilizadas, pode haver outras faltando.`
          );
        const value = await listV2(p, "PAID", apiKey, from, to, slice, onTruncate);
        srcCache.set(cacheKey, { at: Date.now(), items: value });
        settled.push({ status: "fulfilled", value });
      } catch (reason) {
        const saved = srcCache.get(cacheKey);
        if (saved) {
          const hora = new Date(saved.at).toLocaleTimeString("pt-BR", {
            timeZone: TZ,
            hour: "2-digit",
            minute: "2-digit",
          });
          warnings.push(
            `Abacate (${brandLabel}${p}): falhou agora — usando dados salvos das ${hora}`
          );
          settled.push({ status: "fulfilled", value: saved.items });
        } else {
          settled.push({ status: "rejected", reason });
        }
      }
    }

    if (settled[0].status === "rejected") throw settled[0].reason;

    const labels = paths.map((p) => p.split("/").filter(Boolean)[0] || p);
    const tagged = [];
    settled.forEach((r, i) => {
      if (r.status === "fulfilled") {
        for (const it of r.value) tagged.push({ it, source: `Abacate/${labels[i]}` });
      } else
        warnings.push(
          `Abacate (${brandLabel}/${labels[i]}): ${r.reason?.message || r.reason}`
        );
    });

    const seen = new Set();
    const all = [];
    for (const { it, source } of tagged) {
      const id = it.id || JSON.stringify(it);
      if (seen.has(id)) continue;
      seen.add(id);
      all.push({ ...normalizeTx(it), source });
    }
    return all;
  } catch (e) {
    const isVersionMismatch =
      /version mismatch/i.test(e.body || e.message || "") || e.status === 401;
    if (!isVersionMismatch) throw e;
    const billings = await listV1Billings(apiKey, budget, funnel);
    return billings.map(normalizeTx);
  }
}

// DUAS fontes independentes para o mesmo número, buscadas em paralelo:
//   /v1/billing/list        cobranças uma a uma, sem paginação. Filtramos PAID
//                           e a janela aqui, então a semântica é auditável.
//   /v2/public-mrr/revenue  total já agregado pelo Abacate para o período.
// Usamos o v1 e conferimos contra o resumo.
async function fetchAbacateTransactions(apiKey, from, to, warnings, brandLabel, budget, funnel) {
  if (!apiKey) return [];

  const settle = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }));
  const [v1r, sumr] = await Promise.all([
    settle(listV1Billings(apiKey, budget, funnel)),
    settle(
      fetchAbacateRevenueSummary(apiKey, from, to, budget, (msg) =>
        warnings.push(`Abacate (${brandLabel}/resumo): ${msg}`)
      )
    ),
  ]);

  const somaNaJanela = (txs) =>
    txs.filter((t) => inRange(t.date, from, to)).reduce((a, t) => a + t.amount, 0);
  const totalResumo = sumr.ok ? somaNaJanela(sumr.v) : null;

  // v1 só é a fonte se trouxe algo NA JANELA. Uma conta que use apenas a API
  // v2 pode responder 200 com lista vazia, e adotar esse vazio mostraria
  // R$ 0,00 enquanto o resumo tem a receita real.
  const txV1 = v1r.ok ? v1r.v.map((b) => ({ ...normalizeTx(b), source: "Abacate" })) : [];
  const v1TemDados = somaNaJanela(txV1) > 0;

  if (v1r.ok && v1TemDados) {
    const tx = txV1;
    const totalV1 = somaNaJanela(tx);
    if (totalResumo != null) {
      const dif = Math.abs(totalV1 - totalResumo);
      // 0,5% de folga cobre diferença de fuso na borda do período
      if (dif > Math.max(1, totalResumo * 0.005)) {
        warnings.push(
          `Abacate (${brandLabel}): as duas fontes discordam — ` +
            `/v1/billing/list soma R$ ${totalV1.toFixed(2)} e o resumo do período ` +
            `informa R$ ${totalResumo.toFixed(2)}. Mostrando o /v1 (detalhado).`
        );
      }
    } else {
      warnings.push(
        `Abacate (${brandLabel}/resumo): não respondeu (${sumr.e?.message || sumr.e}) — ` +
          `sem segunda fonte para conferir o total.`
      );
    }
    return tx;
  }

  // v1 falhou ou veio vazio: fica o resumo, se ele trouxe algo
  if (sumr.ok && sumr.v.length > 0) {
    const motivo = v1r.ok
      ? "não retornou cobranças no período"
      : `${v1r.e?.message || v1r.e}`;
    warnings.push(
      `Abacate (${brandLabel}/v1): ${motivo} — usando o resumo agregado do período.`
    );
    return sumr.v;
  }

  // as duas falharam: último recurso é a listagem paginada v2
  const motivoV1 = v1r.ok ? "sem cobranças no período" : `${v1r.e?.message || v1r.e}`;
  warnings.push(
    `Abacate (${brandLabel}): /v1 (${motivoV1}) e resumo ` +
      `(${sumr.ok ? "vazio" : sumr.e?.message || sumr.e}) não trouxeram dados — ` +
      `tentando a listagem paginada.`
  );
  return fetchAbacateByListing(apiKey, from, to, warnings, brandLabel, budget, funnel);
}

// ---------- Stripe (pagamentos com cartão) ----------
// O Brasil não usa horário de verão desde 2019: offset fixo -03:00.
function brtToUnix(dateStr, endOfDay) {
  const t = endOfDay ? "23:59:59" : "00:00:00";
  return Math.floor(new Date(`${dateStr}T${t}-03:00`).getTime() / 1000);
}

async function fetchStripeTransactions(apiKey, from, to, warnings, brandLabel, budget, funnel) {
  if (!apiKey) return [];

  const out = [];
  let startingAfter = null;
  let truncated = true;

  for (let page = 0; page < MAX_PAGES; page++) {
    if (budget.expired()) throw budgetError();

    const u = new URL(`${STRIPE_BASE}/charges`);
    u.searchParams.set("limit", "100");
    u.searchParams.set("created[gte]", String(brtToUnix(from, false)));
    u.searchParams.set("created[lte]", String(brtToUnix(to, true)));
    if (startingAfter) u.searchParams.set("starting_after", startingAfter);

    const res = await tFetch(
      u.toString(),
      { headers: { Authorization: `Bearer ${apiKey}` } },
      budget
    );
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* resposta não-JSON */
    }
    if (!res.ok) {
      const msg = json?.error?.message || text.slice(0, 200);
      const err = new Error(`HTTP ${res.status} (página ${page + 1}): ${msg}`);
      err.status = res.status;
      throw err;
    }

    const raw = (json && json.data) || [];
    for (const ch of raw) {
      // Funil do cartão: /charges devolve também as recusadas, então "criadas"
      // aqui são as TENTATIVAS de cobrança e "pagas" as aprovadas — é taxa de
      // aprovação, não abandono de PIX. Uma aprovada e depois estornada conta
      // como convertida (ela converteu; o estorno só abate a receita).
      bumpFunnel(
        funnel,
        "Stripe",
        new Date(num(ch.created) * 1000).toISOString(),
        ch.status === "succeeded" && !!ch.paid
      );
      // só cobrança efetivamente capturada; estorno abate do valor
      if (ch.status !== "succeeded" || !ch.paid) continue;
      const gross = num(ch.amount_captured != null ? ch.amount_captured : ch.amount);
      const net = gross - num(ch.amount_refunded);
      if (net <= 0) continue; // totalmente estornada
      out.push({
        amount: net / 100,
        date: new Date(num(ch.created) * 1000).toLocaleDateString("en-CA", {
          timeZone: TZ,
        }),
        source: "Stripe",
      });
    }

    if (!json?.has_more || raw.length === 0) {
      truncated = false;
      break;
    }
    const next = raw[raw.length - 1].id;
    if (!next || next === startingAfter) {
      truncated = false;
      break;
    }
    startingAfter = next;
  }

  if (truncated) {
    warnings.push(
      `Stripe (${brandLabel}): atingiu o limite de ${MAX_PAGES} páginas ` +
        `(${out.length} cobranças lidas) — pode haver pagamentos não contabilizados.`
    );
  }
  return out;
}

// ---------- PushinPay (PIX) ----------
// { amount: reais, date: 'YYYY-MM-DD' } — a API devolve centavos, igual ao Abacate.
function normalizePushinTx(it) {
  const cents = it.value != null ? it.value : it.amount;
  const raw =
    it.paid_at || it.paidAt || it.updated_at || it.created_at || it.createdAt || "";
  return { amount: num(cents) / 100, date: toLocalDate(raw), source: "PushinPay" };
}

async function fetchPushinTransactions(apiKey, from, to, warnings, brandLabel, budget, funnel, notas) {
  if (!apiKey) return [];

  // teto próprio: a PushinPay não pode consumir o orçamento das outras fontes
  const orc = sliceBudget(budget, PUSHIN_BUDGET_MS);
  const cacheKey = `pushin:${apiKey.slice(0, 12)}:${from}:${to}`;

  const out = [];
  const seen = new Set();
  let lidos = 0;
  let foraDaJanela = 0;
  let truncated = false;
  let falha = null;

  const encerra = (msg) => {
    if (out.length === 0) {
      const salvo = srcCache.get(cacheKey);
      if (salvo) {
        const hora = new Date(salvo.at).toLocaleTimeString("pt-BR", {
          timeZone: TZ,
          hour: "2-digit",
          minute: "2-digit",
        });
        warnings.push(
          `PushinPay (${brandLabel}): ${msg} — usando os dados salvos das ${hora}`
        );
        return salvo.items;
      }
    }
    warnings.push(`PushinPay (${brandLabel}): ${msg}`);
    return out;
  };

  const montaUrl = (pagina) => {
    const u = new URL(`${PUSHIN_BASE}${PUSHIN_LIST_PATH}`);
    // Manda os dois nomes: medido em produção, a API ignorou `per_page` e
    // devolveu 15 por página. `limit` é o outro nome comum e param ignorado
    // não atrapalha.
    u.searchParams.set("per_page", PUSHIN_PAGE_LIMIT);
    u.searchParams.set("limit", PUSHIN_PAGE_LIMIT);
    u.searchParams.set("page", String(pagina));
    // Sem filtro de status de propósito: a MESMA listagem alimenta a receita
    // (só as pagas) e o funil de conversão (criadas x pagas).
    if (from) u.searchParams.set(PUSHIN_PARAM_FROM, from);
    if (to) u.searchParams.set(PUSHIN_PARAM_TO, to);
    return u.toString();
  };

  // Processa uma página. Devolve quantos registros INÉDITOS entraram, para
  // detectar paginação que não anda.
  const processa = (raw) => {
    let novos = 0;
    lidos += raw.length;
    for (const it of raw) {
      const criadoEm = it.created_at || it.createdAt;
      const dia = toLocalDate(criadoEm);
      if (dia && from && to && (dia < from || dia > to)) foraDaJanela++;

      const id = it.id || it.end_to_end_id || JSON.stringify(it);
      if (seen.has(id)) continue;
      seen.add(id);
      novos++;

      const pago = String(it.status || "").toLowerCase() === PUSHIN_PAID;
      bumpFunnel(funnel, "PushinPay", criadoEm, pago);

      if (!pago) continue;
      const tx = normalizePushinTx(it);
      if (!inRange(tx.date, from, to)) continue;
      out.push(tx);
    }
    return novos;
  };

  const extrai = (json) =>
    Array.isArray(json) ? json : (json && (json.data || json.items)) || [];

  // ---------- página 1: aprende o formato do paginador ----------
  const p1 = await abFetch(montaUrl(1), apiKey, orc);
  if (!p1.res.ok) {
    if (p1.res.status === 404) {
      const err = new Error(
        `HTTP 404 em ${PUSHIN_LIST_PATH} — não existe listagem nesse caminho. ` +
          `Confira o caminho certo no painel/doc da PushinPay e ajuste a ` +
          `variável PUSHIN_LIST_PATH.`
      );
      err.status = 404;
      throw err;
    }
    const detalhe =
      p1.res.status === 0 ? String(p1.text) : `HTTP ${p1.res.status}`;
    return encerra(`falhou logo na primeira página (${detalhe})`);
  }

  const raw1 = extrai(p1.json);
  processa(raw1);

  const total = num(p1.json && p1.json.total);
  const ultima = num(p1.json && p1.json.last_page);
  const perPageReportado = num(p1.json && p1.json.per_page);
  const porPagina = perPageReportado || raw1.length;

  // A API respeitou o tamanho de página pedido? Só faz sentido perguntar quando
  // existe MAIS DE UMA página — página curta porque os dados acabaram é normal,
  // não é a API ignorando o parâmetro.
  if (
    porPagina > 0 &&
    porPagina < Number(PUSHIN_PAGE_LIMIT) &&
    // só faz sentido quando HÁ mais de uma página: resposta curta porque os
    // dados acabaram é normal, não é a API ignorando o parâmetro
    (ultima > 1 || (p1.json && (p1.json.next_page_url || p1.json.links?.next)))
  ) {
    // NOTA, não aviso: com a busca em paralelo a varredura termina do mesmo
    // jeito. Achar o nome certo só a deixa mais folgada.
    (notas || warnings).push(
      `PushinPay (${brandLabel}): pedi ${PUSHIN_PAGE_LIMIT} registros por página ` +
        `e a API devolveu ${porPagina}` +
        (total ? ` (${total} registros no período, ${ultima || "?"} páginas)` : "") +
        `. O nome do parâmetro de tamanho de página deve ser outro — ` +
        `/api/dashboard?debug=pushin mostra os campos que ela aceita.`
    );
  }

  // ---------- páginas 2..N ----------
  // A API NÃO devolve `last_page` nem `total` — é o simplePaginate do Laravel
  // (só current_page, per_page e next_page_url). Sem saber quantas páginas
  // existem, a única forma de paralelizar é ESPECULAR: pedir um bloco de
  // páginas seguintes de uma vez e parar quando uma delas vier curta.
  // Régua de "página cheia". Se a API não DECLARA o `per_page`, a única régua
  // honesta é o que foi pedido — deduzir do tamanho da própria resposta faria
  // toda página parecer cheia e a paginação nunca terminaria.
  const tamanhoPagina = perPageReportado || Number(PUSHIN_PAGE_LIMIT);
  const teto = ultima > 0 ? Math.min(ultima, PUSHIN_MAX_PAGES) : PUSHIN_MAX_PAGES;
  if (ultima > PUSHIN_MAX_PAGES) truncated = true;

  // "Ainda tem página?" — o que a API DIZ vale mais que o tamanho da resposta.
  // Uma página curta só significa fim quando não há cursor nem last_page.
  const temMais = (json, p, raw) => {
    if (json && (json.next_page_url || json.links?.next)) return true;
    const cur = num(json && json.current_page) || p;
    const ult = num(json && json.last_page);
    if (ult) return cur < ult;
    return raw.length >= tamanhoPagina;
  };

  let fim = !temMais(p1.json, 1, raw1);
  let numeroDePaginaOk = true;
  let maisNovoAnterior = null;
  let ordemDesc = null;
  let pagina = 2;
  // Concorrência ADAPTATIVA: se a API responder 429 (limite de taxa), o bloco é
  // refeito com metade das chamadas simultâneas, até chegar a 1. Melhor demorar
  // do que voltar com resultado parcial.
  let concorrencia = PUSHIN_CONCORRENCIA;
  let reducoes = 0;

  while (!fim && !falha && numeroDePaginaOk && pagina <= teto) {
    if (orc.expired()) {
      return encerra(
        `estourou o tempo da fonte (${Math.round(PUSHIN_BUDGET_MS / 1000)}s) na ` +
          `página ${pagina} — ${lidos} registros lidos, ${out.length} pagos no ` +
          `período. Resultado PARCIAL. Suba PUSHIN_BUDGET_MS ou ` +
          `PUSHIN_CONCURRENCY (hoje ${PUSHIN_CONCORRENCIA}).`
      );
    }

    const bloco = [];
    for (let p = pagina; p < pagina + concorrencia && p <= teto; p++) {
      bloco.push(p);
    }

    // busca o bloco inteiro de uma vez; processa na ORDEM das páginas
    const respostas = await Promise.all(
      bloco.map(async (p) => ({ p, r: await abFetch(montaUrl(p), apiKey, orc) }))
    );

    // Duas situações diferentes de limite de taxa:
    //  - o bloco FALHOU com 429 → reduz e REFAZ (o dedupe protege de duplicar)
    //  - o bloco só passou porque o abFetch repetiu → reduz para os PRÓXIMOS,
    //    sem refazer este. Evita as dezenas de chamadas jogadas fora que a
    //    primeira versão fazia.
    const falhou429 = respostas.some(({ r }) => r.res.status === 429);
    const recuperou429 = respostas.some(({ r }) => r.limitado);
    if ((falhou429 || recuperou429) && concorrencia > 1) {
      concorrencia = Math.max(1, Math.floor(concorrencia / 2));
      reducoes++;
      if (falhou429) continue;
    }

    let maisNovoDoBloco = null;
    for (const { p, r } of respostas) {
      if (!r.res.ok) {
        falha = {
          pagina: p,
          detalhe: r.res.status === 0 ? String(r.text) : `HTTP ${r.res.status}`,
        };
        break;
      }
      // A API respeitou o número da página que pedi? Se devolver sempre a
      // mesma, especular é inútil e o cursor é o único caminho.
      const cur = num(r.json && r.json.current_page);
      if (cur && cur !== p) {
        numeroDePaginaOk = false;
        break;
      }

      const raw = extrai(r.json);
      for (const it of raw) {
        const d = toLocalDate(it.created_at || it.createdAt);
        if (d && (maisNovoDoBloco === null || d > maisNovoDoBloco)) {
          maisNovoDoBloco = d;
        }
      }
      const novos = processa(raw);
      // fim da listagem, ou paginação que não anda (zero registros inéditos)
      if (!temMais(r.json, p, raw) || novos === 0) {
        fim = true;
        break;
      }
    }

    if (ordemDesc === null && maisNovoAnterior && maisNovoDoBloco && maisNovoDoBloco !== maisNovoAnterior) {
      ordemDesc = maisNovoDoBloco < maisNovoAnterior;
    }
    if (maisNovoDoBloco) maisNovoAnterior = maisNovoDoBloco;

    // bloco inteiro anterior ao período, e a listagem é decrescente: acabou
    if (ordemDesc && from && maisNovoDoBloco && maisNovoDoBloco < from) {
      fim = true;
    }

    // avança pelo tamanho do bloco QUE FOI BUSCADO — usar a concorrência aqui
    // erra quando ela acabou de ser reduzida, e o bloco seguinte repetiria
    // páginas já lidas (zero inéditos = a varredura parava achando que acabou)
    pagina += bloco.length;
  }

  if (reducoes > 0) {
    (notas || warnings).push(
      `PushinPay (${brandLabel}): a API limitou a taxa (HTTP 429) — reduzi de ` +
        `${PUSHIN_CONCORRENCIA} para ${concorrencia} páginas simultâneas e ` +
        `terminei a varredura. Se repetir, baixe PUSHIN_CONCURRENCY.`
    );
  }

  // Fallback: a API ignora o número da página. Só resta seguir o cursor, uma de
  // cada vez. O dedupe por id garante que reler as primeiras não duplica nada.
  if (!numeroDePaginaOk) {
    warnings.push(
      `PushinPay (${brandLabel}): a API não respeita o número da página — ` +
        `seguindo pelo cursor, uma de cada vez (mais lento).`
    );
    let nextUrl =
      (p1.json && (p1.json.next_page_url || p1.json.links?.next)) || null;
    for (let n = 2; nextUrl && n <= PUSHIN_MAX_PAGES; n++) {
      if (orc.expired()) {
        return encerra(
          `estourou o tempo da fonte na página ${n} — ${lidos} registros lidos, ` +
            `${out.length} pagos no período. Resultado PARCIAL.`
        );
      }
      const r = await abFetch(nextUrl, apiKey, orc);
      if (!r.res.ok) {
        const detalhe =
          r.res.status === 0 ? String(r.text) : `HTTP ${r.res.status}`;
        return encerra(
          `parou na página ${n} (${detalhe}) — ${lidos} registros lidos, ` +
            `${out.length} pagos no período. Resultado PARCIAL.`
        );
      }
      const raw = extrai(r.json);
      const novos = processa(raw);
      if (novos === 0 || !temMais(r.json, n, raw)) break;
      nextUrl = (r.json && (r.json.next_page_url || r.json.links?.next)) || null;
      if (!nextUrl) break;
    }
  } else if (falha) {
    return encerra(
      `parou na página ${falha.pagina}${ultima ? ` de ${ultima}` : ""} ` +
        `(${falha.detalhe}) — ${lidos} registros lidos, ${out.length} pagos no ` +
        `período. Resultado PARCIAL.`
    );
  } else if (!fim && pagina > teto) {
    truncated = true;
  }

  // Registros fora da janela: uma FRAÇÃO pequena é borda, não filtro quebrado.
  // A API filtra por uma data (provavelmente a do pagamento) e o funil conta
  // pela data de CRIAÇÃO — um PIX gerado 31/08 23h50 e pago 01/09 00h10 cai
  // legitimamente nos dois lados dessa fronteira.
  const fatiaFora = lidos > 0 ? foraDaJanela / lidos : 0;
  if (fatiaFora > 0.05) {
    warnings.push(
      `PushinPay (${brandLabel}): ${foraDaJanela} dos ${lidos} registros ` +
        `(${(fatiaFora * 100).toFixed(0)}%) vieram fora de ${from}..${to} — os ` +
        `parâmetros ${PUSHIN_PARAM_FROM}/${PUSHIN_PARAM_TO} não estão sendo ` +
        `respeitados pela API.`
    );
  } else if (foraDaJanela > 0) {
    (notas || warnings).push(
      `PushinPay (${brandLabel}): ${foraDaJanela} de ${lidos} registros ` +
        `(${(fatiaFora * 100).toFixed(2)}%) caíram na borda do período — ` +
        `cobrança criada num dia e paga no outro. Normal, não afeta a receita.`
    );
  }
  if (truncated) {
    warnings.push(
      `PushinPay (${brandLabel}): o período tem ${total || "?"} registros em ` +
        `${ultima || "?"} páginas, acima do teto de ${PUSHIN_MAX_PAGES} — ` +
        `${lidos} lidos, ${out.length} pagos. Pode haver pagamentos não ` +
        `contabilizados; suba PUSHIN_MAX_PAGES.`
    );
  }

  srcCache.set(cacheKey, { at: Date.now(), items: out });
  return out;
}

// agrega uma marca: junta gasto (Google) + receita/transações (pagamentos)
function buildBrand(name, gadsRows, abacateTx, funnel, from, to) {
  const daily = {};
  const dayOf = (d) => {
    if (!daily[d])
      daily[d] = { date: d, spend: 0, revenue: 0, transactions: 0, created: 0, convPaid: 0 };
    return daily[d];
  };
  let spend = 0,
    clicks = 0,
    impressions = 0,
    gadsConversions = 0,
    gadsConvValue = 0;

  for (const r of gadsRows) {
    if (String(r.account_name).trim() !== name) continue;
    const d = String(r.date).slice(0, 10);
    if (!inRange(d, from, to)) continue;
    const s = num(r.spend);
    spend += s;
    clicks += num(r.clicks);
    impressions += num(r.impressions);
    gadsConversions += num(r.conversions);
    gadsConvValue += num(r.conversion_value);
    dayOf(d).spend += s;
  }

  let revenue = 0,
    transactions = 0;
  // quanto cada fonte trouxe: revela se um número baixo é venda fraca ou
  // fonte faltando/desligada
  const bySource = {};
  const srcOf = (s) => {
    if (!bySource[s])
      bySource[s] = { source: s, revenue: 0, transactions: 0, created: 0, convPaid: 0 };
    return bySource[s];
  };
  for (const t of abacateTx) {
    if (!inRange(t.date, from, to)) continue;
    // `count` existe quando a linha é um agregado diário (resumo do Abacate);
    // uma cobrança individual vale 1.
    const n = num(t.count) || 1;
    revenue += t.amount;
    transactions += n;
    const src = srcOf(t.source || "desconhecido");
    src.revenue += t.amount;
    src.transactions += n;
    const day = dayOf(t.date);
    day.revenue += t.amount;
    day.transactions += n;
  }

  // funil de conversão — contado pela data de CRIAÇÃO da cobrança
  let created = 0;
  let convPaid = 0;
  for (const f of funnel || []) {
    if (!inRange(f.date, from, to)) continue;
    created += f.created;
    convPaid += f.paid;
    const src = srcOf(f.source);
    src.created += f.created;
    src.convPaid += f.paid;
    const day = dayOf(f.date);
    day.created += f.created;
    day.convPaid += f.paid;
  }

  const sources = Object.values(bySource).sort((a, b) => b.revenue - a.revenue);

  const series = Object.values(daily).sort((a, b) => (a.date < b.date ? -1 : 1));

  const cpa = transactions > 0 ? spend / transactions : null;
  const roas = spend > 0 ? revenue / spend : null;
  const ticket = transactions > 0 ? revenue / transactions : null;

  // null (e não 0) quando nenhuma fonte soube informar as criadas: o card mostra
  // "—" em vez de fingir 0% de conversão.
  const conversion = created > 0 ? convPaid / created : null;

  return {
    name,
    spend,
    revenue,
    transactions,
    created,
    convPaid,
    conversion,
    cpa,
    roas,
    ticket,
    clicks,
    impressions,
    gadsConversions,
    gadsConvValue,
    series,
    sources,
  };
}

// ---------- diagnóstico da listagem da PushinPay ----------
// A API não tem doc pública de listagem. Em vez de chutar de novo, este endpoint
// pergunta para a própria API o que ela respeita: 4 chamadas pequenas cujo
// resultado diz se `per_page`, o filtro de data e o de status funcionam.
async function debugPushin(apiKey, from, to, budget) {
  const call = async (params) => {
    const u = new URL(`${PUSHIN_BASE}${PUSHIN_LIST_PATH}`);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
    const { res, json, text } = await abFetch(u.toString(), apiKey, budget);
    if (!res.ok) return { status: res.status, erro: String(text).slice(0, 200) };
    const arr = Array.isArray(json) ? json : (json && (json.data || json.items)) || [];
    const datas = arr
      .map((r) => toLocalDate(r.created_at || r.createdAt))
      .filter(Boolean)
      .sort();
    return {
      status: res.status,
      respostaEhArrayPuro: Array.isArray(json),
      chavesDaResposta: Array.isArray(json) ? null : Object.keys(json || {}),
      paginacao: {
        total: json?.total ?? null,
        per_page: json?.per_page ?? null,
        current_page: json?.current_page ?? null,
        last_page: json?.last_page ?? null,
        next_page_url: json?.next_page_url ? "presente" : null,
      },
      registrosNaPagina: arr.length,
      camposDoRegistro: arr[0] ? Object.keys(arr[0]) : null,
      statusVistos: [...new Set(arr.map((r) => String(r.status || "").toLowerCase()))],
      criadoEmMin: datas[0] || null,
      criadoEmMax: datas[datas.length - 1] || null,
    };
  };

  const comData = { per_page: PUSHIN_PAGE_LIMIT, page: 1, [PUSHIN_PARAM_FROM]: from, [PUSHIN_PARAM_TO]: to };
  const [A, B, C, D] = await Promise.all([
    call(comData),
    call({ ...comData, status: PUSHIN_PAID }),
    call({ per_page: 1, page: 1, [PUSHIN_PARAM_FROM]: from, [PUSHIN_PARAM_TO]: to }),
    call({ per_page: 1, page: 1 }),
  ]);

  const totalJanela = C.paginacao?.total ?? null;
  const totalGeral = D.paginacao?.total ?? null;

  return {
    caminho: PUSHIN_LIST_PATH,
    periodo: { from, to },
    A_pagina_cheia_na_janela: A,
    B_mesma_coisa_pedindo_status_paid: B,
    C_contagem_da_janela: C,
    D_contagem_sem_filtro_de_data: D,
    conclusoes: {
      per_page_respeitado:
        A.registrosNaPagina == null
          ? null
          : A.paginacao?.per_page != null
          ? String(A.paginacao.per_page) === String(PUSHIN_PAGE_LIMIT)
            ? "sim"
            : `NÃO — pedi ${PUSHIN_PAGE_LIMIT}, a API usou ${A.paginacao.per_page}`
          : A.registrosNaPagina > 50
          ? "provavelmente sim"
          : `inconclusivo (voltaram ${A.registrosNaPagina} registros)`,
      filtro_de_data_funciona:
        totalJanela != null && totalGeral != null
          ? totalJanela < totalGeral
            ? `sim (${totalJanela} na janela x ${totalGeral} no total)`
            : "NÃO — mesma contagem com e sem filtro de data"
          : A.criadoEmMin && (A.criadoEmMin < from || A.criadoEmMax > to)
          ? `NÃO — a página trouxe datas de ${A.criadoEmMin} a ${A.criadoEmMax}, fora da janela`
          : "não dá para saber (a API não devolve 'total')",
      filtro_de_status_funciona:
        !B.statusVistos
          ? null
          : B.statusVistos.length === 1 && B.statusVistos[0] === PUSHIN_PAID
          ? "sim"
          : `NÃO — pedindo '${PUSHIN_PAID}' voltaram: ${B.statusVistos.join(", ")}`,
      quantas_paginas_para_a_janela:
        totalJanela != null
          ? Math.ceil(totalJanela / Number(PUSHIN_PAGE_LIMIT))
          : "não dá para saber sem 'total'",
    },
  };
}


// ---------- Recompra por e-mail ----------
const qIdent = (ident) => `"${String(ident).replace(/"/g, '""')}"`;
function splitView(v) {
  const partes = String(v).split(".");
  return partes.length > 1
    ? { schema: partes[0], table: partes.slice(1).join(".") }
    : { schema: "public", table: partes[0] };
}

// Em vez de chutar como a view se chama por dentro, pergunta ao
// information_schema e escolhe. Dá para forçar com REPEAT_EMAIL_COL /
// REPEAT_DATE_COL.
const PREF_DATA = [
  "paid_at", "paidat", "payment_date", "paymentdate", "paid_date", "paiddate",
  "data_pagamento", "pago_em", "created_at", "createdat", "data", "date",
];

function escolheColunas(cols) {
  const nomes = cols.map((c) => c.column_name);
  const acha = (pred) => nomes.find(pred);

  const emailForcado = process.env.REPEAT_EMAIL_COL;
  const dataForcada = process.env.REPEAT_DATE_COL;

  const email =
    (emailForcado && nomes.includes(emailForcado) && emailForcado) ||
    acha((n) => /^e?_?mail$/i.test(n)) ||
    acha((n) => /email/i.test(n)) ||
    acha((n) => /mail/i.test(n)) ||
    null;

  const temporais = new Set(
    cols.filter((c) => /timestamp|date/i.test(c.data_type)).map((c) => c.column_name)
  );
  let data = dataForcada && nomes.includes(dataForcada) ? dataForcada : null;
  if (!data) {
    for (const pref of PREF_DATA) {
      const achado = nomes.find((n) => n.toLowerCase() === pref && temporais.has(n));
      if (achado) {
        data = achado;
        break;
      }
    }
  }
  if (!data) data = nomes.find((n) => temporais.has(n)) || null;

  return { email, data, temporais: [...temporais] };
}

// Escolhe as colunas de receita da view sem depender de schema conhecido.
// `paidAtBr` (a coluna em horário de Brasília criada no ajuste da conversão
// offline) tem prioridade: evita todo o problema de fuso.
const PREF_DATA_RECEITA = [
  "paidatbr", "paid_at_br", "paidat", "paid_at", "paymentdate", "payment_date",
  "data_pagamento", "createdat", "created_at",
];
// Expressão de data já em horário de Brasília. Coluna que termina em "Br" já
// vem convertida; o resto é UTC cru e precisa da conversão.
function exprData(col) {
  const q = qIdent(col);
  if (!DB_TZ_CONVERTE || /br$/i.test(col)) return `${q}::timestamp`;
  return `((${q}::timestamp AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')`;
}

function escolheColunasReceita(cols) {
  const nomes = cols.map((c) => c.column_name);
  const tipo = Object.fromEntries(cols.map((c) => [c.column_name, c.data_type]));
  const acha = (re, filtro) =>
    nomes.find((n) => re.test(n) && (!filtro || filtro(tipo[n])));

  const temporal = (t) => /timestamp|date/i.test(t);
  const numerico = (t) => /numeric|integer|bigint|double|real|money|decimal/i.test(t);

  let data = process.env.DB_DATE_COL && nomes.includes(process.env.DB_DATE_COL)
    ? process.env.DB_DATE_COL
    : null;
  if (!data) {
    for (const pref of PREF_DATA_RECEITA) {
      const achado = nomes.find((n) => n.toLowerCase() === pref && temporal(tipo[n]));
      if (achado) { data = achado; break; }
    }
  }
  if (!data) data = acha(/./, temporal) || null;

  const valor =
    (process.env.DB_AMOUNT_COL && nomes.includes(process.env.DB_AMOUNT_COL) && process.env.DB_AMOUNT_COL) ||
    acha(/^(amount|value|valor|total|price|preco)$/i, numerico) ||
    acha(/amount|valor|value|total/i, numerico) ||
    null;

  // gateway: coluna própria, ou o campo dentro do metadata (a chave é
  // `provider`/`source`, não `gateway` — vide diagnóstico da conversão offline)
  const colGateway =
    (process.env.DB_GATEWAY_COL && nomes.includes(process.env.DB_GATEWAY_COL) && process.env.DB_GATEWAY_COL) ||
    acha(/^(provider|gateway|source|psp)$/i) ||
    acha(/provider|gateway/i) ||
    null;
  const colMetadata = acha(/^(metadata|meta|extra)$/i, (t) => /json/i.test(t));
  const gateway = colGateway
    ? `${qIdent(colGateway)}`
    : colMetadata
    ? `COALESCE(${qIdent(colMetadata)} ->> 'provider', ${qIdent(colMetadata)} ->> 'source')`
    : `NULL`;

  const colMarca =
    (process.env.DB_BRAND_COL && nomes.includes(process.env.DB_BRAND_COL) && process.env.DB_BRAND_COL) ||
    acha(/^(brand|marca|product|produto|tenant|site|dominio|domain)$/i) ||
    null;

  const status =
    (process.env.DB_STATUS_COL && nomes.includes(process.env.DB_STATUS_COL) && process.env.DB_STATUS_COL) ||
    acha(/^(status|payment_status|paymentstatus|situacao)$/i) ||
    acha(/status/i) ||
    null;

  return { data, valor, colGateway, colMetadata, gateway, colMarca, status };
}

// Receita por dia x gateway x marca, direto do banco. Uma varredura, sem
// paginação, sem rate limit.
function buildReceitaSql(view, c, gran = "dia") {
  const fmt = gran === "mes" ? "YYYY-MM" : "YYYY-MM-DD";
  const { schema, table } = splitView(view);
  const D = exprData(c.data);
  const V = qIdent(c.valor);
  const M = c.colMarca ? qIdent(c.colMarca) : "NULL";
  return `
SELECT to_char(${D}, '${fmt}')                          AS dia,
       COALESCE(NULLIF(${c.gateway}, ''), 'desconhecido') AS gateway,
       ${M}                                            AS marca,
       count(*)                                        AS transacoes,
       COALESCE(sum(${V}), 0)                          AS receita
FROM ${qIdent(schema)}.${qIdent(table)}
WHERE ${D} IS NOT NULL
  AND ${D}::timestamp >= $1::timestamp
  AND ${D}::timestamp <  ($2::date + 1)::timestamp
GROUP BY 1, 2, 3
ORDER BY 1;`;
}

// Funil criadas x pagas, direto da tabela base. Conta pela data de CRIAÇÃO,
// dos dois lados — mesma coorte que o funil das APIs usava.
function buildFunilSql(tabela, c, gran = "dia") {
  const fmt = gran === "mes" ? "YYYY-MM" : "YYYY-MM-DD";
  const { schema, table } = splitView(tabela);
  const D = exprData(c.data);
  const ST = `lower(COALESCE(${qIdent(c.status)}::text, ''))`;
  const M = c.colMarca ? qIdent(c.colMarca) : "NULL";
  return `
SELECT to_char(${D}, '${fmt}')                           AS dia,
       COALESCE(NULLIF(${c.gateway}, ''), 'desconhecido') AS gateway,
       ${M}                                              AS marca,
       count(*)                                          AS criadas,
       count(*) FILTER (WHERE ${ST} = ANY($3::text[]))    AS pagas
FROM ${qIdent(schema)}.${qIdent(table)}
WHERE ${qIdent(c.data)} IS NOT NULL
  AND ${D} >= $1::timestamp
  AND ${D} <  ($2::date + 1)::timestamp
  AND NOT (${ST} = ANY($4::text[]))
GROUP BY 1, 2, 3;`;
}

// Uma varredura só. O `pares` casa cada compra com as compras seguintes DO
// MESMO e-mail limitadas à maior janela — o join não explode porque a maioria
// dos e-mails tem 1 ou 2 compras.
//
// CENSURA: uma compra feita ontem não teve 90 dias para ser repetida. Contá-la
// como "não recomprou" derruba as janelas longas artificialmente. Por isso cada
// janela só considera âncoras com `ts + N dias <= última compra da base`.
function buildRepeatSql(janelas, view, emailCol, dataCol) {
  const { schema, table } = splitView(view);
  const alvo = `${qIdent(schema)}.${qIdent(table)}`;
  const E = qIdent(emailCol);
  const D = qIdent(dataCol);
  const maiorJanela = Math.max(...janelas);

  const contagens = janelas
    .map((n) => `         count(p.gap) FILTER (WHERE p.gap <= ${n}) AS n_${n}`)
    .join(",\n");

  const elegivel = (n) => `ts + interval '${n} days' <= (SELECT max_ts FROM lim)`;
  const agregados = janelas
    .map(
      (n) =>
        `  count(*) FILTER (WHERE ${elegivel(n)}) AS anc_${n},\n` +
        `  count(*) FILTER (WHERE ${elegivel(n)} AND n_${n} > 0) AS rep_${n},\n` +
        `  COALESCE(sum(n_${n}) FILTER (WHERE ${elegivel(n)}), 0) AS soma_${n}`
    )
    .join(",\n");

  return `
WITH base AS MATERIALIZED (
  SELECT row_number() OVER () AS rid,
         lower(btrim(${E})) AS email,
         ${D}::timestamptz AS ts
  FROM ${alvo}
  WHERE ${E} IS NOT NULL
    AND btrim(${E}) <> ''
    AND ${D} IS NOT NULL
    AND ${D}::timestamptz >= now() - make_interval(days => $1::int)
),
lim AS (SELECT max(ts) AS max_ts FROM base),
pares AS (
  SELECT a.rid, EXTRACT(EPOCH FROM (b.ts - a.ts)) / 86400.0 AS gap
  FROM base a
  JOIN base b
    ON b.email = a.email
   AND b.ts >= a.ts + make_interval(mins => $2::int)
   AND b.ts > a.ts
   AND b.ts <= a.ts + interval '${maiorJanela} days'
),
por_ancora AS (
  SELECT a.rid,
         a.ts,
${contagens}
  FROM base a
  LEFT JOIN pares p ON p.rid = a.rid
  GROUP BY a.rid, a.ts
),
-- Quando acontece a PRÓXIMA compra (a primeira depois da âncora). É isto que
-- mostra quanto do "recomprou" é upsell/order bump da mesma sessão e quanto é
-- gente voltando dias depois. Só âncoras que já completaram a maior janela,
-- para a distribuição não ficar truncada.
proxima AS (
  SELECT p.rid, min(p.gap) AS gap
  FROM pares p
  JOIN base b ON b.rid = p.rid
  WHERE b.ts + interval '${maiorJanela} days' <= (SELECT max_ts FROM lim)
  GROUP BY p.rid
),
dist AS (
  SELECT
    count(*) FILTER (WHERE gap * 1440 < 15) AS d_15min,
    count(*) FILTER (WHERE gap * 1440 >= 15 AND gap * 24 < 1) AS d_1h,
    count(*) FILTER (WHERE gap * 24 >= 1 AND gap * 24 < 6) AS d_6h,
    count(*) FILTER (WHERE gap * 24 >= 6 AND gap < 1) AS d_24h,
    count(*) FILTER (WHERE gap >= 1 AND gap < 7) AS d_7d,
    count(*) FILTER (WHERE gap >= 7 AND gap < 30) AS d_30d,
    count(*) FILTER (WHERE gap >= 30) AS d_mais,
    count(*) AS d_total
  FROM proxima
)
SELECT
  (SELECT max_ts FROM lim) AS max_ts,
  (SELECT count(*) FROM base) AS total_compras,
  (SELECT count(DISTINCT email) FROM base) AS total_emails,
  (SELECT d_15min FROM dist) AS d_15min,
  (SELECT d_1h FROM dist) AS d_1h,
  (SELECT d_6h FROM dist) AS d_6h,
  (SELECT d_24h FROM dist) AS d_24h,
  (SELECT d_7d FROM dist) AS d_7d,
  (SELECT d_30d FROM dist) AS d_30d,
  (SELECT d_mais FROM dist) AS d_mais,
  (SELECT d_total FROM dist) AS d_total,
${agregados}
FROM por_ancora;`;
}

function montaRepeatPayload(row, janelas, lookbackDias, colunas, minGapMin) {
  const n = (v) => (v == null ? 0 : Number(v));
  const distTotal = n(row.d_total);
  const balde = (rotulo, v) => ({
    rotulo,
    n: n(v),
    fatia: distTotal > 0 ? n(v) / distTotal : null,
  });
  return {
    view: REPEAT_VIEW,
    colunas,
    lookbackDias,
    minGapMinutos: minGapMin,
    // Distribuição do intervalo até a PRÓXIMA compra. Os dois primeiros baldes
    // são, quase certamente, upsell/order bump da mesma sessão.
    quandoVoltam: {
      total: distTotal,
      baldes: [
        balde("menos de 15 min", row.d_15min),
        balde("15 min a 1 h", row.d_1h),
        balde("1 h a 6 h", row.d_6h),
        balde("6 h a 24 h", row.d_24h),
        balde("1 a 7 dias", row.d_7d),
        balde("7 a 30 dias", row.d_30d),
        balde("mais de 30 dias", row.d_mais),
      ],
    },
    ultimaCompra: row.max_ts || null,
    totalCompras: n(row.total_compras),
    totalEmails: n(row.total_emails),
    janelas: janelas.map((d) => {
      const ancoras = n(row[`anc_${d}`]);
      const comRecompra = n(row[`rep_${d}`]);
      const soma = n(row[`soma_${d}`]);
      return {
        dias: d,
        ancoras,
        comRecompra,
        // null (não 0) quando a censura não deixou nenhuma âncora elegível:
        // é "não dá para saber ainda", não "ninguém recomprou".
        taxa: ancoras > 0 ? comRecompra / ancoras : null,
        recomprasPorAncora: ancoras > 0 ? soma / ancoras : null,
        // soma a própria âncora, para casar com o "média de compras" da régua
        comprasPorEmail: ancoras > 0 ? 1 + soma / ancoras : null,
      };
    }),
  };
}

async function comCliente(fn) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL não configurada");
  // import dinâmico: sem DATABASE_URL o `pg` nem é carregado, e o resto do
  // dashboard continua de pé se o pacote faltar.
  const { Client } = await import("pg");
  const client = new Client({
    connectionString: url,
    // Neon exige TLS; a URL costuma trazer ?sslmode=require, mas quem colar sem
    // isso não pode receber um erro obscuro de handshake.
    ssl: /sslmode=/.test(url) ? undefined : { rejectUnauthorized: true },
    statement_timeout: 45000,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

async function lerColunas(client, alvo = REPEAT_VIEW) {
  const { schema, table } = splitView(alvo);
  const { rows } = await client.query(
    `SELECT column_name, data_type
       FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = $2
      ORDER BY ordinal_position`,
    [schema, table]
  );
  if (rows.length === 0) {
    throw new Error(
      `a view ${alvo} não existe ou o usuário do DATABASE_URL não enxerga ela. ` +
        `Ajuste REPEAT_VIEW/DB_PAID_VIEW ou dê SELECT para o usuário.`
    );
  }
  return rows;
}

// Nome de gateway do banco -> mesmo rótulo que a UI já usa nas APIs
function rotuloGateway(v) {
  const g = String(v || "").toLowerCase();
  if (g.includes("pushin")) return "PushinPay";
  if (g.includes("woovi") || g.includes("openpix")) return "Woovi";
  if (g.includes("abacate")) return "Abacate";
  if (g.includes("stripe")) return "Stripe";
  if (!g || g === "desconhecido") return "desconhecido";
  return v;
}

// Lê a receita do banco e devolve no MESMO formato das APIs
// ({ amount, date, source }), agrupada por marca.
async function fetchReceitaDoBanco(from, to, nomes, gran = "dia") {
  return comCliente(async (client) => {
    const cols = await lerColunas(client, DB_PAID_VIEW);
    const c = escolheColunasReceita(cols);
    if (!c.data || !c.valor) {
      throw new Error(
        `não achei coluna de ${!c.data ? "data" : "valor"} em ${DB_PAID_VIEW}. ` +
          `Colunas: ${cols.map((x) => x.column_name).join(", ")}. ` +
          `Defina DB_DATE_COL / DB_AMOUNT_COL.`
      );
    }
    const { rows } = await client.query(buildReceitaSql(DB_PAID_VIEW, c, gran), [from, to]);

    // Só existe uma marca ativa (a Verifica Placa foi desligada): tudo vai
    // para ela, com ou sem coluna de marca na view.
    const porMarca = Object.fromEntries(nomes.map((n) => [n, []]));
    const marcasVistas = new Set();
    for (const r of rows) {
      const marcaBruta = r.marca == null ? null : String(r.marca);
      if (marcaBruta) marcasVistas.add(marcaBruta);
      const alvo = nomes[0];
      porMarca[alvo].push({
        amount: num(r.receita) / DB_AMOUNT_DIVISOR,
        count: num(r.transacoes),
        date: String(r.dia),
        source: rotuloGateway(r.gateway),
      });
    }
    return {
      colunas: {
        data: c.data,
        valor: c.valor,
        gateway: c.colGateway || (c.colMetadata ? `${c.colMetadata}->>provider|source` : null),
        marca: c.colMarca,
      },
      separaPorMarca: Boolean(c.colMarca),
      marcasVistas: [...marcasVistas],
      porMarca,
      linhas: rows.length,
    };
  });
}

// Funil criadas x pagas a partir da tabela base. Devolve o mesmo formato do
// `bumpFunnel`: { source, date, created, paid } por marca.
async function fetchFunilDoBanco(from, to, nomes, gran = "dia") {
  return comCliente(async (client) => {
    const cols = await lerColunas(client, DB_TX_TABLE);
    const c = escolheColunasReceita(cols);
    // aqui a data certa é a de CRIAÇÃO, não a de pagamento
    const nomesCols = cols.map((x) => x.column_name);
    const criacao =
      (process.env.DB_TX_DATE_COL && nomesCols.includes(process.env.DB_TX_DATE_COL) && process.env.DB_TX_DATE_COL) ||
      ["createdatbr", "created_at_br", "createdat", "created_at", "data_criacao"]
        .map((pref) => nomesCols.find((n) => n.toLowerCase() === pref))
        .find(Boolean) ||
      c.data;
    if (!criacao || !c.status) {
      throw new Error(
        `não achei coluna de ${!criacao ? "data de criação" : "status"} em ` +
          `${DB_TX_TABLE}. Colunas: ${nomesCols.join(", ")}. ` +
          `Defina DB_TX_DATE_COL / DB_STATUS_COL.`
      );
    }
    const { rows } = await client.query(
      buildFunilSql(DB_TX_TABLE, { ...c, data: criacao }, gran),
      [from, to, DB_PAID_STATUSES, DB_IGNORED_STATUSES]
    );

    const porMarca = Object.fromEntries(nomes.map((n) => [n, []]));
    for (const r of rows) {
      const alvo = nomes[0];
      porMarca[alvo].push({
        source: rotuloGateway(r.gateway),
        date: String(r.dia),
        created: num(r.criadas),
        paid: num(r.pagas),
      });
    }
    return { colunas: { data: criacao, status: c.status }, porMarca, linhas: rows.length };
  });
}

// Números agregados de um período, só para comparar — sem série diária, sem
// gráfico. Só existe no modo `db`: no modo `api` isso dobraria a raspagem.
async function resumoDoPeriodo(from, to, nomes) {
  const budget = makeBudget(25000);
  const settle = (p) => p.then((v) => v, () => null);
  const [gads, receita, funil] = await Promise.all([
    settle(fetchGoogleAds(from, to, budget)),
    settle(fetchReceitaDoBanco(from, to, nomes)),
    settle(fetchFunilDoBanco(from, to, nomes)),
  ]);

  const vazio = () => ({
    spend: 0, revenue: 0, transactions: 0, created: 0, convPaid: 0,
  });
  const porMarca = Object.fromEntries(nomes.map((n) => [n, vazio()]));

  for (const r of gads || []) {
    const nome = String(r.account_name || "").trim();
    if (!porMarca[nome]) continue;
    const d = String(r.date).slice(0, 10);
    if (!inRange(d, from, to)) continue;
    porMarca[nome].spend += num(r.spend);
  }
  for (const nome of nomes) {
    for (const t of (receita && receita.porMarca[nome]) || []) {
      if (!inRange(t.date, from, to)) continue;
      porMarca[nome].revenue += t.amount;
      porMarca[nome].transactions += num(t.count) || 1;
    }
    for (const f of (funil && funil.porMarca[nome]) || []) {
      if (!inRange(f.date, from, to)) continue;
      porMarca[nome].created += f.created;
      porMarca[nome].convPaid += f.paid;
    }
  }

  const derivado = (b) => ({
    ...b,
    takeRate: b.revenue - b.spend,
    ticket: b.transactions > 0 ? b.revenue / b.transactions : null,
    cpa: b.transactions > 0 ? b.spend / b.transactions : null,
    roas: b.spend > 0 ? b.revenue / b.spend : null,
    conversion: b.created > 0 ? b.convPaid / b.created : null,
  });

  const total = vazio();
  for (const nome of nomes) {
    total.spend += porMarca[nome].spend;
    total.revenue += porMarca[nome].revenue;
    total.transactions += porMarca[nome].transactions;
    total.created += porMarca[nome].created;
    total.convPaid += porMarca[nome].convPaid;
  }

  return {
    periodo: { from, to },
    porMarca: Object.fromEntries(nomes.map((n) => [n, derivado(porMarca[n])])),
    total: derivado(total),
  };
}

// GET /api/dashboard?debug=fontes — banco x API lado a lado, mesmo período.
// É a conferência que decide se dá para virar a chave REVENUE_SOURCE=db.
async function debugFontes(from, to, nomes) {
  const budget = makeBudget(40000);
  const soma = (txs) =>
    txs
      .filter((t) => inRange(t.date, from, to))
      .reduce(
        (a, t) => ({
          receita: a.receita + t.amount,
          transacoes: a.transacoes + (num(t.count) || 1),
        }),
        { receita: 0, transacoes: 0 }
      );
  const porFonte = (txs) => {
    const m = {};
    for (const t of txs.filter((x) => inRange(x.date, from, to))) {
      const k = t.source || "desconhecido";
      m[k] = m[k] || { receita: 0, transacoes: 0 };
      m[k].receita += t.amount;
      m[k].transacoes += num(t.count) || 1;
    }
    for (const k of Object.keys(m)) m[k].receita = Number(m[k].receita.toFixed(2));
    return m;
  };

  const lixo = [];
  const [banco, funil, abProc, stProc, pxProc] = await Promise.all([
    fetchReceitaDoBanco(from, to, nomes).catch((e) => ({ erro: String(e?.message || e) })),
    fetchFunilDoBanco(from, to, nomes).catch((e) => ({ erro: String(e?.message || e) })),
    fetchAbacateTransactions(process.env.ABACATE_KEY_PROCESSO, from, to, lixo, "Processo", budget).catch(() => []),
    fetchStripeTransactions(process.env.STRIPE_KEY_PROCESSO, from, to, lixo, "Processo", budget).catch(() => []),
    fetchPushinTransactions(process.env.PUSHIN_KEY_PROCESSO, from, to, lixo, "Processo", budget, null, lixo).catch(() => []),
  ]);

  const apiTx = [...abProc, ...stProc, ...pxProc];
  const api = soma(apiTx);
  const bancoTx = banco.erro ? [] : Object.values(banco.porMarca).flat();
  const bd = soma(bancoTx);
  const razao = api.receita > 0 ? bd.receita / api.receita : null;

  return {
    periodo: { from, to },
    banco: banco.erro
      ? { erro: banco.erro }
      : {
          view: DB_PAID_VIEW,
          colunasDetectadas: banco.colunas,
          separaPorMarca: banco.separaPorMarca,
          marcasVistas: banco.marcasVistas,
          totais: { receita: Number(bd.receita.toFixed(2)), transacoes: bd.transacoes },
          porFonte: porFonte(bancoTx),
        },
    funil: funil.erro
      ? { tabela: DB_TX_TABLE, erro: funil.erro }
      : {
          tabela: DB_TX_TABLE,
          colunasDetectadas: funil.colunas,
          statusQueContamComoPago: DB_PAID_STATUSES,
          statusIgnorados: DB_IGNORED_STATUSES,
          criadas: Object.values(funil.porMarca).flat().reduce((a, f) => a + f.created, 0),
          pagas: Object.values(funil.porMarca).flat().reduce((a, f) => a + f.paid, 0),
        },
    api: {
      totais: { receita: Number(api.receita.toFixed(2)), transacoes: api.transacoes },
      porFonte: porFonte(apiTx),
      avisos: lixo.filter((x) => typeof x === "string").slice(0, 8),
    },
    // alertas valem independente de os totais baterem — não podem ficar
    // escondidos dentro do veredito
    alertas: banco.erro
      ? ["o banco não respondeu"]
      : [
          banco.separaPorMarca
            ? null
            : `a view ${DB_PAID_VIEW} não tem coluna de marca: com REVENUE_SOURCE=db ` +
              `o TOTAL fica certo, mas tudo é somado na primeira marca`,
          razao != null && razao > 50 && razao < 200
            ? "valor do banco parece estar em CENTAVOS — defina DB_AMOUNT_DIVISOR=100"
            : null,
          lixo.some((x) => typeof x === "string" && /PARCIAL/.test(x))
            ? "a leitura pela API veio PARCIAL neste período — ela é o lado não confiável da comparação, não o banco"
            : null,
        ].filter(Boolean),
    veredito: banco.erro
      ? "o banco não respondeu — resolva isso antes de virar a chave"
      : razao == null
      ? "a API não trouxe nada para comparar (veja os avisos)"
      : razao > 50 && razao < 200
      ? `o banco está ${razao.toFixed(0)}x a API: o valor está em CENTAVOS. ` +
        `Defina DB_AMOUNT_DIVISOR=100 e rode de novo.`
      : Math.abs(razao - 1) <= 0.02
      ? "batem dentro de 2% — pode virar REVENUE_SOURCE=db" +
        (banco.separaPorMarca ? "" : ". ATENÇÃO: a view não separa marca, tudo cai na primeira")
      : `divergência de ${((razao - 1) * 100).toFixed(1)}% — investigue antes de virar a chave. ` +
        `Lembre que a API pode estar PARCIAL (veja api.avisos): nesse caso o banco maior é o esperado.`,
  };
}

// Busca a receita necessária para o cálculo e devolve o imposto por dia.
// Puxa MAIS do que a janela pedida de propósito: o adicional de IRPJ acumula
// por trimestre e a alíquota do Simples depende dos 12 meses anteriores.
async function fetchImpostos(from, to, nomes) {
  // início do trimestre de `from`
  const [y, m] = from.split("-").map(Number);
  const inicioTrimestre = `${y}-${String(Math.floor((m - 1) / 3) * 3 + 1).padStart(2, "0")}-01`;
  // 12 meses antes, para o RBT12 do Simples
  const inicioRBT = new Date(Date.UTC(y, m - 1 - 12, 1)).toISOString().slice(0, 10);
  const precisaRBT = from < IMPOSTO_CORTE_PRESUMIDO;
  const inicio = precisaRBT && inicioRBT < inicioTrimestre ? inicioRBT : inicioTrimestre;

  const bd = await fetchReceitaDoBanco(inicio, to, nomes, "dia");

  // receita consolidada por dia (imposto é do CNPJ, não da marca)
  const porDia = new Map();
  for (const nome of nomes) {
    for (const t of bd.porMarca[nome] || []) {
      porDia.set(t.date, (porDia.get(t.date) || 0) + t.amount);
    }
  }

  // RBT12: soma móvel dos 12 meses ANTERIORES ao mês de referência
  const porMes = {};
  for (const [dia, valor] of porDia) {
    const mes = dia.slice(0, 7);
    porMes[mes] = (porMes[mes] || 0) + valor;
  }
  const rbt12PorMes = {};
  for (const mes of Object.keys(porMes)) {
    const [my, mm] = mes.split("-").map(Number);
    let soma = 0;
    for (let i = 1; i <= 12; i++) {
      const d = new Date(Date.UTC(my, mm - 1 - i, 1));
      soma += porMes[d.toISOString().slice(0, 7)] || 0;
    }
    rbt12PorMes[mes] = soma;
  }

  const dias = [...porDia.entries()]
    .map(([date, revenue]) => ({ date, revenue }))
    .filter((d) => d.date >= inicioTrimestre)
    .sort((a, b) => (a.date < b.date ? -1 : 1));

  const calculado = calculaImpostos(dias, rbt12PorMes);
  return {
    porDia: Object.fromEntries(
      calculado.filter((c) => inRange(c.date, from, to)).map((c) => [c.date, c])
    ),
    // o que veio antes de `from` só existe para o acumulado do trimestre
    inicioTrimestre,
    rbt12PorMes,
  };
}

// ---------- Dia da semana e feriado na projeção ----------
// Fim de semana e feriado vendem menos. Projetar os dias que faltam (ou montar
// a meta) pela média simples ignora isso. Cada dia ganha um FATOR:
//   fator = índice do dia da semana × (fator de feriado, se for feriado em dia útil)
// 1,00 é um dia útil típico.
const DIAS_INDICE = 56; // 8 semanas: cada dia da semana aparece 8 vezes
const diaDaSemana = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay(); // 0 = domingo
const addDaysISO = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// Feriados nacionais. Os móveis saem da Páscoa. Carnaval e Corpus Christi são
// ponto facultativo, mas o movimento cai igual, então entram.
function pascoa(ano) {
  const a = ano % 19;
  const b = Math.floor(ano / 100);
  const c = ano % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return `${ano}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
}
const FERIADOS_FIXOS = {
  "01-01": "Confraternização Universal",
  "04-21": "Tiradentes",
  "05-01": "Dia do Trabalho",
  "09-07": "Independência",
  "10-12": "Nossa Senhora Aparecida",
  "11-02": "Finados",
  "11-15": "Proclamação da República",
  "11-20": "Consciência Negra",
  "12-25": "Natal",
};
const feriadosCache = new Map();
function feriadosDoAno(ano) {
  if (!feriadosCache.has(ano)) {
    const m = new Map();
    for (const [md, nome] of Object.entries(FERIADOS_FIXOS)) m.set(`${ano}-${md}`, nome);
    const p = pascoa(ano);
    m.set(addDaysISO(p, -48), "Carnaval");
    m.set(addDaysISO(p, -47), "Carnaval");
    m.set(addDaysISO(p, -2), "Sexta-feira Santa");
    m.set(addDaysISO(p, 60), "Corpus Christi");
    feriadosCache.set(ano, m);
  }
  return feriadosCache.get(ano);
}
const nomeDoFeriado = (iso) => feriadosDoAno(Number(iso.slice(0, 4))).get(iso) || null;
// Feriado em sábado ou domingo não muda nada: o dia já é fraco.
const feriadoEmDiaUtil = (iso) => {
  const dow = diaDaSemana(iso);
  return dow !== 0 && dow !== 6 && nomeDoFeriado(iso) != null;
};

const mediana = (lista) => {
  if (!lista.length) return null;
  const o = [...lista].sort((x, y) => x - y);
  const meio = Math.floor(o.length / 2);
  return o.length % 2 ? o[meio] : (o[meio - 1] + o[meio]) / 2;
};

// Sem histórico de feriado na janela, vale este fator. Medido em out–nov/2026:
// três feriados em dia útil renderam 0,95, 0,70 e 0,62 do dia normal.
const FERIADO_FATOR_PADRAO = Math.min(
  1,
  Math.max(0.1, Number(process.env.FERIADO_FATOR) || 0.7)
);

// Índice de cada dia da semana e fator de feriado, medidos no histórico.
// MEDIANA, não média: uma semana de campanha pausada ou um feriado dentro da
// janela não pode puxar o índice daquele dia da semana para baixo.
function medeSazonalidade(porDia, datas) {
  const porDow = Array.from({ length: 7 }, () => []);
  for (const d of datas) {
    if (feriadoEmDiaUtil(d)) continue; // feriado é medido à parte
    porDow[diaDaSemana(d)].push(porDia.get(d) || 0);
  }
  const medianas = porDow.map(mediana);
  // Sem as sete medianas não há índice honesto: tudo vale 1 (média simples).
  if (medianas.some((v) => v == null)) {
    return { indice: Array(7).fill(1), feriado: FERIADO_FATOR_PADRAO, medido: false, feriados: 0 };
  }
  // 1,00 = dia útil típico (segunda a sexta)
  const util = (medianas[1] + medianas[2] + medianas[3] + medianas[4] + medianas[5]) / 5;
  if (!(util > 0)) {
    return { indice: Array(7).fill(1), feriado: FERIADO_FATOR_PADRAO, medido: false, feriados: 0 };
  }
  const indice = medianas.map((v) => v / util);

  // quanto um feriado em dia útil rendeu contra a mediana daquele dia da semana
  const razoes = [];
  for (const d of datas) {
    if (!feriadoEmDiaUtil(d)) continue;
    const base = medianas[diaDaSemana(d)];
    if (base > 0) razoes.push((porDia.get(d) || 0) / base);
  }
  const medidoFeriado = mediana(razoes);
  const feriado =
    medidoFeriado == null ? FERIADO_FATOR_PADRAO : Math.min(1, Math.max(0.1, medidoFeriado));
  return { indice, feriado, medido: true, feriados: razoes.length };
}

const fatorDoDia = (iso, saz) =>
  saz.indice[diaDaSemana(iso)] * (feriadoEmDiaUtil(iso) ? saz.feriado : 1);

// Nível de um dia útil típico implícito numa base: uma base só de dias úteis
// não vira régua para um fim de semana, nem uma base com feriado para dia cheio.
function nivelDaBase(base, campo, saz) {
  const peso = base.reduce((a, x) => a + fatorDoDia(x.date, saz), 0);
  return peso > 0 ? base.reduce((a, x) => a + x[campo], 0) / peso : 0;
}

// ---------- Quando cada parte do imposto vence ----------
// No Lucro Presumido o imposto NÃO é pago de uma vez:
//   mensal     PIS, COFINS e ISS — apurados por mês, pagos no mês seguinte
//              (PIS/COFINS até o dia 25; o ISS no prazo do município)
//   trimestral IRPJ, CSLL e o adicional — apurados por trimestre, pagos até o
//              último dia útil do mês seguinte ao fim do trimestre, ou em até
//              3 quotas mensais
// No Simples (até ago/26) tudo vai numa guia só, o DAS, até o dia 20 do mês
// seguinte. A tela mostra o imposto por competência (o que o período gerou),
// mas separa as partes para o valor trimestral não parecer uma conta do mês.
const ultimoDiaUtil = (ano, mes) => {
  // mes 1..12; ignora feriados
  const d = new Date(Date.UTC(ano, mes, 0));
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};
const mesSeguinte = (iso) => {
  const [a, m] = iso.split("-").map(Number);
  return m === 12 ? [a + 1, 1] : [a, m + 1];
};
export function divideImposto(dias) {
  const out = { mensal: 0, trimestral: 0, simples: 0, meses: {}, trimestres: {} };
  for (const c of dias) {
    if (!c || !(c.imposto > 0)) continue;
    const mes = c.date.slice(0, 7);
    if (c.detalhe) {
      const d = c.detalhe;
      const mensal = d.pis + d.cofins + d.iss;
      const tri = d.irpj + d.csll + d.adicionalIrpj;
      out.mensal += mensal;
      out.trimestral += tri;
      const [am, mm] = mesSeguinte(`${mes}-01`);
      const m = (out.meses[mes] ||= {
        mes,
        valor: 0,
        vencimento: `${am}-${String(mm).padStart(2, "0")}-25`,
      });
      m.valor += mensal;
      const tq = trimestreDe(c.date);
      const ultimoMesTri = Math.floor((Number(c.date.slice(5, 7)) - 1) / 3) * 3 + 3;
      const [at, mt] = mesSeguinte(`${c.date.slice(0, 4)}-${String(ultimoMesTri).padStart(2, "0")}-01`);
      const t = (out.trimestres[tq] ||= { trimestre: tq, valor: 0, vencimento: ultimoDiaUtil(at, mt) });
      t.valor += tri;
    } else {
      out.simples += c.imposto;
    }
  }
  return {
    mensal: out.mensal,
    trimestral: out.trimestral,
    simples: out.simples,
    meses: Object.values(out.meses),
    trimestres: Object.values(out.trimestres),
  };
}

// GET /api/dashboard?fisco=1&dia=AAAA-MM-DD
async function handleFisco(searchParams) {
  const semCache = { "Cache-Control": "no-store" };
  const dia = searchParams.get("dia") || todayISO();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) {
    return NextResponse.json({ erro: "dia inválido" }, { status: 400, headers: semCache });
  }
  if (REVENUE_SOURCE !== "db" || !IMPOSTO_ATIVO) {
    return NextResponse.json(
      { erro: "imposto indisponível: precisa de REVENUE_SOURCE=db e IMPOSTO_ATIVO." },
      { status: 400, headers: semCache }
    );
  }
  try {
    const nomes = [process.env.GADS_ACCOUNT_PROCESSO || "Verifica Processo"];
    // Uma semana para trás: se o dia pedido ainda não tem receita (madrugada),
    // vale a alíquota do último dia que teve.
    const imp = await fetchImpostos(addDaysISO(dia, -7), dia, nomes);
    const comReceita = Object.values(imp.porDia)
      .filter((c) => c.date <= dia && c.revenue > 0)
      .sort((a, b) => (a.date < b.date ? 1 : -1));
    const ref = comReceita[0] || null;
    return NextResponse.json(
      {
        dia,
        taxRate: ref ? ref.imposto / ref.revenue : null,
        baseDaAliquota: ref ? ref.date : null,
        regime: ref ? ref.regime : null,
        fixedCost: custoFixoDoDia(dia),
      },
      { headers: semCache }
    );
  } catch (e) {
    return NextResponse.json(
      { erro: String(e?.message || e) },
      { status: 500, headers: semCache }
    );
  }
}

// GET /api/dashboard?projecao=1
// Projeção do fechamento do mês corrente. O imposto NÃO é extrapolado: ele é
// recalculado sobre a receita projetada, porque o adicional de IRPJ é
// progressivo no trimestre — multiplicar a média diária daria número errado.
async function handleProjecao(searchParams) {
  if (REVENUE_SOURCE !== "db") {
    return NextResponse.json(
      { erro: "a projeção precisa de REVENUE_SOURCE=db." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  const hoje = searchParams.get("hoje") || todayISO();
  const mes = hoje.slice(0, 7);
  const primeiro = `${mes}-01`;
  const ultimoDia = diasNoMes(hoje);
  const fim = `${mes}-${String(ultimoDia).padStart(2, "0")}`;
  const diaHoje = Number(hoje.slice(8, 10));

  const nomes = [
    process.env.GADS_ACCOUNT_PROCESSO || "Verifica Processo",
  ];

  try {
    const budget = makeBudget(35000);
    // trimestre inteiro: o acumulado do adicional precisa vir de antes do mês
    const [y, m] = primeiro.split("-").map(Number);
    const inicioTri = `${y}-${String(Math.floor((m - 1) / 3) * 3 + 1).padStart(2, "0")}-01`;

    // O histórico serve a dois fins: o acumulado do imposto (desde o início do
    // trimestre) e o índice de dia da semana (últimas 8 semanas).
    const inicioIndice = addDaysISO(hoje, -DIAS_INDICE);
    const inicioHist = inicioIndice < inicioTri ? inicioIndice : inicioTri;

    const [gads, bd] = await Promise.all([
      fetchGoogleAds(inicioIndice < primeiro ? inicioIndice : primeiro, hoje, budget).catch(
        () => []
      ),
      fetchReceitaDoBanco(inicioHist, hoje, nomes, "dia"),
    ]);

    const receitaPorDia = new Map();
    for (const nome of nomes) {
      for (const t of bd.porMarca[nome] || []) {
        receitaPorDia.set(t.date, (receitaPorDia.get(t.date) || 0) + t.amount);
      }
    }
    const gastoPorDia = new Map();
    for (const r of gads || []) {
      const d = String(r.date).slice(0, 10);
      gastoPorDia.set(d, (gastoPorDia.get(d) || 0) + num(r.spend));
    }

    const diaStr = (n) => `${mes}-${String(n).padStart(2, "0")}`;
    // Dias COMPLETOS = 1 até ontem. Hoje fica de fora da média: um dia pela
    // metade puxaria o ritmo para baixo e a projeção sairia pessimista.
    const completos = [];
    for (let d = 1; d < diaHoje; d++) {
      completos.push({
        date: diaStr(d),
        revenue: receitaPorDia.get(diaStr(d)) || 0,
        spend: gastoPorDia.get(diaStr(d)) || 0,
      });
    }
    if (completos.length === 0) {
      return NextResponse.json(
        { erro: "ainda não há nenhum dia completo neste mês para projetar." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    // realizado inclui hoje (parcial)
    let realRevenue = 0;
    let realSpend = 0;
    for (let d = 1; d <= diaHoje; d++) {
      realRevenue += receitaPorDia.get(diaStr(d)) || 0;
      realSpend += gastoPorDia.get(diaStr(d)) || 0;
    }

    // dias reais do trimestre ANTES do mês — alimentam o acumulado do adicional
    const diasAnteriores = [...receitaPorDia.entries()]
      .filter(([d]) => d < primeiro && d >= inicioTri)
      .map(([date, revenue]) => ({ date, revenue }))
      .sort((a, b) => (a.date < b.date ? -1 : 1));

    const media = (arr, campo) =>
      arr.length ? arr.reduce((a, x) => a + x[campo], 0) / arr.length : 0;

    // Mês seguinte: mesmo ritmo diário, aplicado a todos os dias dele.
    const [proxAno, proxNum] = m === 12 ? [y + 1, 1] : [y, m + 1];
    const proxMes = `${proxAno}-${String(proxNum).padStart(2, "0")}`;
    const proxDias = diasNoMes(`${proxMes}-01`);

    // Sazonalidade medida nos dias FECHADOS das últimas 8 semanas.
    const datasIndice = [];
    for (let d = inicioIndice; d < hoje; d = addDaysISO(d, 1)) datasIndice.push(d);
    const sazRev = medeSazonalidade(receitaPorDia, datasIndice);
    const sazSpend = medeSazonalidade(gastoPorDia, datasIndice);

    const cenario = (nome, base) => {
      const mRev = media(base, "revenue");
      const mSpend = media(base, "spend");
      // nível de um dia típico; cada dia projetado é esse nível × o índice dele
      const nRev = nivelDaBase(base, "revenue", sazRev);
      const nSpend = nivelDaBase(base, "spend", sazSpend);
      const projeta = (date) => ({
        date,
        revenue: nRev * fatorDoDia(date, sazRev),
        spend: nSpend * fatorDoDia(date, sazSpend),
      });
      const restantes = ultimoDia - diaHoje + 1; // hoje entra como dia projetado
      const somaCompletos = (campo) => completos.reduce((a, x) => a + x[campo], 0);
      const futuros = Array.from({ length: restantes }, (_, i) => projeta(diaStr(diaHoje + i)));
      const somaFuturos = (lista, campo) => lista.reduce((a, x) => a + x[campo], 0);

      const dias = [...diasAnteriores, ...completos, ...futuros];
      const imposto = calculaImpostos(dias, {})
        .filter((c) => c.date >= primeiro && c.date <= fim)
        .reduce((a, c) => a + c.imposto, 0);

      const revenue = somaCompletos("revenue") + somaFuturos(futuros, "revenue");
      const spend = somaCompletos("spend") + somaFuturos(futuros, "spend");
      const fixo = CUSTO_FIXO_MENSAL; // mês fechado paga o mensal cheio

      // O imposto do mês seguinte também é recalculado, na sequência do mês
      // corrente projetado: se os dois estão no mesmo trimestre, o acumulado
      // do adicional de IRPJ continua; se o trimestre vira, ele zera sozinho.
      const diasProx = Array.from({ length: proxDias }, (_, i) =>
        projeta(`${proxMes}-${String(i + 1).padStart(2, "0")}`)
      );
      const impostoProx = calculaImpostos([...dias, ...diasProx], {})
        .filter((c) => c.date.slice(0, 7) === proxMes)
        .reduce((a, c) => a + c.imposto, 0);
      const revProx = somaFuturos(diasProx, "revenue");
      const spendProx = somaFuturos(diasProx, "spend");
      const netProx = revProx - spendProx - impostoProx - fixo;
      const proximo = {
        nome,
        diasNaBase: base.length,
        mediaDiaria: { revenue: mRev, spend: mSpend },
        revenue: revProx,
        spend: spendProx,
        takeRate: revProx - spendProx,
        tax: impostoProx,
        taxRate: revProx > 0 ? impostoProx / revProx : null,
        fixedCost: fixo,
        net: netProx,
        margem: revProx > 0 ? netProx / revProx : null,
        roas: spendProx > 0 ? revProx / spendProx : null,
      };

      return {
        proximo,
        nome,
        diasNaBase: base.length,
        mediaDiaria: { revenue: mRev, spend: mSpend },
        revenue,
        spend,
        takeRate: revenue - spend,
        tax: imposto,
        taxRate: revenue > 0 ? imposto / revenue : null,
        fixedCost: fixo,
        net: revenue - spend - imposto - fixo,
        margem: revenue > 0 ? (revenue - spend - imposto - fixo) / revenue : null,
        roas: spend > 0 ? revenue / spend : null,
      };
    };

    // imposto do realizado, com o mesmo motor
    const impostoReal = calculaImpostos(
      [...diasAnteriores, ...completos, {
        date: diaStr(diaHoje),
        revenue: receitaPorDia.get(diaStr(diaHoje)) || 0,
      }],
      {}
    )
      .filter((c) => c.date >= primeiro && c.date <= hoje)
      .reduce((a, c) => a + c.imposto, 0);
    const fixoReal = CUSTO_FIXO_MENSAL * (diaHoje / ultimoDia);

    // META DO MÊS: o resultado do dia 1 repetido, igual, em todos os dias do
    // mês. É a regra pedida: a meta NÃO desconta fim de semana nem feriado —
    // quem entende esses dias é a projeção do que será vendido. É fixa: não se
    // move com o ritmo.
    const dia1 = completos[0];
    const diasMeta = Array.from({ length: ultimoDia }, (_, i) => ({
      date: diaStr(i + 1),
      revenue: dia1.revenue,
    }));
    const impostoMeta = calculaImpostos([...diasAnteriores, ...diasMeta], {})
      .filter((c) => c.date >= primeiro && c.date <= fim)
      .reduce((a, c) => a + c.imposto, 0);
    const metaRev = dia1.revenue * ultimoDia;
    const metaSpend = dia1.spend * ultimoDia;
    const metaNet = metaRev - metaSpend - impostoMeta - CUSTO_FIXO_MENSAL;
    const feriadosDoMes = diasMeta
      .filter((d) => nomeDoFeriado(d.date))
      .map((d) => ({ date: d.date, nome: nomeDoFeriado(d.date), diaUtil: feriadoEmDiaUtil(d.date) }));
    const meta = {
      base: dia1.date,
      mediaDiaria: { revenue: dia1.revenue, spend: dia1.spend },
      feriados: feriadosDoMes,
      revenue: metaRev,
      spend: metaSpend,
      takeRate: metaRev - metaSpend,
      tax: impostoMeta,
      fixedCost: CUSTO_FIXO_MENSAL,
      net: metaNet,
      roas: metaSpend > 0 ? metaRev / metaSpend : null,
    };

    const cenarios = [
      cenario("ritmo do mês", completos),
      cenario("ritmo dos últimos 7 dias", completos.slice(-7)),
    ];

    return NextResponse.json(
      {
        mes,
        hoje,
        diasDoMes: ultimoDia,
        diasDecorridos: diaHoje,
        custosFixos: CUSTOS_FIXOS,
        custoFixoMensal: CUSTO_FIXO_MENSAL,
        realizado: {
          nome: `realizado (1 a ${diaHoje})`,
          revenue: realRevenue,
          spend: realSpend,
          takeRate: realRevenue - realSpend,
          tax: impostoReal,
          taxRate: realRevenue > 0 ? impostoReal / realRevenue : null,
          fixedCost: fixoReal,
          net: realRevenue - realSpend - impostoReal - fixoReal,
          margem:
            realRevenue > 0
              ? (realRevenue - realSpend - impostoReal - fixoReal) / realRevenue
              : null,
          roas: realSpend > 0 ? realRevenue / realSpend : null,
        },
        meta,
        // índices: 0 = domingo … 6 = sábado; 1,00 é um dia útil típico
        diaDaSemana: {
          dias: datasIndice.length,
          medido: sazRev.medido,
          revenue: sazRev.indice,
          spend: sazSpend.indice,
          feriado: { revenue: sazRev.feriado, spend: sazSpend.feriado, medidos: sazRev.feriados },
        },
        cenarios: cenarios.map(({ proximo, ...c }) => c),
        proximoMes: {
          mes: proxMes,
          dias: proxDias,
          cenarios: cenarios.map((c) => c.proximo),
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (e) {
    return NextResponse.json(
      { erro: String(e?.message || e) },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

// GET /api/dashboard?mensal=1  (&meses=12)
// Tabela mês a mês. Rota separada da principal: é outro recorte de tempo e o
// frontend busca em paralelo, sem segurar a tela.
const mensalCache = new Map();
async function handleMensal(searchParams) {
  if (REVENUE_SOURCE !== "db") {
    return NextResponse.json(
      {
        erro:
          "a tabela mês a mês precisa de REVENUE_SOURCE=db — pelas APIs de " +
          "gateway seriam milhares de páginas por mês.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const meses = Math.min(36, Math.max(1, Number(searchParams.get("meses")) || 12));
  const force = searchParams.get("refresh") === "1";
  const hoje = todayISO();
  const [y, m] = hoje.split("-").map(Number);
  // primeiro dia do mês, `meses-1` meses atrás
  const inicio = new Date(Date.UTC(y, m - 1 - (meses - 1), 1))
    .toISOString()
    .slice(0, 10);

  const chave = `${inicio}:${hoje}`;
  const hit = mensalCache.get(chave);
  if (!force && hit && Date.now() - hit.at < 10 * 60 * 1000) {
    return NextResponse.json({ ...hit.payload, cached: true });
  }

  const nomes = [
    process.env.GADS_ACCOUNT_PROCESSO || "Verifica Processo",
  ];

  try {
    const budget = makeBudget(40000);
    const settle = (p) => p.then((v) => v, () => null);
    const [gads, receita, funil] = await Promise.all([
      settle(fetchGoogleAds(inicio, hoje, budget)),
      fetchReceitaDoBanco(inicio, hoje, nomes, "mes"),
      settle(fetchFunilDoBanco(inicio, hoje, nomes, "mes")),
    ]);

    const porMes = new Map();
    const linha = (mes) => {
      if (!porMes.has(mes)) {
        porMes.set(mes, {
          mes, spend: 0, revenue: 0, transactions: 0, created: 0, convPaid: 0,
        });
      }
      return porMes.get(mes);
    };

    for (const r of gads || []) {
      const mes = String(r.date).slice(0, 7);
      if (mes < inicio.slice(0, 7)) continue;
      linha(mes).spend += num(r.spend);
    }
    for (const nome of nomes) {
      for (const t of receita.porMarca[nome] || []) {
        const l = linha(t.date);
        l.revenue += t.amount;
        l.transactions += num(t.count) || 1;
      }
      for (const f of (funil && funil.porMarca[nome]) || []) {
        const l = linha(f.date);
        l.created += f.created;
        l.convPaid += f.paid;
      }
    }

    // imposto do mês = soma do imposto diário (o adicional é trimestral, então
    // não dá para aplicar uma alíquota fixa em cima do total do mês)
    if (IMPOSTO_ATIVO) {
      try {
        const imp = await fetchImpostos(inicio, hoje, nomes);
        for (const c of Object.values(imp.porDia)) {
          const l = porMes.get(c.date.slice(0, 7));
          if (!l) continue;
          l.tax = (l.tax || 0) + c.imposto;
          l.regime = c.regime;
        }
      } catch (e) {
        /* sem imposto na tabela mensal; o resto continua */
      }
    }

    const linhas = [...porMes.values()]
      .sort((a, b) => (a.mes < b.mes ? 1 : -1))
      .map((l) => ({
        ...l,
        takeRate: l.revenue - l.spend,
        ticket: l.transactions > 0 ? l.revenue / l.transactions : null,
        cpa: l.transactions > 0 ? l.spend / l.transactions : null,
        roas: l.spend > 0 ? l.revenue / l.spend : null,
        conversion: l.created > 0 ? l.convPaid / l.created : null,
        tax: l.tax ?? null,
        taxRate: l.tax != null && l.revenue > 0 ? l.tax / l.revenue : null,
        // mês fechado paga o mensal cheio; o mês corrente, a fatia até hoje
        fixedCost:
          CUSTO_FIXO_MENSAL *
          (l.mes === hoje.slice(0, 7)
            ? Number(hoje.slice(8, 10)) / diasNoMes(`${l.mes}-01`)
            : 1),
        net:
          l.tax != null
            ? l.revenue -
              l.spend -
              l.tax -
              CUSTO_FIXO_MENSAL *
                (l.mes === hoje.slice(0, 7)
                  ? Number(hoje.slice(8, 10)) / diasNoMes(`${l.mes}-01`)
                  : 1)
            : null,
      }));

    const payload = {
      de: inicio,
      ate: hoje,
      // o mês corrente está incompleto — dizer isso evita ler queda onde não há
      mesIncompleto: hoje.slice(0, 7),
      custosFixos: CUSTOS_FIXOS,
      semFunil: !funil,
      linhas,
    };
    mensalCache.set(chave, { at: Date.now(), payload });
    return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json(
      { erro: String(e?.message || e) },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

// GET /api/dashboard?repeat=1  (&dias=730, &debug=1, &refresh=1)
async function handleRepeat(searchParams) {
  const debug = searchParams.get("debug") === "1";
  const lookback = Math.max(1, Number(searchParams.get("dias")) || REPEAT_LOOKBACK_DIAS);
  // ?minGap=60 ignora recompras em menos de 60 min (upsell da mesma sessão)
  const minGapParam = searchParams.get("minGap");
  const minGap = Math.max(
    0,
    minGapParam != null ? Number(minGapParam) || 0 : REPEAT_MIN_GAP_MIN
  );
  const force = searchParams.get("refresh") === "1";

  const chave = `${lookback}:${minGap}`;
  const hit = repeatCache.get(chave);
  if (!debug && !force && hit && Date.now() - hit.at < REPEAT_CACHE_TTL_MS) {
    return NextResponse.json({ ...hit.payload, cached: true });
  }

  try {
    const payload = await comCliente(async (client) => {
      const cols = await lerColunas(client);
      const { email, data, temporais } = escolheColunas(cols);

      if (debug) {
        return {
          view: REPEAT_VIEW,
          colunasDaView: cols.map((c) => `${c.column_name} (${c.data_type})`),
          colunasDetectadas: { email, data },
          colunasDeDataDisponiveis: temporais,
          comoForcar: "REPEAT_EMAIL_COL / REPEAT_DATE_COL nas variáveis de ambiente",
          janelas: REPEAT_JANELAS,
          sqlQueSeriaExecutado:
            email && data
              ? buildRepeatSql(REPEAT_JANELAS, REPEAT_VIEW, email, data)
              : null,
        };
      }

      if (!email || !data) {
        throw new Error(
          `não achei coluna de ${!email ? "e-mail" : "data"} em ${REPEAT_VIEW}. ` +
            `Colunas: ${cols.map((c) => c.column_name).join(", ")}. ` +
            `Defina REPEAT_EMAIL_COL / REPEAT_DATE_COL.`
        );
      }

      const { rows } = await client.query(
        buildRepeatSql(REPEAT_JANELAS, REPEAT_VIEW, email, data),
        [lookback, minGap]
      );
      return montaRepeatPayload(
        rows[0] || {},
        REPEAT_JANELAS,
        lookback,
        { email, data },
        minGap
      );
    });

    if (!debug) repeatCache.set(chave, { at: Date.now(), payload });
    return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json(
      { erro: String(e?.message || e) },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

async function gerar(request) {
  const { searchParams } = new URL(request.url);
  const from = searchParams.get("from") || firstOfMonthISO();
  const to = searchParams.get("to") || todayISO();
  const force = searchParams.get("refresh") === "1";

  // /api/dashboard?repeat=1 — recompra por e-mail, lida do Postgres
  if (searchParams.get("repeat") === "1") return handleRepeat(searchParams);

  // /api/dashboard?mensal=1 — tabela mês a mês
  if (searchParams.get("mensal") === "1") return handleMensal(searchParams);

  // /api/dashboard?fisco=1&dia=AAAA-MM-DD — só a alíquota efetiva e o custo
  // fixo de um dia. Uma consulta ao banco, nenhuma chamada ao Google Ads: é o
  // que a tabela hora a hora precisa, sem esperar a rota inteira.
  if (searchParams.get("fisco") === "1") return handleFisco(searchParams);

  // /api/dashboard?projecao=1 — fechamento projetado do mês corrente
  if (searchParams.get("projecao") === "1") return handleProjecao(searchParams);

  // /api/dashboard?debug=fontes — banco x API, para decidir a migração
  if (searchParams.get("debug") === "fontes") {
    const nomes = [
      process.env.GADS_ACCOUNT_PROCESSO || "Verifica Processo",
    ];
    try {
      return NextResponse.json(await debugFontes(from, to, nomes), {
        headers: { "Cache-Control": "no-store" },
      });
    } catch (e) {
      return NextResponse.json(
        { erro: String(e?.message || e) },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }
  }

  // /api/dashboard?debug=pushin — diagnóstico, não devolve dado de venda
  if (searchParams.get("debug") === "pushin") {
    const dbg = makeBudget(20000);
    const run = (k) =>
      k
        ? debugPushin(k, from, to, dbg).catch((e) => ({ erro: String(e?.message || e) }))
        : Promise.resolve({ erro: "chave não configurada" });
    const proc = await run(process.env.PUSHIN_KEY_PROCESSO);
    return NextResponse.json(
      { Processo: proc },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const cacheKey = `${from}:${to}`;
  const hit = memCache.get(cacheKey);
  if (!force && hit && Date.now() - hit.at < CACHE_TTL_MS && hit.payload.errors.length === 0) {
    return NextResponse.json(
      { ...hit.payload, cached: true },
      { headers: { "Cache-Control": "s-maxage=120, stale-while-revalidate=120" } }
    );
  }

  const nameProcesso = process.env.GADS_ACCOUNT_PROCESSO || "Verifica Processo";

  const errors = [];
  const warnings = [];
  // Diagnóstico ≠ falha. Nota não deixa o payload "incompleto" nem pinta o
  // banner vermelho — senão ele fica sempre aceso e você para de olhar.
  const notas = [];
  let gadsRows = [];
  let txProcesso = [];

  const budget = makeBudget(BUDGET_MS);

  // Funil por marca: Map 'fonte|data' -> { source, date, created, paid }.
  // Cada fetcher registra aqui o que já viu, sem chamada extra a API nenhuma.
  const funnelProcesso = new Map();

  const settle = (p) =>
    p.then(
      (value) => ({ status: "fulfilled", value }),
      (reason) => ({ status: "rejected", reason })
    );

  // Com REVENUE_SOURCE=db o dashboard NÃO chama gateway nenhum: uma query
  // substitui as centenas de chamadas paginadas (e o 401 do Abacate junto).
  const usandoBanco = REVENUE_SOURCE === "db";
  const vazio = () => Promise.resolve([]);

  const results = await Promise.all([
    settle(fetchGoogleAds(from, to, budget)),
    settle(
      usandoBanco ? vazio() : fetchAbacateTransactions(
        process.env.ABACATE_KEY_PROCESSO,
        from,
        to,
        warnings,
        "Processo",
        budget,
        funnelProcesso
      )
    ),
    settle(
      usandoBanco ? vazio() : fetchStripeTransactions(
        process.env.STRIPE_KEY_PROCESSO,
        from,
        to,
        warnings,
        "Processo",
        budget,
        funnelProcesso
      )
    ),
    // hora a hora do último dia da janela — no FIM para não deslocar os
    // índices de results usados abaixo
    settle(fetchGoogleAdsHourly(to, budget)),
    settle(
      usandoBanco ? vazio() : fetchPushinTransactions(
        process.env.PUSHIN_KEY_PROCESSO,
        from,
        to,
        warnings,
        "Processo",
        budget,
        funnelProcesso,
        notas
      )
    ),
  ]);

  const label = (r) =>
    r.reason?.name === "TimeoutError"
      ? `demorou mais de ${FETCH_TIMEOUT_MS / 1000}s e foi cancelada`
      : r.reason?.name === "BudgetError"
      ? `não terminou dentro do limite de ${Math.round(BUDGET_MS / 1000)}s da rota`
      : r.reason?.message || String(r.reason);

  if (results[0].status === "fulfilled") gadsRows = results[0].value;
  else errors.push(`Google Ads: ${label(results[0])}`);

  if (results[1].status === "fulfilled") txProcesso = results[1].value;
  else errors.push(`Abacate (Processo): ${label(results[1])}`);

  // Stripe soma às transações da marca. Falha dela é aviso, não erro fatal.
  if (results[2].status === "fulfilled") txProcesso = txProcesso.concat(results[2].value);
  else warnings.push(`Stripe (Processo): ${label(results[2])}`);

  let hourlyRows = [];
  if (results[3].status === "fulfilled") hourlyRows = results[3].value;
  else warnings.push(`Google Ads (hora a hora): ${label(results[3])}`);

  // PushinPay soma às transações da marca, igual à Stripe. Falha é aviso, não
  // erro fatal — o resto do dashboard continua de pé.
  if (results[4].status === "fulfilled") txProcesso = txProcesso.concat(results[4].value);
  else warnings.push(`PushinPay (Processo): ${label(results[4])}`);

  // receita do banco entra aqui, no lugar do que as APIs trariam
  if (usandoBanco) {
    try {
      const bd = await fetchReceitaDoBanco(from, to, [nameProcesso]);
      txProcesso = bd.porMarca[nameProcesso] || [];
      notas.push(
        `Receita e transações vindas do Postgres, não das APIs de gateway ` +
          `(${bd.linhas} linhas agregadas).`
      );
    } catch (e) {
      errors.push(`Banco (receita): ${e?.message || e}`);
    }

    // funil criadas x pagas: a view de pagas não tem as não pagas, então vem
    // da tabela base. Falha aqui não derruba a receita — só apaga a conversão.
    try {
      const fn = await fetchFunilDoBanco(from, to, [nameProcesso]);
      funnelProcesso.clear();
      for (const f of fn.porMarca[nameProcesso] || []) {
        funnelProcesso.set(`${f.source}|${f.date}`, f);
      }
    } catch (e) {
      warnings.push(
        `Banco (funil criadas x pagas): ${e?.message || e} — a conversão fica ` +
          `sem dados; receita e transações não são afetadas.`
      );
    }
  }

  const brands = [
    buildBrand(nameProcesso, gadsRows, txProcesso, [...funnelProcesso.values()], from, to),
  ];

  // total consolidado
  const merged = {};
  const mergedSources = {};
  for (const br of brands) {
    for (const s of br.sources || []) {
      if (!mergedSources[s.source])
        mergedSources[s.source] = {
          source: s.source,
          revenue: 0,
          transactions: 0,
          created: 0,
          convPaid: 0,
        };
      mergedSources[s.source].revenue += s.revenue;
      mergedSources[s.source].transactions += s.transactions;
      mergedSources[s.source].created += s.created || 0;
      mergedSources[s.source].convPaid += s.convPaid || 0;
    }
    for (const p of br.series) {
      if (!merged[p.date])
        merged[p.date] = {
          date: p.date,
          spend: 0,
          revenue: 0,
          transactions: 0,
          created: 0,
          convPaid: 0,
        };
      merged[p.date].spend += p.spend;
      merged[p.date].revenue += p.revenue;
      merged[p.date].transactions += p.transactions;
      merged[p.date].created += p.created || 0;
      merged[p.date].convPaid += p.convPaid || 0;
    }
  }
  const totalSpend = brands.reduce((a, b) => a + b.spend, 0);
  const totalRevenue = brands.reduce((a, b) => a + b.revenue, 0);
  const totalTx = brands.reduce((a, b) => a + b.transactions, 0);
  const totalGadsConv = brands.reduce((a, b) => a + (b.gadsConversions || 0), 0);
  const totalGadsValue = brands.reduce((a, b) => a + (b.gadsConvValue || 0), 0);
  const totalCreated = brands.reduce((a, b) => a + (b.created || 0), 0);
  const totalConvPaid = brands.reduce((a, b) => a + (b.convPaid || 0), 0);

  const total = {
    name: "Total",
    spend: totalSpend,
    revenue: totalRevenue,
    transactions: totalTx,
    created: totalCreated,
    convPaid: totalConvPaid,
    conversion: totalCreated > 0 ? totalConvPaid / totalCreated : null,
    cpa: totalTx > 0 ? totalSpend / totalTx : null,
    roas: totalSpend > 0 ? totalRevenue / totalSpend : null,
    ticket: totalTx > 0 ? totalRevenue / totalTx : null,
    gadsConversions: totalGadsConv,
    gadsConvValue: totalGadsValue,
    series: Object.values(merged).sort((a, b) => (a.date < b.date ? -1 : 1)),
    sources: Object.values(mergedSources).sort((a, b) => b.revenue - a.revenue),
  };

  // impostos: só no modo db (precisa varrer trimestre e 12 meses de histórico)
  if (usandoBanco && IMPOSTO_ATIVO) {
    try {
      const imp = await fetchImpostos(from, to, [nameProcesso]);
      const regimes = new Set();
      let totalImposto = 0;
      for (const p of total.series) {
        const i = imp.porDia[p.date];
        p.tax = i ? i.imposto : 0;
        p.net = p.revenue - p.spend - p.tax;
        if (i) regimes.add(i.regime);
        totalImposto += p.tax;
      }
      // custos fixos, rateados por dia
      let totalFixo = 0;
      for (const p of total.series) {
        p.fixedCost = custoFixoDoDia(p.date);
        p.net = p.revenue - p.spend - p.tax - p.fixedCost;
        totalFixo += p.fixedCost;
      }

      total.tax = totalImposto;
      total.fixedCost = totalFixo;
      total.net = total.revenue - total.spend - totalImposto - totalFixo;
      total.taxRate = total.revenue > 0 ? totalImposto / total.revenue : null;
      total.regimes = [...regimes];
      total.custosFixos = CUSTOS_FIXOS;
      total.taxDetalhe = divideImposto(total.series.map((p) => imp.porDia[p.date]));

      // Rateio para as marcas, proporcional à receita DO DIA. O cálculo é
      // consolidado porque o adicional de IRPJ (e, até ago/26, a faixa do
      // Simples) é progressivo sobre o CNPJ inteiro; só a divisão é proporcional.
      const porDiaTotal = Object.fromEntries(total.series.map((p) => [p.date, p]));
      for (const br of brands) {
        let impostoMarca = 0;
        let fixoMarca = 0;
        for (const p of br.series) {
          const t = porDiaTotal[p.date];
          const fatia =
            t && t.revenue > 0 ? p.revenue / t.revenue : 1 / brands.length;
          p.tax = t ? t.tax * fatia : 0;
          p.fixedCost = t ? t.fixedCost * fatia : 0;
          p.net = p.revenue - p.spend - p.tax - p.fixedCost;
          impostoMarca += p.tax;
          fixoMarca += p.fixedCost;
        }
        br.tax = impostoMarca;
        br.fixedCost = fixoMarca;
        br.net = br.revenue - br.spend - impostoMarca - fixoMarca;
        br.taxRate = br.revenue > 0 ? impostoMarca / br.revenue : null;
        br.regimes = [...regimes];
        br.taxRateado = true;
        br.custosFixos = CUSTOS_FIXOS;
      }

      const pct = (v) => `${(v * 100).toFixed(2).replace(".", ",").replace(/,?0+$/, "")}%`;
      const temSimples = [...regimes].some((r) => /Simples/.test(r));
      const corteBR = IMPOSTO_CORTE_PRESUMIDO.split("-").reverse().join("/");
      notas.push(
        `Imposto no Lucro Presumido (serviços), sobre o faturamento do CNPJ inteiro: ` +
          `PIS ${pct(LP.pis)}, COFINS ${pct(LP.cofins)} e ISS ${pct(LP.iss)} sobre a receita; ` +
          `IRPJ ${pct(LP.irpj)} e CSLL ${pct(LP.csll)} sobre a base presumida de ${pct(LP.presuncao)} da receita; ` +
          `e o adicional de ${pct(LP.adicional)} do IRPJ sobre a parte da base que passa de ` +
          `${fmtBRL(LP.limiteMensal)} por mês do trimestre.` +
          (temSimples
            ? ` Os dias antes de ${corteBR} usam o Simples Nacional (Anexo V), regime da empresa até então.`
            : "") +
          (CUSTO_FIXO_MENSAL > 0
            ? ` Custos fixos: ${CUSTOS_FIXOS.map((c) => `${c.nome} ${fmtBRL(c.valorMensal)}`).join(" + ")} = ${fmtBRL(CUSTO_FIXO_MENSAL)}/mês, divididos pelos dias do mês.`
            : "")
      );
    } catch (e) {
      warnings.push(`Impostos: ${e?.message || e} — cards de imposto ficam sem dados.`);
    }
  }

  // comparativo com o mesmo período do mês anterior
  let anterior = null;
  if (usandoBanco && searchParams.get("comparar") !== "0") {
    const fromAnt = mesAnterior(from);
    const toAnt = mesAnterior(to);
    try {
      const r = await resumoDoPeriodo(fromAnt, toAnt, [nameProcesso]);
      anterior = r;
      total.anterior = r.total;
      brands[0].anterior = r.porMarca[nameProcesso];
    } catch (e) {
      notas.push(`Comparativo com ${fromAnt}..${toAnt} indisponível: ${e?.message || e}`);
    }
  } else if (!usandoBanco) {
    notas.push(
      "Comparativo com o mês anterior só existe no modo REVENUE_SOURCE=db — " +
        "no modo api ele dobraria a raspagem das páginas."
    );
  }

  const payload = {
    period: { from, to },
    previousPeriod: anterior ? anterior.periodo : null,
    updatedAt: new Date().toISOString(),
    total,
    brands,
    hourly: { day: to, rows: hourlyRows },
    errors: [...errors, ...warnings],
    notes: notas,
  };

  const complete = errors.length === 0 && warnings.length === 0;

  if (complete) {
    memCache.set(cacheKey, { at: Date.now(), payload });
    lastGood.set(cacheKey, payload);
    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": force
          ? "no-store"
          : "s-maxage=120, stale-while-revalidate=120",
      },
    });
  }

  const good = lastGood.get(cacheKey);
  if (good) {
    const hora = new Date(good.updatedAt).toLocaleTimeString("pt-BR", {
      timeZone: TZ,
      hour: "2-digit",
      minute: "2-digit",
    });
    return NextResponse.json(
      {
        ...good,
        stale: true,
        errors: [
          `Fontes instáveis agora — mostrando os últimos dados completos (${hora}).`,
          ...payload.errors,
        ],
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json(payload, {
    headers: { "Cache-Control": "no-store" },
  });
}

// Cache curto e uma consulta só por período: ver app/lib/cacheRota.js.
export const GET = comCache(gerar);
