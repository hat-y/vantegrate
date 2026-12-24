#!/usr/bin/env bash
# The three lists the owner reviews before publishing feat/sellium-records: products with two
# stocks, repeated SKUs and customers, and people who would miss the new fields.
# Only reads: the session is read-only for Postgres, whatever a script says.
#   scripts/ops/before-publishing.sh <ssh destination of the VM> > lists.txt
# The lists carry names and e-mails: keep the file out of the repository.
set -euo pipefail
host="${1:?usage: $0 <ssh destination, as you type it after ssh>}"
here="$(cd "$(dirname "$0")" && pwd)"
remote='cd /opt/vantegrate-core && sudo docker compose --env-file vars.env -f docker-compose.prod.yml exec -T -e PGOPTIONS="-c default_transaction_read_only=on" postgres psql -U postgres -d vantegrate -X -v ON_ERROR_STOP=1 -f -'
for list in stock-differences duplicates new-field-readers; do
  printf '\n===== %s =====\n' "$list"
  ssh "$host" "$remote" < "$here/$list.sql"
done
