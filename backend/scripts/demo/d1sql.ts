/**
 * Gera SQL para o D1 (SQLite) da HOMOLOGAÇÃO na Cloudflare, a partir dos mesmos arquivos fictícios de
 * `generate.ts`. Existe porque o D1 não tem o mesmo caminho do Postgres (sem DATABASE_URL, sem Prisma aqui):
 * as colunas derivadas que as importações preencheriam (hash do CPF, etapa de uso, faixa, dia do ciclo,
 * conversão da campanha...) são calculadas aqui, com as mesmas funções do sistema.
 *
 *   npm run demo:gerar                # antes, para os arquivos estarem com a data de hoje
 *   npm run demo:d1                   # escreve backend/demo-data/d1/*.sql
 *
 * Cria um tenant NOVO ("TopConta Demonstração", id fixo) e não toca em nenhum outro. Rodar de novo é seguro:
 * `00_limpar.sql` apaga só esse tenant antes de recarregar.
 *
 * Opções: --pasta demo-data  --tenant "TopConta Demonstração"  --email apresentacao@topconta.demo  --senha mudar123
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import bcrypt from "bcryptjs";
import { parseCsv } from "./csvlib";
import { hashDocument, maskDocument, normalizePhone } from "../../src/services/masking";
import { computeUsage } from "../../src/services/usage";
import { cidadeKey } from "../../src/services/cidades";
import { classifyTransaction } from "../../src/services/transactionClassifier";
import { categorizeMerchant, normalizeMerchantName } from "../../src/services/merchantCategories";
import { classificarEtapa } from "../../src/services/etapaUso";
import { ETAPA_USO_PRESETS } from "../../src/services/segments";
import { parsePurchaseDate } from "../../src/services/purchaseParsing";

const arg = (n: string, d: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const PASTA = path.resolve(process.cwd(), arg("pasta", "demo-data"));
const NOME_TENANT = arg("tenant", "TopConta Demonstração");
const EMAIL = arg("email", "apresentacao@topconta.demo");
const SENHA = arg("senha", "mudar123");
const OUT = path.join(PASTA, "d1");

const pacote = JSON.parse(fs.readFileSync(path.join(PASTA, "demo_pacote.json"), "utf8"));
const AGORA = new Date(`${pacote.fim}T11:00:00.000Z`).getTime(); // 08:00 de Brasília do "hoje" da apresentação
const DAY = 86_400_000;

/* ───────── utilidades ───────── */
const uid = (kind: string, n: number | string) => {
  const h = crypto.createHash("sha1").update(`demo-hml|${kind}|${n}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const TENANT_ID = uid("tenant", 0);
const SALT = uid("salt", 0);
const iso = (t: number | string | Date) => new Date(t).toISOString().replace("Z", "+00:00");
const q = (v: unknown): string => {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "boolean") return v ? "1" : "0";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "object") return q(JSON.stringify(v));
  return `'${String(v).replace(/'/g, "''")}'`;
};
function inserts(table: string, cols: string[], rows: unknown[][], maxBytes = 85_000): string {
  const out: string[] = [];
  const head = `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(", ")}) VALUES\n`;
  let buf: string[] = [];
  let size = head.length;
  for (const r of rows) {
    const t = `(${r.map(q).join(", ")})`;
    if (size + t.length > maxBytes && buf.length) {
      out.push(head + buf.join(",\n") + ";");
      buf = [];
      size = head.length;
    }
    buf.push(t);
    size += t.length + 2;
  }
  if (buf.length) out.push(head + buf.join(",\n") + ";");
  return out.join("\n");
}
const objs = (file: string) => {
  const [h, ...rows] = parseCsv(fs.readFileSync(file, "utf8"));
  return rows.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i] ?? ""])) as Record<string, string>);
};
const num = (s: string) => (s === "" ? null : Number(s));
const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/* ───────── dados de origem ───────── */
const clientesCsv = objs(path.join(PASTA, "clientes_demo.csv"));
const comprasCsv = fs
  .readdirSync(PASTA)
  .filter((f) => /^compras_demo.*\.csv$/.test(f))
  .sort()
  .flatMap((f) => objs(path.join(PASTA, f)));
if (!clientesCsv.length || !comprasCsv.length) throw new Error("Rode antes: npm run demo:gerar");

const diaCiclo = new Map<string, number>(pacote.ciclos.map((c: { cidade: string; diaAbertura: number }) => [cidadeKey(c.cidade), c.diaAbertura]));
const optOut = new Map<string, string>(pacote.optOut.map((o: { documento: string; dia: string }) => [o.documento, o.dia]));

