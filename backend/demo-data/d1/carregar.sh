#!/usr/bin/env bash
# Carrega o demo na homologação (D1). Rode de qualquer pasta, logado na Cloudflare (`npx wrangler login`).
set -euo pipefail
cd "$(dirname "$0")"
DB="${1:-crmtopconta-hml}"
for f in 00_limpar.sql 01_base.sql 02_clientes.sql 03_compras_1de4.sql 03_compras_2de4.sql 03_compras_3de4.sql 03_compras_4de4.sql 04_campanhas.sql 05_fotos_de_saldo.sql 06_mensagens_1de1.sql; do
  echo ">> $f"
  npx wrangler d1 execute "$DB" --remote --yes --file "$f"
done
echo "Pronto. Login: apresentacao@topconta.demo / (a senha que você definiu; padrão mudar123)"
