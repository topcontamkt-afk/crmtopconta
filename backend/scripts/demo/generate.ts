/**
 * Gerador de DADOS FICTÍCIOS para apresentação do CRM TopConta. Nada aqui é real: nomes são combinações
 * aleatórias, CPFs são sorteados (passam no dígito verificador, mas não foram emitidos para ninguém de
 * propósito), telefones usam uma faixa que não é alocada (9 00xx-xxxx) e lojistas são inventados.
 *
 * Saída (pasta `backend/demo-data/`, trocável com --out):
 *   clientes_demo.csv   formato "Cartões e contas" (SaldoCartao)     → Importações → Cartões e contas
 *   compras_demo_parteN.csv  formato "Compras" (extrato do cartão)    → Importações → Compras (uma parte por vez:
 *                       a API aceita 20 requisições de importação por 10 min e cada 400 linhas é uma requisição)
 *   demo_pacote.json    campanhas, resultados, ciclos, histórico      → `npm run demo:carregar`
 *
 * A história é coerente de ponta a ponta: o extrato (compras) é gerado a partir do ciclo de cada cidade
 * (limite renova na abertura e o uso se concentra nos primeiros dias), as campanhas são enviadas logo
 * depois da abertura e quem recebeu usa mais do que o grupo de controle — o relatório de resultado do
 * sistema calcula tudo isso do extrato, nada é "pintado" à mão.
 *
 * Determinístico: a mesma --semente e o mesmo --fim geram os mesmos arquivos.
 *   npx ts-node scripts/demo/generate.ts [--clientes 2000] [--fim AAAA-MM-DD] [--semente 20260601] [--out demo-data]
 */
import fs from "fs";
import path from "path";
import { classificarEtapa } from "../../src/services/etapaUso";
import { computeRealHealth } from "../../src/services/health";
import { computeUsage } from "../../src/services/usage";

/* ───────────────────────────── argumentos ───────────────────────────── */

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const N_CLIENTES = Number(arg("clientes", "2000"));
const SEMENTE = Number(arg("semente", "20260601"));
const OUT = path.resolve(process.cwd(), arg("out", "demo-data"));

/* ───────────────────────────── aleatório e datas ───────────────────────────── */

