/**
 * Carrega os dados FICTÍCIOS gerados por `generate.ts` num tenant do CRM.
 *
 *   npm run demo:carregar -- --criar-tenant "TopConta Demonstração"
 *   npm run demo:carregar -- --tenant-id <uuid> [--confirmo-tenant-existente]
 *
 * O que faz (nesta ordem):
 *   1. cadastra o ciclo de cada cidade (CicloCidade);
 *   2. importa clientes_demo.csv e compras_demo_parte*.csv pelos MESMOS importadores da tela de Importações
 *      (hash do CPF, snapshots, lojistas e categorias, etapa de uso, dia do ciclo...);
 *   3. marca opt-outs, grava a foto de saldo na véspera de cada envio e cria templates, campanhas,
 *      mensagens (com grupo de controle) e segmentos;
 *   4. grava o histórico diário do dashboard dos últimos 60 dias e a foto de hoje.
 *
 * Usa DATABASE_URL_ADMIN (role privilegiado). Recusa tenant que já tem clientes, a não ser que se passe
 * --confirmo-tenant-existente: os dados fictícios se misturariam com os reais.
 */
import fs from "fs";
import path from "path";
import bcrypt from "bcryptjs";

function arg(name: string, def = ""): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : def;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

// O client compartilhado lê DATABASE_URL ao ser importado: troca pelo role administrativo antes.
process.env.DATABASE_URL = process.env.DATABASE_URL_ADMIN || process.env.DATABASE_URL;

/* ───────────── CSV simples (aspas, vírgulas e quebras de linha dentro de aspas) ───────────── */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
const norm = (s: string) => s.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "");

const CLIENTES_MAP: Record<string, string> = {
  cpfcnpjcliente: "documento", nomecliente: "nome", celular: "telefone", email: "email", nomecidade: "cidade", razaosocial: "razao_social",
  idcartao: "id_cartao", lotacao: "lotacao", dtsoliccadastro: "data_cadastro", dtativacaocartao: "data_ativacao", datavalidade: "data_validade_cartao",
  datanascimento: "data_nascimento", sexo: "sexo", limitedecompras: "limite", saldodisponivel: "saldo_disponivel", saldoutilizado: "valor_utilizado",
  bonus: "bonus", saldoliquidosaque: "saldo_liquido_saque", remuneracaobruta: "remuneracao_bruta", remuneracaoliquida: "remuneracao_liquida",
  status: "status_cartao", statuscadastro: "status_cadastro", cartaobloqueado: "cartao_bloqueado", contabloqueada: "conta_bloqueada",
  nomefantasia: "empresa_conveniada", nomecidadeempresaconveniada: "cidade_empresa_conveniada", vinculoempregaticio: "vinculo_empregaticio",
};
const COMPRAS_MAP: Record<string, string> = {
  idtransacaocartao: "id_transacao", dtconfirmada: "data", cpfcnpjcliente: "documento", descricao: "descricao", nomefantasia: "lojista",
  valorprincipal: "valor_principal", valorparcela: "valor_parcela", juros: "juros", razaosocial: "razao_social",
};
function toObjects(file: string, map: Record<string, string>): Record<string, string>[] {
  const [head, ...rows] = parseCsv(fs.readFileSync(file, "utf8"));
  const keys = head.map((h) => map[norm(h)]);
  return rows.map((r) => {
    const o: Record<string, string> = {};
    keys.forEach((k, i) => {
      if (k) o[k] = r[i] ?? "";
    });
    return o;
  });
}
const lotes = <T>(arr: T[], n: number) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, (i + 1) * n));

