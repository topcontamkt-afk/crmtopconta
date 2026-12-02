# Dados fictícios para apresentação

Tudo aqui é inventado: nomes, CPFs (passam no dígito verificador, mas são sorteados), telefones (faixa `9 00xx-xxxx`,
que nenhuma operadora usa), lojistas e e-mails (`@example.com`). Nenhum dado real.

## O que existe

| Arquivo (`backend/demo-data/`) | Para quê |
|---|---|
| `clientes_demo.csv` | 2.000 servidores, formato **Cartões e contas** (Importações) |
| `compras_demo_parte1de3.csv` … `3de3` | ~16,9 mil transações (antecipação, compra à vista, assinatura), formato **Compras** |
| `demo_pacote.json` | 8 campanhas concluídas (+1 rascunho, +1 agendada) com mensagens, grupo de controle e cliques, ciclos por cidade e histórico de 60 dias do dashboard |

Os resultados das campanhas **não são desenhados**: o relatório do sistema calcula tudo do extrato. O uso foi gerado
seguindo o ciclo de cada cidade (limite renova na abertura) e quem recebeu a mensagem tem chance extra de usar nos
dias seguintes; o grupo de controle não.

## Caminho recomendado: um comando (carrega tudo, inclusive as campanhas)

Campanhas, mensagens e histórico do dashboard **não** entram por planilha, só por este script. Ele usa os mesmos
importadores da tela de Importações e precisa de `DATABASE_URL_ADMIN` no `backend/.env`.

```bash
cd backend
npm run demo:gerar                         # opcional: refaz os arquivos com a data de hoje
npm run demo:carregar -- --criar-tenant "TopConta Demonstração"
```

Cria um tenant novo (login `demo@topconta.demo`, senha `mudar123`, trocáveis com `--email` e `--senha`). Para usar um
tenant existente: `--tenant-id <uuid>`; se ele já tiver clientes o script recusa, a não ser com
`--confirmo-tenant-existente` (os fictícios se misturariam aos reais).

## Caminho só pela tela (sem campanhas)

1. Importações → **Cartões e contas** → `clientes_demo.csv`.
2. Importações → **Compras** → as três partes, **uma por vez** (a API aceita 20 requisições de importação por 10 minutos
   e cada 400 linhas é uma; cada parte usa ~15). Espere 10 minutos entre as partes se a tela reclamar de limite.
3. Cadastre os ciclos em `/ciclos`: Natal 6, Carmópolis 7, Itaporanga d'Ajuda e Nossa Senhora da Glória 10,
   Lagarto, Itabaianinha, Boquim e Luziânia 15.

## Atenção

- **Extrato velho**: o dashboard avisa quando a última compra tem mais de 3 dias. Os arquivos terminam no dia anterior ao
  `--fim` (padrão: hoje). Gere de novo (`npm run demo:gerar`) no dia da apresentação ou até 2 dias antes.
- Mesma `--semente` e mesmo `--fim` geram exatamente os mesmos arquivos.
- Não há botão de "apagar o demo": use um tenant só para ele e apague o tenant (ou o projeto de teste) depois.
- O envio de WhatsApp real **não** é acionado: as mensagens já entram como enviadas/entregues/lidas. Não conecte a Meta
  nesse tenant antes de apresentar, para nenhuma campanha ser disparada de verdade.