function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(SEMENTE);
const int = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
const uni = (a: number, b: number) => a + rand() * (b - a);
const chance = (p: number) => rand() < p;
const pick = <T>(arr: T[]): T => arr[Math.floor(rand() * arr.length)];
function weighted<T>(items: [T, number][]): T {
  const total = items.reduce((a, [, w]) => a + w, 0);
  let r = rand() * total;
  for (const [v, w] of items) {
    r -= w;
    if (r <= 0) return v;
  }
  return items[items.length - 1][0];
}
function normal(mean: number, sd: number) {
  const u = Math.max(rand(), 1e-9);
  const v = rand();
  return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
const round2 = (n: number) => Math.round(n * 100) / 100;

const H = 3_600_000;
const DAY = 86_400_000;
/** dia civil de Brasília de um instante, como número de dias desde 1970 */
const dayOf = (t: number) => Math.floor((t - 3 * H) / DAY);
/** 00:00 de Brasília do dia `d` */
const startOf = (d: number) => d * DAY + 3 * H;
const idxOf = (y: number, m: number, d: number) => Math.round(Date.UTC(y, m, d) / DAY);
const iso = (d: number) => new Date(d * DAY).toISOString().slice(0, 10);
const ymdOf = (d: number) => {
  const x = new Date(d * DAY);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate() };
};
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
const br = (t: number) => {
  // "15/06/2026 11:41:05" em horário de Brasília
  const x = new Date(t - 3 * H);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(x.getUTCDate())}/${p(x.getUTCMonth() + 1)}/${x.getUTCFullYear()} ${p(x.getUTCHours())}:${p(x.getUTCMinutes())}:${p(x.getUTCSeconds())}`;
};

const todayBrt = dayOf(Date.now());
const fimArg = arg("fim", "");
const END = fimArg ? Math.round(Date.parse(`${fimArg}T00:00:00Z`) / DAY) : todayBrt; // "hoje" da apresentação
const LAST_EVENT_DAY = END - 1; // o extrato vai até ontem (a regra de frescor aceita até 3 dias)
const START = END - 150; // início do extrato

/* ───────────────────────────── cidades, convênios e nomes ───────────────────────────── */

interface Cidade {
  nome: string;
  ddd: string;
  dia: number; // dia de abertura do ciclo (limite renova)
  peso: number;
}
// Dias de abertura iguais aos que a TopConta cadastrou em /ciclos.
const CIDADES: Cidade[] = [
  { nome: "Lagarto", ddd: "79", dia: 15, peso: 22 },
  { nome: "Natal", ddd: "84", dia: 6, peso: 20 },
  { nome: "Itabaianinha", ddd: "79", dia: 15, peso: 12 },
  { nome: "Boquim", ddd: "79", dia: 15, peso: 10 },
  { nome: "Itaporanga d'Ajuda", ddd: "79", dia: 10, peso: 9 },
  { nome: "Nossa Senhora da Glória", ddd: "79", dia: 10, peso: 9 },
  { nome: "Carmópolis", ddd: "79", dia: 7, peso: 8 },
  { nome: "Luziânia", ddd: "61", dia: 15, peso: 10 },
];

const ORGAOS: [string, number, string[]][] = [
  ["Prefeitura Municipal de", 52, ["Secretaria de Administração", "Gabinete do Prefeito", "Secretaria de Obras", "Secretaria de Assistência Social", "Setor de Tributos", "Secretaria de Agricultura"]],
  ["Secretaria Municipal de Educação de", 28, ["Escola Municipal Centro", "Escola Municipal Nova Esperança", "Creche Municipal Pequeno Passo", "Escola Municipal Rui Barbosa", "Coordenação Pedagógica"]],
  ["Fundo Municipal de Saúde de", 15, ["UBS Centro", "UBS Bairro Novo", "Hospital Municipal", "Vigilância Sanitária", "UBS Povoado"]],
  ["Câmara Municipal de", 5, ["Gabinete de Vereador", "Secretaria da Câmara"]],
];
const VINCULOS: [string, number][] = [
  ["Efetivo", 52],
  ["Contratado", 22],
  ["Comissionado", 10],
  ["Aposentado", 12],
  ["Pensionista", 4],
];
const FEM = ["Maria", "Ana", "Francisca", "Antônia", "Adriana", "Juliana", "Márcia", "Fernanda", "Patrícia", "Aline", "Sandra", "Camila", "Rosimeire", "Luciana", "Jéssica", "Simone", "Cláudia", "Vanessa", "Tatiane", "Raquel", "Eliane", "Josefa", "Edna", "Cristiane", "Rosângela", "Elaine", "Viviane", "Mônica", "Solange", "Gisele", "Daniele", "Lucimara", "Valdirene", "Sueli", "Ivone", "Luzia", "Marta", "Joana", "Carla", "Débora", "Kátia", "Neide", "Rita", "Lúcia", "Alessandra", "Ivani", "Larissa", "Beatriz", "Rafaela", "Mirian"];
const MASC = ["José", "João", "Antônio", "Francisco", "Carlos", "Paulo", "Pedro", "Lucas", "Luiz", "Marcos", "Rafael", "Daniel", "Marcelo", "Bruno", "Eduardo", "Felipe", "Rodrigo", "Manoel", "Sebastião", "Roberto", "Fábio", "Jorge", "Alexandre", "Anderson", "Cláudio", "Edson", "Gilberto", "Leandro", "Mário", "Nelson", "Ronaldo", "Sérgio", "Tiago", "Vagner", "Wellington", "Raimundo", "Valdemir", "Josué", "Givaldo", "Ivan", "Jailson", "Evandro", "Reginaldo", "Adilson", "Gilson", "Cícero", "Davi", "Humberto", "Ícaro", "Moisés"];
const SOBRENOMES = ["Silva", "Santos", "Oliveira", "Souza", "Lima", "Pereira", "Costa", "Ferreira", "Rodrigues", "Almeida", "Nascimento", "Carvalho", "Araújo", "Ribeiro", "Gomes", "Martins", "Barbosa", "Rocha", "Dias", "Moreira", "Cardoso", "Teixeira", "Mendes", "Freitas", "Barros", "Cavalcante", "Monteiro", "Nunes", "Correia", "Vieira", "Andrade", "Campos", "Batista", "Melo", "Fonseca", "Pinto", "Machado", "Azevedo", "Santana", "Lopes", "Siqueira", "Brito", "Leite", "Matos", "Prado", "Reis", "Tavares", "Xavier", "Guimarães", "Peixoto"];

/* ───────────────────────────── lojistas (inventados) ───────────────────────────── */

type Cat = "SUPERMERCADO" | "POSTO" | "FARMACIA" | "ACOUGUE" | "PADARIA" | "VESTUARIO" | "CONSTRUCAO" | "PAPELARIA" | "AUTOPECAS" | "ACADEMIA" | "GAS_AGUA";
const CAT_INFO: Record<Cat, { peso: number; min: number; max: number; nomes: string[] }> = {
  SUPERMERCADO: { peso: 32, min: 60, max: 320, nomes: ["Supermercado Preço Bom", "Supermercado Estrela do Sul", "Mercadinho Família", "Supermercado Bom Jesus", "Mercantil Nova Era", "Supermercado Economia", "Mercadinho do Povo", "Supermercado Central", "Atacarejo Sergipano"] },
  POSTO: { peso: 18, min: 50, max: 200, nomes: ["Posto Ipiranguinha", "Auto Posto Beira Rio", "Posto Rota 101", "Posto Nova Esperança", "Auto Posto Central", "Posto Sol Nascente"] },
  FARMACIA: { peso: 14, min: 25, max: 180, nomes: ["Drogaria Saúde Mais", "Farmácia Popular do Bairro", "Drogaria Vida", "Farmácia Bem Estar", "Drogaria Nova Fórmula"] },
  ACOUGUE: { peso: 7, min: 40, max: 150, nomes: ["Açougue Boi de Ouro", "Casa de Carnes Sertão", "Açougue do Zé", "Carnes e Frios Real"] },
  PADARIA: { peso: 7, min: 15, max: 60, nomes: ["Padaria Pão Quente", "Padaria e Confeitaria Doce Vida", "Padaria Trigo Bom", "Padaria Aroma"] },
  VESTUARIO: { peso: 8, min: 80, max: 350, nomes: ["Moda Fashion Center", "Boutique Elegance", "Confecções Primavera", "Calçados Passo Firme", "Moda Jovem"] },
  CONSTRUCAO: { peso: 4, min: 100, max: 400, nomes: ["Material de Construção Alicerce", "Ferragens Nova Obra", "Casa do Construtor"] },
  PAPELARIA: { peso: 3, min: 20, max: 120, nomes: ["Papelaria Criativa", "Papelaria e Armarinho Aprender"] },
  AUTOPECAS: { peso: 4, min: 60, max: 300, nomes: ["Autopeças Motor Forte", "Moto Peças Veloz", "Oficina e Peças Roda Viva"] },
  ACADEMIA: { peso: 1.5, min: 70, max: 130, nomes: ["Academia Corpo em Forma", "Academia Fitness Mais"] },
  GAS_AGUA: { peso: 1.5, min: 90, max: 140, nomes: ["Gás e Água Disque Já", "Natural Gás Distribuidora"] },
};
interface Lojista {
  nome: string;
  cat: Cat;
  cidade: string;
  peso: number;
}
const LOJISTAS: Lojista[] = [];
for (const c of CIDADES) {
  for (const [cat, info] of Object.entries(CAT_INFO) as [Cat, (typeof CAT_INFO)[Cat]][]) {
    // cidade maior tem mais lojistas por categoria
    const qtd = Math.max(1, Math.round((c.peso / 22) * (cat === "SUPERMERCADO" || cat === "POSTO" || cat === "FARMACIA" ? 4 : 2)));
    const nomes = [...info.nomes].sort(() => rand() - 0.5).slice(0, qtd);
    nomes.forEach((nome, i) => LOJISTAS.push({ nome, cat, cidade: c.nome, peso: info.peso / (i + 1) }));
  }
}
// O mesmo nome de lojista em cidades diferentes viraria um único Merchant no sistema (chave = nome): para a tela
// de Comércio ficar coerente por cidade, cada lojista leva a cidade no nome fantasia.
for (const l of LOJISTAS) l.nome = `${l.nome} - ${l.cidade}`;

/* ───────────────────────────── documentos e telefones ───────────────────────────── */

const usedDocs = new Set<string>();
function gerarCpf(): string {
  for (;;) {
    const d = Array.from({ length: 9 }, () => int(0, 9));
    if (d.every((x) => x === d[0])) continue;
    const dv = (arr: number[]) => {
      const f = arr.length + 1;
      const s = arr.reduce((acc, n, i) => acc + n * (f - i), 0);
      const r = (s * 10) % 11;
      return r === 10 ? 0 : r;
    };
    const d1 = dv(d);
    const d2 = dv([...d, d1]);
    const cpf = [...d, d1, d2].join("");
    if (!usedDocs.has(cpf)) {
      usedDocs.add(cpf);
      return cpf;
    }
  }
}
const usedPhones = new Set<string>();
function gerarTelefone(ddd: string): string {
  for (;;) {
    // 9 00xx-xxxx: faixa que não é alocada a nenhuma operadora, então não cai em número de verdade
    const n = `${ddd}900${String(int(0, 999_999)).padStart(6, "0")}`;
    if (!usedPhones.has(n)) {
      usedPhones.add(n);
      return n;
    }
  }
}

/* ───────────────────────────── clientes ───────────────────────────── */

type Classe = "NUNCA" | "OCASIONAL" | "REGULAR" | "RECORRENTE";
interface Evento {
  t: number;
  tipo: "ANT" | "COMPRA" | "ASS";
  valor: number;
  juros: number;
  lojista?: Lojista;
  id?: number;
}
interface Cliente {
  i: number;
  nome: string;
  cpf: string;
  telefone: string;
  email: string;
  cidade: Cidade;
  empresa: string;
  lotacao: string;
  vinculo: string;
  sexo: "F" | "M";
  nascimento: number;
  remBruta: number;
  remLiq: number;
  limite: number;
  cadastroIdx: number;
  ativacaoIdx: number | null; // null = nunca ativou o cartão
  bloqueadoDesde: number | null;
  optOutIdx: number | null;
  classe: Classe;
  churnIdx: number | null; // para de usar nesse dia
  prefAnt: number; // 0..1 preferência por antecipação (resto é compra)
  favoritos: Lojista[];
  eventos: Evento[];
  cartaoId: string;
}

const pesoCidades: [Cidade, number][] = CIDADES.map((c) => [c, c.peso]);
const clientes: Cliente[] = [];

for (let i = 0; i < N_CLIENTES; i++) {
  const cidade = weighted(pesoCidades);
  const sexo: "F" | "M" = chance(0.64) ? "F" : "M";
  const nome = `${pick(sexo === "F" ? FEM : MASC)} ${pick(SOBRENOMES)} ${pick(SOBRENOMES)}`;
  const [orgao, , lotacoes] = weighted(ORGAOS.map((o) => [o, o[1]] as [(typeof ORGAOS)[number], number]));
  const remLiq = Math.round(Math.min(9000, Math.max(1320, Math.exp(normal(Math.log(2500), 0.42)))) / 10) * 10;
  const limite = Math.min(2000, Math.max(400, Math.round((remLiq * 0.4) / 50) * 50));
  const cadastroIdx = END - Math.floor(rand() * 850) - 5; // base cresce: mais cadastros recentes
  const sorteio = rand();
  let ativacaoIdx: number | null = null;
  let bloqueadoDesde: number | null = null;
  if (sorteio >= 0.07) ativacaoIdx = Math.min(END - 2, cadastroIdx + int(1, 25)); // 7% nunca ativou
  if (ativacaoIdx !== null && chance(0.03)) bloqueadoDesde = Math.max(START + 10, END - int(5, 110));
  const classe: Classe =
    ativacaoIdx === null ? "NUNCA" : weighted<Classe>([["NUNCA", 12], ["OCASIONAL", 36], ["REGULAR", 34], ["RECORRENTE", 18]]);
  let churnIdx: number | null = null;
  if (classe === "OCASIONAL" || classe === "REGULAR") if (chance(0.38)) churnIdx = END - int(12, 140);
  if (classe === "RECORRENTE" && chance(0.07)) churnIdx = END - int(12, 80);
  const nomeSlug = nome.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]+/g, ".");
  clientes.push({
    i,
    nome,
    cpf: gerarCpf(),
    telefone: gerarTelefone(cidade.ddd),
    email: chance(0.5) ? `${nomeSlug}${int(1, 99)}@example.com` : "",
    cidade,
    empresa: `${orgao} ${cidade.nome}`,
    lotacao: pick(lotacoes),
    vinculo: weighted(VINCULOS),
    sexo,
    nascimento: END - int(25 * 365, 63 * 365),
    remBruta: Math.round(remLiq / 0.84 / 10) * 10,
    remLiq,
    limite,
    cadastroIdx,
    ativacaoIdx,
    bloqueadoDesde,
    optOutIdx: ativacaoIdx !== null && chance(0.018) ? END - int(3, 100) : null,
    classe,
    churnIdx,
    prefAnt: weighted([[0.95, 35], [0.05, 20], [0.5, 45]]),
    favoritos: [],
    eventos: [],
    cartaoId: String(7_000_000 + i * 7 + int(0, 6)),
  });
}
for (const c of clientes) {
  const daCidade = LOJISTAS.filter((l) => l.cidade === c.cidade.nome);
  const n = int(2, 4);
  for (let k = 0; k < n; k++) c.favoritos.push(weighted(daCidade.map((l) => [l, l.peso] as [Lojista, number])));
}

/* ───────────────────────────── ciclo (limite renova na abertura) ───────────────────────────── */

function aberturaNoMes(dia: number, y: number, m: number): number {
  return idxOf(y, m, Math.min(dia, daysInMonth(y, m)));
}
/** dia (índice) em que o ciclo vigente em `d` abriu */
function inicioCiclo(dia: number, d: number): number {
  const { y, m } = ymdOf(d);
  const a = aberturaNoMes(dia, y, m);
  if (a <= d) return a;
  return m === 0 ? aberturaNoMes(dia, y - 1, 11) : aberturaNoMes(dia, y, m - 1);
}
function proximaAbertura(dia: number, d: number): number {
  const { y, m } = ymdOf(inicioCiclo(dia, d));
  return m === 11 ? aberturaNoMes(dia, y + 1, 0) : aberturaNoMes(dia, y, m + 1);
}

/** quanto do limite já foi gasto (antecipação + compra) no ciclo vigente até o instante `t` */
function gastoNoCiclo(c: Cliente, t: number): number {
  const ini = startOf(inicioCiclo(c.cidade.dia, dayOf(t)));
  let s = 0;
  for (const e of c.eventos) if (e.tipo !== "ASS" && e.t >= ini && e.t <= t) s += e.valor;
  return s;
}
const saldoEm = (c: Cliente, t: number) => Math.max(0, round2(c.limite - gastoNoCiclo(c, t)));

/* ───────────────────────────── extrato base ───────────────────────────── */

const ASSINATURA = "Assinatura Benefício Convênio";
const DESC_ANT = "Débito Pix Cartão";
const DESC_COMPRA = "Compra à Vista Cartão Top Convênio";

function horaAleatoria(tipo: "ANT" | "COMPRA"): number {
  const h = tipo === "ANT" ? weighted<number>([[9, 3], [10, 4], [11, 4], [12, 3], [14, 4], [16, 4], [18, 3], [20, 2]]) : int(8, 19);
  return h * H + int(0, 59) * 60_000 + int(0, 59) * 1000;
}
function novoEvento(c: Cliente, dia: number, tipo: "ANT" | "COMPRA", opts: { forcaTipo?: boolean } = {}): Evento | null {
  void opts;
  const t = startOf(dia) + horaAleatoria(tipo);
  const restante = c.limite - gastoNoCiclo(c, t);
  if (tipo === "ANT") {
    if (restante < 80) return null;
    const valor = Math.round((restante * uni(0.3, 1)) / 10) * 10;
    if (valor < 50) return null;
    return { t, tipo, valor, juros: round2(valor * uni(0.045, 0.085)) };
  }
  if (restante < 20) return null;
  const loj = pick(c.favoritos.length && chance(0.75) ? c.favoritos : LOJISTAS.filter((l) => l.cidade === c.cidade.nome));
  const info = CAT_INFO[loj.cat];
  const valor = round2(Math.min(restante, uni(info.min, info.max)));
  if (valor < 10) return null;
  return { t, tipo, valor, juros: 0, lojista: loj };
}
function ordenar(c: Cliente) {
  c.eventos.sort((a, b) => a.t - b.t);
}

function offsetUsoNoCiclo(): number {
  const r = rand();
  if (r < 0.55) return int(0, 2); // o uso dispara na abertura
  if (r < 0.8) return int(3, 7);
  return int(8, 26);
}

for (const c of clientes) {
  if (c.ativacaoIdx === null) continue;
  const fim = Math.min(LAST_EVENT_DAY, c.bloqueadoDesde !== null ? c.bloqueadoDesde - 1 : LAST_EVENT_DAY);
  const dia = c.cidade.dia;
  // percorre os ciclos desde o anterior ao início do extrato
  let abertura = inicioCiclo(dia, START);
  while (abertura <= fim) {
    const proxima = proximaAbertura(dia, abertura);
    // mensalidade do benefício (não conta como uso)
    if (abertura >= START && abertura >= c.ativacaoIdx) c.eventos.push({ t: startOf(abertura) + 5 * H + int(0, 59) * 60_000, tipo: "ASS", valor: 14.9, juros: 0 });
    if (c.classe !== "NUNCA") {
      const pCiclo = c.classe === "RECORRENTE" ? 0.97 : c.classe === "REGULAR" ? 0.82 : 0.55;
      if (chance(pCiclo)) {
        const n = c.classe === "RECORRENTE" ? int(2, 4) : c.classe === "REGULAR" ? int(1, 2) : 1;
        for (let k = 0; k < n; k++) {
          const dEv = abertura + Math.min(proxima - abertura - 1, offsetUsoNoCiclo() + (k > 0 ? int(1, 9) : 0));
          if (dEv < START || dEv > fim || dEv < c.ativacaoIdx || (c.churnIdx !== null && dEv >= c.churnIdx)) continue;
          const tipo: "ANT" | "COMPRA" = chance(c.prefAnt) ? "ANT" : "COMPRA";
          const ev = novoEvento(c, dEv, tipo);
          if (ev) c.eventos.push(ev);
          ordenar(c);
        }
      }
    }
    abertura = proxima;
  }
  ordenar(c);
}

/* ───────────────────────────── campanhas ───────────────────────────── */

interface CampanhaDef {
  chave: string;
  nome: string;
  objetivo: string;
  corpo: string;
  categoriaMeta: "MARKETING" | "UTILITY";
  botao: { texto: string; url: string } | null;
  /** abertura-alvo: cidades cujo dia de abertura é `dia`; sendDay = abertura + 1, `mesesAtras` meses antes de END */
  mesesAtras?: number;
  diaEnvio?: number; // alternativa: dia fixo do mês (campanhas que não dependem do ciclo)
  fimMenos?: number; // alternativa: N dias antes do "hoje" da apresentação
  cidades: string[] | "TODAS";
  publico: "CICLO" | "REATIVACAO" | "COMPRADORES" | "ATIVADO_SEM_USO";
  controle: number; // % do público sem mensagem
  efeito: number; // chance extra de usar nos dias seguintes (quem recebeu)
  focoCompra?: boolean;
  filtros: Record<string, unknown>;
  rascunho?: "RASCUNHO" | "AGENDADA";
}

const mesDe = (mesesAtras: number) => {
  const { y, m } = ymdOf(END);
  const total = y * 12 + m - mesesAtras;
  return { y: Math.floor(total / 12), m: total % 12 };
};

const DEFS: CampanhaDef[] = [
  { chave: "natal-ago", nome: "Limite renovado · Natal (agosto)", objetivo: "Avisar que o limite renovou e estimular a antecipação do salário", corpo: "Olá, {{nome}}! Seu limite do cartão TopConta renovou e você tem {{saldo}} disponíveis. Antecipe parte do salário ou use nos parceiros credenciados da sua cidade.", categoriaMeta: "MARKETING", botao: { texto: "Ver meu limite", url: "https://topconta.example.com/limite" }, mesesAtras: 4, cidades: ["Natal"], publico: "CICLO", controle: 15, efeito: 0.5, filtros: { cidade: ["Natal"] } },
  { chave: "lagarto-ago", nome: "Ciclo aberto · Lagarto, Itabaianinha, Boquim e Luziânia (agosto)", objetivo: "Uso do limite logo na abertura do ciclo", corpo: "Olá, {{nome}}! Seu limite TopConta já está disponível: {{saldo}}. Antecipe seu salário ou compre no comércio credenciado de {{cidade}}.", categoriaMeta: "MARKETING", botao: { texto: "Ver meu limite", url: "https://topconta.example.com/limite" }, mesesAtras: 4, cidades: ["Lagarto", "Itabaianinha", "Boquim", "Luziânia"], publico: "CICLO", controle: 10, efeito: 0.18, filtros: { cidade: ["Lagarto", "Itabaianinha", "Boquim", "Luziânia"] } },
  { chave: "itaporanga-set", nome: "Antecipação salarial · Itaporanga e N. S. da Glória (setembro)", objetivo: "Estimular antecipação nas cidades de ciclo no dia 10", corpo: "Olá, {{nome}}! Precisando de um dinheiro extra? Você tem {{saldo}} disponíveis para antecipar do seu salário com o cartão TopConta.", categoriaMeta: "MARKETING", botao: null, mesesAtras: 3, cidades: ["Itaporanga d'Ajuda", "Nossa Senhora da Glória"], publico: "CICLO", controle: 0, efeito: 0.2, filtros: { cidade: ["Itaporanga d'Ajuda", "Nossa Senhora da Glória"] } },
  { chave: "reativacao-out", nome: "Reativação · sem uso há mais de 30 dias", objetivo: "Trazer de volta quem parou de usar o cartão", corpo: "Olá, {{nome}}, sentimos sua falta! Seu cartão TopConta está com {{saldo}} de limite disponível. Que tal usar hoje?", categoriaMeta: "MARKETING", botao: { texto: "Quero usar", url: "https://topconta.example.com/usar" }, mesesAtras: 2, diaEnvio: 20, cidades: "TODAS", publico: "REATIVACAO", controle: 15, efeito: 0.17, filtros: { etapaUso: ["EM_RISCO", "INATIVO"] } },
  { chave: "mercado-out", nome: "Comércio credenciado · supermercado", objetivo: "Estimular compras no comércio credenciado", corpo: "Olá, {{nome}}! Seu cartão TopConta rende mais no supermercado. Use seu limite de {{saldo}} nas compras do mês nos parceiros de {{cidade}}.", categoriaMeta: "MARKETING", botao: { texto: "Ver parceiros", url: "https://topconta.example.com/parceiros" }, mesesAtras: 2, diaEnvio: 28, cidades: "TODAS", publico: "COMPRADORES", controle: 10, efeito: 0.22, focoCompra: true, filtros: { categoriasCompra: ["SUPERMERCADO"], compraNosUltimosDias: 120 } },
  { chave: "natal-nov", nome: "Limite renovado · Natal (novembro)", objetivo: "Avisar que o limite renovou e estimular a antecipação do salário", corpo: "Olá, {{nome}}! Seu limite do cartão TopConta renovou e você tem {{saldo}} disponíveis. Antecipe parte do salário ou use nos parceiros credenciados da sua cidade.", categoriaMeta: "MARKETING", botao: { texto: "Ver meu limite", url: "https://topconta.example.com/limite" }, mesesAtras: 1, cidades: ["Natal"], publico: "CICLO", controle: 15, efeito: 0.5, filtros: { cidade: ["Natal"] } },
  { chave: "lagarto-nov", nome: "Ciclo aberto · Lagarto, Itabaianinha, Boquim e Luziânia (novembro)", objetivo: "Uso do limite logo na abertura do ciclo", corpo: "Olá, {{nome}}! Seu limite TopConta já está disponível: {{saldo}}. Antecipe seu salário ou compre no comércio credenciado de {{cidade}}.", categoriaMeta: "MARKETING", botao: { texto: "Ver meu limite", url: "https://topconta.example.com/limite" }, mesesAtras: 1, cidades: ["Lagarto", "Itabaianinha", "Boquim", "Luziânia"], publico: "CICLO", controle: 10, efeito: 0.2, filtros: { cidade: ["Lagarto", "Itabaianinha", "Boquim", "Luziânia"] } },
  { chave: "primeiro-uso", nome: "Primeiro uso · cartão ativado e ainda sem uso", objetivo: "Levar quem ativou o cartão a fazer a primeira antecipação ou compra", corpo: "Olá, {{nome}}! Seu cartão TopConta está pronto e você tem {{saldo}} de limite. Faça sua primeira antecipação ou compra e veja como é simples.", categoriaMeta: "MARKETING", botao: { texto: "Como usar", url: "https://topconta.example.com/primeiro-uso" }, fimMenos: 9, cidades: "TODAS", publico: "ATIVADO_SEM_USO", controle: 20, efeito: 0.3, filtros: { etapaUso: ["NUNCA_USOU"], statusConta: ["ATIVO"] } },
  { chave: "rascunho-13", nome: "13º salário · planeje o fim de ano", objetivo: "Campanha de fim de ano (rascunho)", corpo: "Olá, {{nome}}! Fim de ano chegando: seu cartão TopConta tem {{saldo}} disponíveis para as compras de dezembro.", categoriaMeta: "MARKETING", botao: null, cidades: "TODAS", publico: "CICLO", controle: 10, efeito: 0, filtros: {}, rascunho: "RASCUNHO" },
  { chave: "agendada-natal", nome: "Limite renovado · Natal (dezembro)", objetivo: "Aviso de ciclo aberto (agendada)", corpo: "Olá, {{nome}}! Seu limite do cartão TopConta renovou e você tem {{saldo}} disponíveis. Antecipe parte do salário ou use nos parceiros credenciados da sua cidade.", categoriaMeta: "MARKETING", botao: { texto: "Ver meu limite", url: "https://topconta.example.com/limite" }, cidades: ["Natal"], publico: "CICLO", controle: 10, efeito: 0, filtros: { cidade: ["Natal"] }, rascunho: "AGENDADA" },
];

interface DestinatarioOut {
  documento: string;
  variante: "A";
  status: "ENVIADO" | "ENTREGUE" | "LIDO" | "RESPONDIDO" | "FALHA" | "CONTROLE";
  queuedAt?: string;
  sentAt?: string;
  deliveredAt?: string;
  respondedAt?: string;
  clickedAt?: string;
  clickCount: number;
  error?: string;
  /** estado da conta na véspera do envio (alimenta AccountSnapshot: "com saldo/sem saldo") */
  snap: { limite: number; saldo: number; saldoAnterior: number; utilizado: number; status: "ATIVO" | "INATIVO" | "BLOQUEADO" };
}
interface CampanhaOut {
  chave: string;
  nome: string;
  objetivo: string;
  corpo: string;
  categoriaMeta: string;
  botao: { texto: string; url: string } | null;
  status: "CONCLUIDA" | "RASCUNHO" | "AGENDADA";
  envioDia: string | null;
  scheduledAt: string | null;
  createdAt: string;
  controlGroupPercent: number | null;
  filtros: Record<string, unknown>;
  audiencia: number;
  destinatarios: DestinatarioOut[];
}
const campanhasOut: CampanhaOut[] = [];

function etapaEm(c: Cliente, t: number) {
  let ultimo: number | null = null;
  let usos90 = 0;
  let total = 0;
  for (const e of c.eventos) {
    if (e.tipo === "ASS" || e.t > t) continue;
    total++;
    ultimo = e.t;
    if (e.t > t - 90 * DAY) usos90++;
  }
  return classificarEtapa({ ultimoUsoReal: ultimo === null ? null : new Date(ultimo), usosUltimos90d: usos90, usosTotal: total }, new Date(t));
}
const statusEm = (c: Cliente, d: number): "ATIVO" | "INATIVO" | "BLOQUEADO" => {
  if (c.bloqueadoDesde !== null && d >= c.bloqueadoDesde) return "BLOQUEADO";
  return c.ativacaoIdx !== null && d >= c.ativacaoIdx ? "ATIVO" : "INATIVO";
};

function offsetConversao(): number {
  const r = rand();
  if (r < 0.34) return 0;
  if (r < 0.54) return 1;
  if (r < 0.74) return int(2, 3);
  if (r < 0.9) return int(4, 7);
  if (r < 0.97) return int(8, 14);
  return int(15, 25);
}

for (const def of DEFS) {
  const base = { chave: def.chave, nome: def.nome, objetivo: def.objetivo, corpo: def.corpo, categoriaMeta: def.categoriaMeta, botao: def.botao, filtros: def.filtros };
  if (def.rascunho) {
    const quando = def.rascunho === "AGENDADA" ? END + 3 : null;
    campanhasOut.push({ ...base, status: def.rascunho, envioDia: null, scheduledAt: quando ? new Date(startOf(quando) + 10 * H).toISOString() : null, createdAt: new Date(startOf(END - 1) + 15 * H).toISOString(), controlGroupPercent: def.controle, audiencia: 0, destinatarios: [] });
    continue;
  }
  // dia do envio
  let sendDay: number;
  const { y, m } = mesDe(def.mesesAtras ?? 0);
  if (def.fimMenos) sendDay = END - def.fimMenos;
  else if (def.diaEnvio) sendDay = idxOf(y, m, Math.min(def.diaEnvio, daysInMonth(y, m)));
  else {
    const cidades = CIDADES.filter((c) => def.cidades === "TODAS" || def.cidades.includes(c.nome));
    sendDay = aberturaNoMes(cidades[0].dia, y, m) + 1; // um dia depois da abertura
  }
  if (sendDay > END - 3) sendDay = END - 3;
  const sendStart = startOf(sendDay) + 9 * H;

  // público: elegíveis na data do envio
  const elegiveis = clientes.filter((c) => {
    if (c.ativacaoIdx === null || c.ativacaoIdx > sendDay - 2) return false;
    if (c.bloqueadoDesde !== null) return false; // hoje bloqueado: fora de qualquer público
    if (c.optOutIdx !== null && c.optOutIdx <= sendDay) return false;
    if (def.cidades !== "TODAS" && !def.cidades.includes(c.cidade.nome)) return false;
    if (def.publico === "REATIVACAO") {
      const e = etapaEm(c, sendStart);
      return e === "EM_RISCO" || e === "INATIVO";
    }
    if (def.publico === "ATIVADO_SEM_USO") return etapaEm(c, sendStart) === "NUNCA_USOU";
    if (def.publico === "COMPRADORES") return c.eventos.some((e) => e.tipo === "COMPRA" && e.t < sendStart && e.lojista?.cat === "SUPERMERCADO");
    return true;
  });
  const publico = elegiveis.sort(() => rand() - 0.5).slice(0, 1100);

  const nControle = Math.round((publico.length * def.controle) / 100);
  const ids = publico.map((c, k) => ({ c, controle: k < nControle }));
  ids.sort(() => rand() - 0.5);

  const dests: DestinatarioOut[] = [];
  for (const { c, controle } of ids) {
    const snapT = startOf(sendDay) + 30 * 60_000;
    const snap = {
      limite: c.limite,
      saldo: saldoEm(c, snapT),
      saldoAnterior: saldoEm(c, snapT - 2 * DAY),
      utilizado: round2(c.limite - saldoEm(c, snapT)),
      status: statusEm(c, sendDay),
    };
    if (controle) {
      dests.push({ documento: c.cpf, variante: "A", status: "CONTROLE", clickCount: 0, snap });
      continue;
    }
    // envio espalhado em 2 dias (a fila sai em lotes)
    const sentAt = startOf(sendDay) + (chance(0.7) ? 0 : DAY) + 9 * H + int(0, 8 * 60) * 60_000 + int(0, 59) * 1000;
    const r = rand();
    let status: DestinatarioOut["status"] = "ENTREGUE";
    let error: string | undefined;
    if (r < 0.025) {
      status = "FALHA";
      error = "Número sem WhatsApp ativo";
    } else if (r < 0.04) status = "ENVIADO";
    else if (r < 0.04 + 0.96 * 0.38) status = "ENTREGUE";
    else status = chance(0.1) ? "RESPONDIDO" : "LIDO";
    const entregue = status !== "FALHA" && status !== "ENVIADO";
    const clicou = def.botao !== null && entregue && (status === "LIDO" || status === "RESPONDIDO") && chance(0.2);
    const d: DestinatarioOut = {
      documento: c.cpf,
      variante: "A",
      status,
      queuedAt: new Date(sentAt - int(2, 40) * 60_000).toISOString(),
      sentAt: new Date(sentAt).toISOString(),
      clickCount: clicou ? int(1, 2) : 0,
      error,
      snap,
    };
    if (entregue) d.deliveredAt = new Date(sentAt + int(4, 120) * 1000).toISOString();
    if (status === "RESPONDIDO") d.respondedAt = new Date(sentAt + int(10, 2000) * 60_000).toISOString();
    if (clicou) d.clickedAt = new Date(sentAt + int(1, 600) * 60_000).toISOString();
    dests.push(d);

    // efeito da campanha: chance extra de usar nos dias seguintes ao envio (só quem recebeu de fato)
    if (!entregue) continue;
    const lido = status === "LIDO" || status === "RESPONDIDO";
    const p = Math.min(0.75, def.efeito * (lido ? 1.25 : 0.7) * (clicou ? 1.8 : 1) * (snap.saldo >= 10 ? 1 : 0.05));
    if (!chance(p)) continue;
    const dia = dayOf(sentAt) + offsetConversao();
    if (dia > LAST_EVENT_DAY) continue;
    const tipo: "ANT" | "COMPRA" = def.focoCompra ? (chance(0.85) ? "COMPRA" : "ANT") : chance(Math.min(0.97, c.prefAnt + 0.3)) ? "ANT" : "COMPRA";
    // usa o cartão depois do envio (mesmo dia, depois do horário)
    let ev = novoEvento(c, dia, tipo);
    if (ev && ev.t <= sentAt) ev = { ...ev, t: sentAt + int(10, 180) * 60_000 };
    if (ev) {
      c.eventos.push(ev);
      ordenar(c);
    }
  }
  const nEnviadas = dests.filter((d) => d.status !== "CONTROLE").length;
  campanhasOut.push({
    ...base,
    status: "CONCLUIDA",
    envioDia: iso(sendDay),
    scheduledAt: null,
    createdAt: new Date(startOf(sendDay) + 8 * H).toISOString(),
    controlGroupPercent: def.controle || null,
    audiencia: dests.length,
    destinatarios: dests,
  });
  void nEnviadas;
}

/* ───────────────────────────── estado final dos clientes ───────────────────────────── */

const AGORA = startOf(END) + 8 * H; // "agora" da apresentação: manhã do dia --fim
interface Estado {
  c: Cliente;
  utilizado: number;
  saldo: number;
  status: "ATIVO" | "INATIVO" | "BLOQUEADO";
}
const estados: Estado[] = clientes.map((c) => {
  const gasto = Math.min(c.limite, gastoNoCiclo(c, AGORA));
  return { c, utilizado: round2(gasto), saldo: round2(c.limite - gasto), status: statusEm(c, END) };
});

/* ───────────────────────────── ids e CSVs ───────────────────────────── */

const todos: { c: Cliente; e: Evento }[] = [];
for (const c of clientes) for (const e of c.eventos) if (e.t >= startOf(START) && e.t < startOf(END)) todos.push({ c, e });
todos.sort((a, b) => a.e.t - b.e.t);
todos.forEach((x, k) => (x.e.id = 52_000_000 + k * 3 + int(0, 2)));

function csvCell(v: string | number): string {
  const s = String(v ?? "");
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csv = (cols: string[], rows: (string | number)[][]) => [cols.join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\n") + "\n";

const colsClientes = ["CpfCnpjCliente", "NomeCliente", "Celular", "Email", "NomeCidade", "razaoSocial", "idCartao", "Lotação", "DtSolicCadastro", "DtAtivacaoCartao", "DataValidade", "DataNascimento", "Sexo", "LimiteDeCompras", "SaldoDisponivel", "SaldoUtilizado", "Bonus", "SaldoLiquidoSaque", "RemuneracaoBruta", "RemuneracaoLiquida", "STATUS", "StatusCadastro", "CartaoBloqueado", "ContaBloqueada", "nomeFantasia", "nomeCidadeEmpresaConveniada", "vinculoEmpregaticio"];
const linhasClientes = estados.map(({ c, utilizado, saldo, status }) => [
  c.cpf,
  c.nome,
  `+55${c.telefone}`,
  c.email,
  c.cidade.nome,
  "Associação Modelo de Servidores",
  c.cartaoId,
  c.lotacao,
  iso(c.cadastroIdx),
  c.ativacaoIdx === null ? "" : iso(c.ativacaoIdx),
  c.ativacaoIdx === null ? "" : iso(c.ativacaoIdx + 365 * 4),
  iso(c.nascimento),
  c.sexo,
  c.limite.toFixed(2),
  saldo.toFixed(2),
  utilizado.toFixed(2),
  "0.00",
  c.ativacaoIdx === null ? "0.00" : Math.max(0, Math.round(saldo * 0.9)).toFixed(2),
  c.remBruta.toFixed(2),
  c.remLiq.toFixed(2),
  c.ativacaoIdx === null ? "PODE_TER_MAS_NAO_ATIVOU" : "ATIVOU_CARTAO",
  "APROVADO",
  status === "BLOQUEADO" ? "SIM" : "NAO",
  status === "BLOQUEADO" ? "SIM" : "NAO",
  c.empresa,
  c.cidade.nome,
  c.vinculo,
]);
const colsCompras = ["idTransacaoCartao", "DtConfirmada", "CpfCnpjCliente", "Descricao", "NomeFantasia", "ValorPrincipal", "ValorParcela", "Juros", "razaoSocial"];
const linhasCompras = todos.map(({ c, e }) => [
  e.id!,
  br(e.t),
  c.cpf,
  e.tipo === "ANT" ? DESC_ANT : e.tipo === "COMPRA" ? DESC_COMPRA : ASSINATURA,
  e.lojista ? e.lojista.nome : "",
  e.valor.toFixed(2),
  (e.valor + e.juros).toFixed(2),
  e.juros.toFixed(2),
  "Associação Modelo de Servidores",
]);

/* ───────────────────────────── histórico diário do dashboard ───────────────────────────── */

const DIAS_HIST = 60;
const historico: Record<string, unknown>[] = [];
for (let d = END - DIAS_HIST; d < END; d++) {
  const fimDia = startOf(d + 1) - 1;
  let total = 0, ativos = 0, inativos = 0, bloqueados = 0, limiteTotal = 0, valorUtilizado = 0, saldoDisponivel = 0, usaramNoDia = 0, semUso = 0;
  const faixas: Record<string, number> = {};
  const etapas = { NUNCA_USOU: 0, RECORRENTE: 0, OCASIONAL: 0, EM_RISCO: 0, INATIVO: 0 };
  for (const c of clientes) {
    if (c.cadastroIdx > d) continue;
    total++;
    const st = statusEm(c, d);
    if (st === "ATIVO") ativos++;
    else if (st === "BLOQUEADO") bloqueados++;
    else inativos++;
    const gasto = Math.min(c.limite, gastoNoCiclo(c, fimDia));
    limiteTotal += c.limite;
    valorUtilizado += gasto;
    saldoDisponivel += c.limite - gasto;
    const f = computeUsage(c.limite, gasto).faixa;
    faixas[f] = (faixas[f] ?? 0) + 1;
    if (f === "SEM_USO") semUso++;
    if (c.eventos.some((e) => e.tipo !== "ASS" && dayOf(e.t) === d)) usaramNoDia++;
    etapas[etapaEm(c, fimDia)]++;
  }
  const health = computeRealHealth({ comLimite: total, nuncaUsou: etapas.NUNCA_USOU, recorrente: etapas.RECORRENTE, ocasional: etapas.OCASIONAL, emRisco: etapas.EM_RISCO, inativo: etapas.INATIVO, bloqueados, total });
  historico.push({ day: iso(d), totalClientes: total, ativos, inativos, bloqueados, semUso, limiteTotal: round2(limiteTotal), valorUtilizado: round2(valorUtilizado), saldoDisponivel: round2(saldoDisponivel), usaramNoDia, encerradosNoDia: 0, faixas, healthScore: health?.score ?? null });
}

/* ───────────────────────────── pacote e saída ───────────────────────────── */

const pacote = {
  geradoEm: new Date().toISOString(),
  fim: iso(END),
  inicioExtrato: iso(START),
  semente: SEMENTE,
  ciclos: CIDADES.map((c) => ({ cidade: c.nome, diaAbertura: c.dia })),
  optOut: clientes.filter((c) => c.optOutIdx !== null).map((c) => ({ documento: c.cpf, dia: iso(c.optOutIdx!) })),
  campanhas: campanhasOut,
  historico,
};

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, "clientes_demo.csv"), csv(colsClientes, linhasClientes));
for (const f of fs.readdirSync(OUT)) if (/^compras_demo.*\.csv$/.test(f)) fs.unlinkSync(path.join(OUT, f));
const POR_PARTE = 6000;
const nPartes = Math.ceil(linhasCompras.length / POR_PARTE);
for (let k = 0; k < nPartes; k++) {
  fs.writeFileSync(path.join(OUT, `compras_demo_parte${k + 1}de${nPartes}.csv`), csv(colsCompras, linhasCompras.slice(k * POR_PARTE, (k + 1) * POR_PARTE)));
}
fs.writeFileSync(path.join(OUT, "demo_pacote.json"), JSON.stringify(pacote));

/* resumo no terminal, para conferir a "história" antes de carregar */
const uso = todos.filter((x) => x.e.tipo !== "ASS");
const ant = todos.filter((x) => x.e.tipo === "ANT");
const etapasFinais: Record<string, number> = {};
for (const c of clientes) etapasFinais[etapaEm(c, AGORA)] = (etapasFinais[etapaEm(c, AGORA)] ?? 0) + 1;
console.log(`Clientes: ${clientes.length} | transações no extrato: ${todos.length} (uso: ${uso.length}, antecipações: ${ant.length}) | período ${iso(START)} a ${iso(LAST_EVENT_DAY)}`);
console.log("Etapas de uso hoje:", etapasFinais);
console.log(`Juros das antecipações: R$ ${ant.reduce((a, x) => a + x.e.juros, 0).toFixed(2)}`);
for (const c of campanhasOut) console.log(`- ${c.nome} [${c.status}] ${c.envioDia ?? ""} público ${c.audiencia}`);
console.log(`Arquivos em ${OUT}`);