/* ───────── compras → lojistas, usoTipo e colunas de uso real dos clientes ───────── */
const clientId = new Map<string, string>();
clientesCsv.forEach((c, i) => clientId.set(c.CpfCnpjCliente, uid("client", i)));
const merchants = new Map<string, { id: string; name: string; key: string }>();
interface Uso { ult: number | null; usos90: number; total: number; ultimaTransacaoUso: number | null }
const uso = new Map<string, Uso>();
const comprasRows: unknown[][] = [];
const usoEventos: { cpf: string; t: number; valor: number }[] = [];
for (const p of comprasCsv) {
  const t = parsePurchaseDate(p.DtConfirmada)!.getTime();
  const kind = classifyTransaction(p.Descricao).kind;
  let mid: string | null = null;
  if (p.NomeFantasia && kind === "COMPRA") {
    const key = normalizeMerchantName(p.NomeFantasia);
    if (!merchants.has(key)) merchants.set(key, { id: uid("merchant", key), name: p.NomeFantasia, key });
    mid = merchants.get(key)!.id;
  }
  comprasRows.push([uid("purchase", p.idTransacaoCartao), TENANT_ID, clientId.get(p.CpfCnpjCliente), mid, p.idTransacaoCartao, iso(t), p.Descricao, p.NomeFantasia || null, num(p.ValorPrincipal), num(p.ValorParcela), num(p.Juros), p.razaoSocial || null, null, iso(AGORA), kind]);
  if (kind === "ANTECIPACAO" || kind === "COMPRA") {
    const u = uso.get(p.CpfCnpjCliente) ?? { ult: null, usos90: 0, total: 0, ultimaTransacaoUso: null };
    u.total++;
    if (u.ult === null || t > u.ult) u.ult = t;
    if (t > AGORA - 90 * DAY && t <= AGORA) u.usos90++;
    uso.set(p.CpfCnpjCliente, u);
    usoEventos.push({ cpf: p.CpfCnpjCliente, t, valor: Number(p.ValorPrincipal) });
  }
}
usoEventos.sort((a, b) => a.t - b.t);

/* ───────── clientes ───────── */
const etapas: Record<string, number> = { NUNCA_USOU: 0, RECORRENTE: 0, OCASIONAL: 0, EM_RISCO: 0, INATIVO: 0 };
const kpi = { ativos: 0, inativos: 0, bloqueados: 0 };
const porCidade = new Map<string, number>();
const etapaDe = new Map<string, string>();
const clientesRows = clientesCsv.map((c) => {
  const cpf = c.CpfCnpjCliente;
  const limite = Number(c.LimiteDeCompras);
  const utilizado = Number(c.SaldoUtilizado);
  const { percentual, faixa } = computeUsage(limite, utilizado);
  const bloqueado = c.CartaoBloqueado === "SIM" || c.ContaBloqueada === "SIM";
  const status = bloqueado ? "BLOQUEADO" : c.STATUS === "ATIVOU_CARTAO" ? "ATIVO" : "INATIVO";
  if (status === "ATIVO") kpi.ativos++;
  else if (status === "BLOQUEADO") kpi.bloqueados++;
  else kpi.inativos++;
  const u = uso.get(cpf);
  const etapa = classificarEtapa({ ultimoUsoReal: u?.ult ? new Date(u.ult) : null, usosUltimos90d: u?.usos90 ?? 0, usosTotal: u?.total ?? 0 }, new Date(AGORA));
  etapas[etapa]++;
  etapaDe.set(cpf, etapa);
  const ck = cidadeKey(c.NomeCidade);
  porCidade.set(c.NomeCidade, (porCidade.get(c.NomeCidade) ?? 0) + 1);
  const ativ = c.DtAtivacaoCartao ? new Date(c.DtAtivacaoCartao).getTime() : null;
  const cad = new Date(c.DtSolicCadastro).getTime();
  const oo = optOut.get(cpf);
  const ultUtil = u?.ult ?? (status === "ATIVO" ? ativ : null);
  return [
    clientId.get(cpf), TENANT_ID, c.idCartao, c.NomeCliente, normalizePhone(c.Celular) ?? c.Celular, c.Email || null, hashDocument(cpf, SALT), maskDocument(cpf), "CPF", c.NomeCidade,
    iso(cad), ativ ? iso(ativ) : null, limite, utilizado, Number(c.SaldoDisponivel), 0, ultUtil ? iso(ultUtil) : null, u?.ult ? iso(u.ult) : null, u?.usos90 ?? 0, u?.total ?? 0,
    diaCiclo.get(ck) ?? null, percentual, faixa, status, null, oo ? 0 : 1, oo ? iso(`${oo}T15:00:00Z`) : null, c.nomeFantasia, c.nomeCidadeEmpresaConveniada, c.vinculoEmpregaticio, c.StatusCadastro,
    null, null, null, c.razaoSocial, c["Lotação"], c.DataValidade ? iso(c.DataValidade) : null, c.DataNascimento ? iso(c.DataNascimento) : null, c.Sexo,
    num(c.RemuneracaoBruta), num(c.RemuneracaoLiquida), num(c.Bonus), num(c.SaldoLiquidoSaque), iso(cad), iso(AGORA), semAcento(c.NomeCliente), ck,
  ];
});
const CLIENTE_COLS = ["id", "tenantId", "externalId", "nome", "telefone", "email", "cpfHash", "cpfMasked", "documentoTipo", "cidade", "dataCadastro", "dataAberturaConta", "limiteTotal", "valorUtilizado", "saldoDisponivel", "valorAntecipado", "dataUltimaUtilizacao", "ultimoUsoReal", "usosUltimos90d", "usosTotal", "diaCicloAbertura", "percentualUtilizado", "faixaUso", "statusConta", "origemCliente", "autorizacaoComunicacao", "optOutAt", "empresaConveniada", "cidadeEmpresaConveniada", "vinculoEmpregaticio", "statusValidacaoCadastro", "encerradoEm", "motivoEncerramento", "obsEncerramento", "razaoSocial", "lotacao", "dataValidadeCartao", "dataNascimento", "sexo", "remuneracaoBruta", "remuneracaoLiquida", "bonus", "saldoLiquidoSaque", "createdAt", "updatedAt", "nomeBusca", "cidadeKey"];