async function main() {
  const pasta = path.resolve(process.cwd(), arg("pasta", "demo-data"));
  const arquivosCompras = fs.existsSync(pasta) ? fs.readdirSync(pasta).filter((f) => /^compras_demo.*\.csv$/.test(f)).sort() : [];
  for (const f of ["clientes_demo.csv", "demo_pacote.json"]) {
    if (!fs.existsSync(path.join(pasta, f))) throw new Error(`Falta ${f} em ${pasta}. Rode antes: npm run demo:gerar`);
  }
  if (arquivosCompras.length === 0) throw new Error(`Faltam os arquivos compras_demo_parte*.csv em ${pasta}. Rode antes: npm run demo:gerar`);
  const pacote = JSON.parse(fs.readFileSync(path.join(pasta, "demo_pacote.json"), "utf8"));

  const { prisma } = await import("../../src/config/db");
  const { runWithTenantContextAsync, withCrossTenantAccess } = await import("../../src/config/tenantGuard");
  const { runCardAccountImport } = await import("../../src/services/cardAccountImport");
  const { runPurchaseImport } = await import("../../src/services/purchaseImport");
  const { refreshCicloColumns } = await import("../../src/services/cicloRefresh");
  const { refreshUsageColumns } = await import("../../src/services/usageRefresh");
  const { captureSnapshot } = await import("../../src/services/snapshots");
  const { hashDocument } = await import("../../src/services/masking");
  const { cidadeKey } = await import("../../src/services/cidades");
  const { buildSegmentWhere, ETAPA_USO_PRESETS, PERFIL_RENDA_PRESETS } = await import("../../src/services/segments");

  /* 0. tenant */
  let tenantId = arg("tenant-id");
  const criar = arg("criar-tenant");
  if (!tenantId && !criar) throw new Error('Informe --criar-tenant "Nome" ou --tenant-id <uuid>.');
  if (criar) {
    const email = arg("email", "demo@topconta.demo");
    const senha = arg("senha", "mudar123");
    const passwordHash = await bcrypt.hash(senha, 10);
    const t = await withCrossTenantAccess(async () => {
      const novo = await prisma.tenant.create({ data: { name: criar } });
      await prisma.user.create({ data: { tenantId: novo.id, name: "Apresentação", email, passwordHash, role: "ADMIN" } });
      return novo;
    });
    tenantId = t.id;
    console.log(`Tenant criado: ${t.id}\nLogin: ${email} / ${senha}`);
  }

  await runWithTenantContextAsync(tenantId, async () => {
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const existentes = await prisma.client.count({ where: { tenantId } });
    if (existentes > 0 && !flag("confirmo-tenant-existente")) {
      throw new Error(`O tenant "${tenant.name}" já tem ${existentes} clientes. Os dados fictícios se misturariam com os reais; use outro tenant (--criar-tenant) ou confirme com --confirmo-tenant-existente.`);
    }
    console.log(`Tenant: ${tenant.name} (${tenantId})`);

    /* 1. ciclos por cidade */
    for (const c of pacote.ciclos) {
      const key = cidadeKey(c.cidade);
      await prisma.cicloCidade.upsert({
        where: { tenantId_cidadeKey: { tenantId, cidadeKey: key } },
        create: { tenantId, cidadeKey: key, cidade: c.cidade, diaAbertura: c.diaAbertura, diaFechamento: c.diaAbertura === 1 ? 28 : c.diaAbertura - 1 },
        update: { cidade: c.cidade, diaAbertura: c.diaAbertura },
      });
    }

    /* 2. importações (os mesmos serviços da tela) */
    const clientesRows = toObjects(path.join(pasta, "clientes_demo.csv"), CLIENTES_MAP);
    const loteC = `demo-clientes-${Date.now()}`;
    let ok = 0;
    let erros = 0;
    for (const parte of lotes(clientesRows, 400)) {
      const { result } = await runCardAccountImport(prisma, tenantId, parte as never, "demo", { loteId: loteC, nomeArquivo: "clientes_demo.csv" });
      ok += result.addedCount + result.updatedCount;
      erros += result.errorCount;
      process.stdout.write(`\rClientes importados: ${ok}`);
    }
    console.log(` (erros: ${erros})`);
    await refreshCicloColumns(tenantId);

    const comprasRows = arquivosCompras.flatMap((f) => toObjects(path.join(pasta, f), COMPRAS_MAP));
    const loteP = `demo-compras-${Date.now()}`;
    let importadas = 0;
    let semCliente = 0;
    for (const parte of lotes(comprasRows, 400)) {
      const { result } = await runPurchaseImport(prisma, tenantId, parte as never, "demo", { loteId: loteP, nomeArquivo: "compras_demo.csv" });
      importadas += result.importedCount;
      semCliente += result.unmatchedRows;
      process.stdout.write(`\rTransações importadas: ${importadas}`);
    }
    console.log(` (sem cliente: ${semCliente})`);
    await refreshUsageColumns(tenantId);

    /* 3. clientes por CPF (hash do tenant) */
    const hashPorCpf = new Map<string, string>();
    const idPorHash = new Map<string, string>();
    for (const c of await prisma.client.findMany({ where: { tenantId }, select: { id: true, cpfHash: true } })) idPorHash.set(c.cpfHash, c.id);
    const clienteDoCpf = (cpf: string): string | undefined => {
      let h = hashPorCpf.get(cpf);
      if (!h) {
        h = hashDocument(cpf, tenant.cpfSalt);
        hashPorCpf.set(cpf, h);
      }
      return idPorHash.get(h);
    };

    /* 3a. opt-outs (sticky: some do público das campanhas seguintes) */
    for (const o of pacote.optOut as { documento: string; dia: string }[]) {
      const id = clienteDoCpf(o.documento);
      if (id) await prisma.client.update({ where: { id }, data: { optOutAt: new Date(`${o.dia}T15:00:00Z`), autorizacaoComunicacao: false } });
    }

    /* 3b. foto de saldo na véspera de cada envio (separa "com saldo / sem saldo" no resultado) */
    const snaps: Record<string, unknown>[] = [];
    for (const c of pacote.campanhas) {
      if (!c.envioDia) continue;
      const recordedAt = new Date(`${c.envioDia}T03:30:00Z`);
      for (const d of c.destinatarios) {
        const clientId = clienteDoCpf(d.documento);
        if (!clientId) continue;
        snaps.push({ tenantId, clientId, recordedAt, limiteTotal: d.snap.limite, saldoDisponivel: d.snap.saldo, saldoAnterior: d.snap.saldoAnterior, valorUtilizado: d.snap.utilizado, statusConta: d.snap.status });
      }
    }
    for (const parte of lotes(snaps, 1000)) await prisma.accountSnapshot.createMany({ data: parte as never });
    console.log(`Fotos de saldo: ${snaps.length}`);

    /* 3c. templates, campanhas e mensagens */
    for (const c of pacote.campanhas) {
      const slug = c.chave.replace(/[^a-z0-9]+/g, "_");
      const tpl = await prisma.messageTemplate.create({
        data: {
          tenantId,
          channel: "WHATSAPP",
          name: c.nome,
          body: c.corpo,
          status: "APROVADO",
          category: c.categoriaMeta,
          language: "pt_BR",
          version: 1,
          metaName: `${slug}_v1`,
          metaStatus: "APPROVED",
          qualityScore: "GREEN",
          submittedAt: new Date(c.createdAt),
          origin: "LOCAL",
          buttons: c.botao ? [{ type: "URL", text: c.botao.texto, url: c.botao.url, tracked: true }] : undefined,
        },
      });
      const camp = await prisma.campaign.create({
        data: {
          tenantId,
          name: c.nome,
          objective: c.objetivo,
          channel: "WHATSAPP",
          templateId: tpl.id,
          messageTemplate: c.corpo,
          status: c.status,
          adHocFilters: c.filtros,
          scheduledAt: c.scheduledAt ? new Date(c.scheduledAt) : undefined,
          controlGroupPercent: c.controlGroupPercent ?? undefined,
          costPerMessage: 0.41,
          audienceCount: c.audiencia || undefined,
          createdAt: new Date(c.createdAt),
        },
      });
      const eventos = [];
      for (const d of c.destinatarios) {
        const clientId = clienteDoCpf(d.documento);
        if (!clientId) continue;
        eventos.push({
          campaignId: camp.id,
          clientId,
          channel: "WHATSAPP" as const,
          status: d.status,
          variant: "A",
          provider: d.status === "CONTROLE" ? undefined : "whatsapp-cloud-demo",
          cost: d.status === "CONTROLE" || d.status === "FALHA" ? 0 : 0.41,
          error: d.error,
          queuedAt: d.queuedAt ? new Date(d.queuedAt) : new Date(c.createdAt),
          sentAt: d.sentAt ? new Date(d.sentAt) : undefined,
          deliveredAt: d.deliveredAt ? new Date(d.deliveredAt) : undefined,
          respondedAt: d.respondedAt ? new Date(d.respondedAt) : undefined,
          clickedAt: d.clickedAt ? new Date(d.clickedAt) : undefined,
          clickCount: d.clickCount,
        });
      }
      for (const parte of lotes(eventos, 1000)) await prisma.messageEvent.createMany({ data: parte });
      console.log(`Campanha "${c.nome}": ${eventos.length} mensagens`);
    }

    /* 3d. conversão atribuída (1º uso em até 7 dias após o envio): alimenta o card de campanhas do dashboard */
    await prisma.$executeRawUnsafe(
      `UPDATE "MessageEvent" me SET "convertedAt" = p."occurredAt", "convertedValue" = p."valorPrincipal"
       FROM (SELECT DISTINCT ON (m2.id) m2.id, pu."occurredAt", pu."valorPrincipal"
             FROM "MessageEvent" m2
             JOIN "Campaign" ca ON ca.id = m2."campaignId"
             JOIN "Purchase" pu ON pu."clientId" = m2."clientId" AND pu."tenantId" = ca."tenantId"
              AND pu."occurredAt" > m2."sentAt" AND pu."occurredAt" <= m2."sentAt" + interval '7 days'
              AND (pu."tipo" ~* '^\\s*d[eé]bito\\s+pix' OR pu."tipo" ~* '^\\s*compra\\s+[àa]\\s+vista')
             WHERE ca."tenantId" = $1 AND m2."sentAt" IS NOT NULL
             ORDER BY m2.id, pu."occurredAt") p
       WHERE me.id = p.id`,
      tenantId
    );
    /* a data de criação do cliente vira a de cadastro, para "novos no período" e a curva de crescimento fazerem sentido */
    await prisma.$executeRawUnsafe(`UPDATE "Client" SET "createdAt" = "dataCadastro" WHERE "tenantId" = $1 AND "dataCadastro" IS NOT NULL`, tenantId);

    /* 4. segmentos prontos (dinâmicos, com contagem) */
    const prontos = [
      ...ETAPA_USO_PRESETS,
      ...PERFIL_RENDA_PRESETS.slice(0, 5),
      { name: "Lagarto · com saldo", filters: { cidade: ["Lagarto"], saldoDisponivelMin: 10 } },
      { name: "Natal · recorrentes", filters: { cidade: ["Natal"], etapaUso: ["RECORRENTE"] } },
    ];
    for (const s of prontos) {
      const lastCount = await prisma.client.count({ where: { ...buildSegmentWhere(tenantId, s.filters as never), limiteTotal: { gt: 0 } } });
      await prisma.segmentDefinition.create({ data: { tenantId, name: s.name, filters: s.filters as never, dynamic: true, operator: "AND", lastCount, lastRefreshedAt: new Date() } });
    }

    /* 5. histórico do dashboard + foto de hoje */
    await prisma.dashboardSnapshot.createMany({
      data: (pacote.historico as Record<string, unknown>[]).map((h) => ({ tenantId, ...h, day: new Date(`${h.day}T00:00:00Z`) })) as never,
      skipDuplicates: true,
    });
    await captureSnapshot(prisma, tenantId, new Date(`${pacote.fim}T00:00:00Z`));

    console.log("\nPronto. Abra o Dashboard, Campanhas > (qualquer campanha concluída) > Resultado, Comércio e Ciclos.");
  });
  process.exit(0);
}

main().catch((e) => {
  console.error("\nFalhou:", e instanceof Error ? e.message : e);
  process.exit(1);
});