/* ───────── fotos de saldo, templates, campanhas e mensagens ───────── */
const snapRows: unknown[][] = [];
clientesCsv.forEach((c, i) => snapRows.push([uid("snap-hoje", i), TENANT_ID, clientId.get(c.CpfCnpjCliente), iso(AGORA), Number(c.LimiteDeCompras), Number(c.SaldoDisponivel), null, Number(c.SaldoUtilizado), c.CartaoBloqueado === "SIM" ? "BLOQUEADO" : c.STATUS === "ATIVOU_CARTAO" ? "ATIVO" : "INATIVO", null]));
const tplRows: unknown[][] = [];
const campRows: unknown[][] = [];
const msgRows: unknown[][] = [];
let nSnap = 0;
for (const [ci, c] of (pacote.campanhas as any[]).entries()) {
  const tplId = uid("tpl", c.chave);
  const campId = uid("camp", c.chave);
  const slug = c.chave.replace(/[^a-z0-9]+/g, "_");
  tplRows.push([tplId, TENANT_ID, "WHATSAPP", c.nome, c.corpo, "APROVADO", null, null, "pt_BR", c.categoriaMeta, null, null, 1, `${slug}_v1`, "APPROVED", "GREEN", iso(c.createdAt), null, null, "LOCAL", null, null, c.botao ? [{ type: "URL", text: c.botao.texto, url: c.botao.url, tracked: true }] : null, null, iso(c.createdAt), iso(c.createdAt), iso(c.createdAt)]);
  campRows.push([campId, TENANT_ID, c.nome, c.objetivo, "WHATSAPP", null, c.filtros, tplId, c.corpo, c.status, null, null, 0, 0, null, null, null, null, c.scheduledAt ? iso(c.scheduledAt) : null, 60, 72, 7, c.controlGroupPercent, 0.4102, c.audiencia || null, iso(c.createdAt), iso(c.createdAt)]);
  for (const [k, d] of (c.destinatarios as any[]).entries()) {
    const cid = clientId.get(d.documento);
    if (!cid) continue;
    const recordedAt = new Date(`${c.envioDia}T03:30:00Z`);
    snapRows.push([uid("snap", `${ci}-${k}`), TENANT_ID, cid, iso(recordedAt), d.snap.limite, d.snap.saldo, d.snap.saldoAnterior, d.snap.utilizado, d.snap.status, null]);
    nSnap++;
    // conversão atribuída: 1º uso em até 7 dias após o envio (alimenta o card de campanhas do dashboard)
    let convAt: string | null = null;
    let convVal: number | null = null;
    if (d.sentAt) {
      const s = new Date(d.sentAt).getTime();
      const e = usoEventos.find((x) => x.cpf === d.documento && x.t > s && x.t <= s + 7 * DAY);
      if (e) {
        convAt = iso(e.t);
        convVal = e.valor;
      }
    }
    msgRows.push([uid("msg", `${ci}-${k}`), TENANT_ID, campId, cid, null, "WHATSAPP", d.status, "A", d.status === "CONTROLE" ? null : "whatsapp_cloud_api", null, d.status === "CONTROLE" || d.status === "FALHA" ? 0 : 0.4102, d.error ?? null, d.queuedAt ? iso(d.queuedAt) : iso(c.createdAt), d.sentAt ? iso(d.sentAt) : null, d.deliveredAt ? iso(d.deliveredAt) : null, d.respondedAt ? iso(d.respondedAt) : null, convAt, convVal, d.clickedAt ? iso(d.clickedAt) : null, d.clickCount, null, null]);
  }
}

/* ───────── ciclos, segmentos, histórico do dashboard ───────── */
const cicloRows = (pacote.ciclos as any[]).map((c) => [uid("ciclo", c.cidade), TENANT_ID, cidadeKey(c.cidade), c.cidade, c.diaAbertura, c.diaAbertura === 1 ? 28 : c.diaAbertura - 1, iso(AGORA), iso(AGORA)]);
const contaEtapa = (e: string[]) => e.reduce((a, k) => a + (etapas[k] ?? 0), 0);
const segDefs: { name: string; filters: unknown; count: number }[] = [
  ...ETAPA_USO_PRESETS.map((s) => ({ name: s.name, filters: s.filters, count: contaEtapa((s.filters.etapaUso as string[]) ?? []) })),
  { name: "Lagarto · com saldo", filters: { cidade: ["Lagarto"], saldoDisponivelMin: 10 }, count: clientesCsv.filter((c) => c.NomeCidade === "Lagarto" && Number(c.SaldoDisponivel) >= 10).length },
  { name: "Natal · recorrentes", filters: { cidade: ["Natal"], etapaUso: ["RECORRENTE"] }, count: clientesCsv.filter((c) => c.NomeCidade === "Natal" && etapaDe.get(c.CpfCnpjCliente) === "RECORRENTE").length },
];
const segRows = segDefs.map((s, i) => [uid("seg", i), TENANT_ID, s.name, s.filters, "AND", s.count, 1, "0 * * * *", iso(AGORA), iso(AGORA), iso(AGORA)]);
const histRows = (pacote.historico as any[]).map((h) => [uid("dash", h.day), TENANT_ID, iso(`${h.day}T00:00:00Z`), h.totalClientes, h.ativos, h.inativos, h.bloqueados, h.semUso, h.limiteTotal, h.valorUtilizado, h.saldoDisponivel, h.usaramNoDia, 0, h.faixas, h.healthScore, iso(`${h.day}T09:00:00Z`), iso(`${h.day}T09:00:00Z`), null]);
const merchantRows = [...merchants.values()].map((m) => [m.id, TENANT_ID, m.name, m.key, categorizeMerchant(m.name), "AUTO", iso(AGORA), iso(AGORA)]);

/* ───────── escrita ───────── */
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const w = (f: string, s: string) => fs.writeFileSync(path.join(OUT, f), s.endsWith("\n") ? s : s + "\n");

const limpar = ["MessageEvent", "Campaign", "MessageTemplate", "SegmentDefinition", "AccountSnapshot", "Purchase", "Merchant", "Client", "CicloCidade", "DashboardSnapshot", "User"]
  .map((t) => `DELETE FROM "${t}" WHERE "tenantId" = ${q(TENANT_ID)};`)
  .concat(`DELETE FROM "Tenant" WHERE "id" = ${q(TENANT_ID)};`)
  .join("\n");
w("00_limpar.sql", `-- Apaga SOMENTE o tenant de demonstração (id ${TENANT_ID}); nenhum outro tenant é tocado.\n${limpar}`);

const senhaHash = bcrypt.hashSync(SENHA, 10);
w(
  "01_base.sql",
  [
    inserts("Tenant", ["id", "name", "cpfSalt", "baseLegalMarketing", "createdAt"], [[TENANT_ID, NOME_TENANT, SALT, "LEGITIMO_INTERESSE", iso(AGORA)]]),
    // `areas` precisa ser "[]": o DEFAULT [] do D1 vira texto vazio e o login quebra no JSON.parse
    inserts("User", ["id", "tenantId", "email", "passwordHash", "name", "role", "active", "areas", "createdAt"], [[uid("user", 0), TENANT_ID, EMAIL, senhaHash, "Apresentação", "ADMIN", 1, "[]", iso(AGORA)]]),
    inserts("CicloCidade", ["id", "tenantId", "cidadeKey", "cidade", "diaAbertura", "diaFechamento", "createdAt", "updatedAt"], cicloRows),
    inserts("Merchant", ["id", "tenantId", "name", "nameKey", "category", "categorySource", "createdAt", "updatedAt"], merchantRows),
    inserts("SegmentDefinition", ["id", "tenantId", "name", "filters", "operator", "lastCount", "dynamic", "refreshCron", "lastRefreshedAt", "createdAt", "updatedAt"], segRows),
    inserts("MessageTemplate", ["id", "tenantId", "channel", "name", "body", "status", "providerTemplateId", "rejectionReason", "language", "category", "footer", "quickReplies", "version", "metaName", "metaStatus", "qualityScore", "submittedAt", "headerFormat", "headerHandle", "origin", "metaBody", "variableMap", "buttons", "sendIssue", "createdAt", "updatedAt", "metaUpdatedAt"], tplRows),
    inserts("DashboardSnapshot", ["id", "tenantId", "day", "totalClientes", "ativos", "inativos", "bloqueados", "semUso", "limiteTotal", "valorUtilizado", "saldoDisponivel", "usaramNoDia", "encerradosNoDia", "faixas", "healthScore", "createdAt", "updatedAt", "oportunidades"], histRows),
  ].join("\n")
);
w("02_clientes.sql", inserts("Client", CLIENTE_COLS, clientesRows));
const POR_ARQ = 4500;
const nCompras = Math.ceil(comprasRows.length / POR_ARQ);
const PCOLS = ["id", "tenantId", "clientId", "merchantId", "externalId", "occurredAt", "tipo", "merchantName", "valorPrincipal", "valorParcela", "juros", "razaoSocial", "importJobId", "createdAt", "usoTipo"];
for (let k = 0; k < nCompras; k++) w(`03_compras_${k + 1}de${nCompras}.sql`, inserts("Purchase", PCOLS, comprasRows.slice(k * POR_ARQ, (k + 1) * POR_ARQ)));
w("04_campanhas.sql", inserts("Campaign", ["id", "tenantId", "name", "objective", "channel", "segmentId", "adHocFilters", "templateId", "messageTemplate", "status", "messageTemplateB", "variantSplitPercent", "manual", "isSandbox", "baseLegal", "consentimentoOrigem", "consentimentoPor", "consentimentoEm", "scheduledAt", "throttlePerMin", "dedupeWindowHrs", "attributionDays", "controlGroupPercent", "costPerMessage", "audienceCount", "createdAt", "updatedAt"], campRows));
w("05_fotos_de_saldo.sql", inserts("AccountSnapshot", ["id", "tenantId", "clientId", "recordedAt", "limiteTotal", "saldoDisponivel", "saldoAnterior", "valorUtilizado", "statusConta", "importJobId"], snapRows));
const MCOLS = ["id", "tenantId", "campaignId", "clientId", "recipientId", "channel", "status", "variant", "provider", "providerMsgId", "cost", "error", "queuedAt", "sentAt", "deliveredAt", "respondedAt", "convertedAt", "convertedValue", "clickedAt", "clickCount", "claimToken", "claimedAt"];
const nMsg = Math.ceil(msgRows.length / 4500);
for (let k = 0; k < nMsg; k++) w(`06_mensagens_${k + 1}de${nMsg}.sql`, inserts("MessageEvent", MCOLS, msgRows.slice(k * 4500, (k + 1) * 4500)));

const arquivos = fs.readdirSync(OUT).sort();
w(
  "carregar.sh",
  `#!/usr/bin/env bash
# Carrega o demo na homologação (D1). Rode de qualquer pasta, logado na Cloudflare (\`npx wrangler login\`).
set -euo pipefail
cd "$(dirname "$0")"
DB="\${1:-crmtopconta-hml}"
for f in ${arquivos.filter((f) => f.endsWith(".sql")).join(" ")}; do
  echo ">> $f"
  npx wrangler d1 execute "$DB" --remote --yes --file "$f"
done
echo "Pronto. Login: ${EMAIL} / (a senha que você definiu; padrão mudar123)"
`
);
console.log(`Tenant ${NOME_TENANT} (${TENANT_ID})\nClientes ${clientesRows.length} | compras ${comprasRows.length} | lojistas ${merchantRows.length} | campanhas ${campRows.length} | mensagens ${msgRows.length} | fotos de saldo ${snapRows.length} | histórico ${histRows.length} dias`);
console.log("Etapas:", etapas, "| status:", kpi);
console.log(`Arquivos em ${OUT}:`, arquivos.map((f) => `${f} (${Math.round(fs.statSync(path.join(OUT, f)).size / 1024)} KB)`).join(", "));
