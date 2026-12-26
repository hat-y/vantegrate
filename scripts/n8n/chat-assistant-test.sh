#!/usr/bin/env bash
# End-to-end test of ops/n8n/chat-assistant.json: a real n8n (Docker, pinned), Postgres for the
# memory, the real API of this branch on a throwaway database, and a stand-in of the model. Nothing
# leaves the machine: the API's OpenRouter URL is the stand-in.
#
#   scripts/n8n/chat-assistant-test.sh               the flow of this checkout
#   FLOW_FILE=/path/flow.json scripts/n8n/...        another flow (to see the test fail)
#
# Ports 4501-4505. Creates containers, a network and volumes named vg-t28-*, removes them on exit.
# Needs docker, cargo, node >= 22 and curl.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FLOW_FILE="${FLOW_FILE:-$ROOT/ops/n8n/chat-assistant.json}"
N8N_IMAGE="n8nio/n8n:2.49.9"
PG_IMAGE="pgvector/pgvector:pg17"
N8N_PORT=4501 API_PORT=4502 PG_PORT=4503 STUB_PORT=4504 PROXY_PORT=4505
NET=vg-t28-net PG=vg-t28-pg N8N=vg-t28-n8n
WORK="$(mktemp -d "${TMPDIR:-/tmp}/vg-t28.XXXXXX")"
API_PID=""
# Set once this run holds the network: only then are the vg-t28-* resources its own to remove.
OWNS=0

limit() { perl -e 'my $t = shift; my $pid = fork; if (!$pid) { exec @ARGV or die "exec: $!" }
  local $SIG{ALRM} = sub { kill "TERM", $pid; sleep 2; kill "KILL", $pid; waitpid $pid, 0; exit 124 };
  alarm $t; waitpid $pid, 0; exit($? & 127 ? 128 + ($? & 127) : $? >> 8)' "$@"; }

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  if [[ $rc -ne 0 && $OWNS -eq 1 ]]; then
    echo "[t28] failed (exit $rc); last API warnings:" >&2
    grep -E '"(WARN|ERROR)"| WARN | ERROR ' "$WORK/api.log" 2>/dev/null | tail -n 15 >&2 || true
    echo "[t28] last n8n log lines:" >&2
    limit 30 docker logs --tail 30 "$N8N" >&2 2>&1 || true
  fi
  [[ -n "$API_PID" ]] && kill "$API_PID" 2>/dev/null || true
  if [[ $OWNS -eq 1 ]]; then
    limit 90 docker rm -f -v "$N8N" "$PG" >/dev/null 2>&1 || true
    limit 60 docker volume rm vg-t28-n8n-data vg-t28-pg-data >/dev/null 2>&1 || true
    limit 60 docker network rm "$NET" >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

for port in $N8N_PORT $API_PORT $PG_PORT $STUB_PORT $PROXY_PORT; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "[t28] port $port is busy" >&2
    exit 1
  fi
done

export PATH="$HOME/.cargo/bin:$PATH"
echo "[t28] building the API"
(cd "$ROOT/backend" && limit 1500 cargo build --locked --quiet -p vantegrate-core-api)
BIN="$ROOT/backend/target/debug/vantegrate-core-api"

echo "[t28] starting Postgres"
# Creating the network is the lock: it fails while another run (or what one left behind) has it.
limit 60 docker network create "$NET" >/dev/null || {
  echo "[t28] network $NET exists: another run, or leftovers of one (remove the vg-t28-* resources)" >&2
  exit 1
}
OWNS=1
limit 300 docker run -d --name "$PG" --network "$NET" -p 127.0.0.1:$PG_PORT:5432 \
  -v vg-t28-pg-data:/var/lib/postgresql/data -e POSTGRES_PASSWORD=t28-postgres "$PG_IMAGE" >/dev/null
psql_in() { limit 60 docker exec -i -e PGPASSWORD=t28-postgres "$PG" psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
for _ in $(seq 1 60); do psql_in -c 'select 1' >/dev/null 2>&1 && break; sleep 1; done
# The roles and hardening of the real database.
psql_in -c 'CREATE DATABASE t28' >/dev/null
limit 60 docker cp "$ROOT/backend/db/." "$PG:/tmp/db"
psql_in -d t28 -v migrator_password=vantegrate_migrator_dev -v app_password=vantegrate_app_dev \
  -f /tmp/db/bootstrap.sql >/dev/null
psql_in -c 'CREATE DATABASE n8n' >/dev/null
psql_in -c 'CREATE DATABASE memory' >/dev/null

echo "[t28] migrating and seeding acme and globex"
mkdir -p "$WORK/tenants"
cp -R "$ROOT/tenants/acme" "$ROOT/tenants/globex" "$WORK/tenants/"
MIGRATOR_URL="postgres://vantegrate_migrator:vantegrate_migrator_dev@127.0.0.1:$PG_PORT/t28"
export T28_PASSWORD="T28-Seed-Pass-1!"
MIGRATION_DATABASE_URL="$MIGRATOR_URL" limit 300 "$BIN" migrate >"$WORK/migrate.log" 2>&1
MIGRATION_DATABASE_URL="$MIGRATOR_URL" SEED_PASSWORD="$T28_PASSWORD" SEED_TENANTS_DIR="$WORK/tenants" \
  limit 300 "$BIN" seed-dev >>"$WORK/migrate.log" 2>&1

export T28_WEBHOOK_TOKEN="t28-webhook-token-$(openssl rand -hex 12)"
export T28_SECRET="t28-secret-that-is-at-least-32-chars-long-01"
env -i PATH="$PATH" HOME="$HOME" \
  DATABASE_URL="postgres://vantegrate_app:vantegrate_app_dev@127.0.0.1:$PG_PORT/t28" \
  BIND_ADDR="127.0.0.1:$API_PORT" BASE_DOMAIN=vg.test LOG_FILTER=info \
  PUBLIC_WEB_URL_TEMPLATE="http://{slug}.vg.test:$PROXY_PORT" \
  JWT_SECRET="$T28_SECRET" DATABASE_POOL_MAX=10 SHUTDOWN_DRAIN_SECS=3 \
  LOGIN_RATE_IP_MAX_ATTEMPTS=1000000 LOGIN_RATE_EMAIL_MAX_FAILURES=1000000 \
  WEB_CHAT_SEND_IP_MAX=1000000 WEB_CHAT_SEND_SESSION_MAX=1000000 \
  WEB_CHAT_READ_IP_MAX=1000000 WEB_CHAT_READ_SESSION_MAX=1000000 \
  CHAT_DISPATCH_ENABLED=false CHAT_BATCH_WINDOW_MS=300 \
  N8N_WEBHOOK_URL="http://127.0.0.1:$PROXY_PORT/n8n/webhook/vantegrate-chat-assistant" \
  N8N_WEBHOOK_TOKEN="$T28_WEBHOOK_TOKEN" N8N_TIMEOUT_MS=120000 \
  CHAT_OPENROUTER_URL="http://127.0.0.1:$STUB_PORT" CHAT_OPENROUTER_KEY="t28-stand-in-key-0123456789abcdef" \
  "$BIN" serve >"$WORK/api.log" 2>&1 &
API_PID=$!
for _ in $(seq 1 60); do curl -fsS -m 3 -o /dev/null "http://127.0.0.1:$API_PORT/readyz" 2>/dev/null && break; sleep 0.5; done
curl -fsS -m 5 -o /dev/null "http://127.0.0.1:$API_PORT/readyz"

echo "[t28] starting $N8N_IMAGE and importing the flow"
N8N_ENV=(-e DB_TYPE=postgresdb -e DB_POSTGRESDB_HOST="$PG" -e DB_POSTGRESDB_DATABASE=n8n
  -e DB_POSTGRESDB_USER=postgres -e DB_POSTGRESDB_PASSWORD=t28-postgres
  -e N8N_ENCRYPTION_KEY=t28-test-only -e N8N_DIAGNOSTICS_ENABLED=false
  -e N8N_VERSION_NOTIFICATIONS_ENABLED=false -e N8N_TEMPLATES_ENABLED=false
  -e N8N_PERSONALIZATION_ENABLED=false
  # Production keeps the defaults (1 hour, 15 minutes); short here to see the erasing happen.
  -e EXECUTIONS_DATA_HARD_DELETE_BUFFER=0 -e EXECUTIONS_DATA_PRUNE_HARD_DELETE_INTERVAL=1)
node "$ROOT/scripts/n8n/chat-assistant-credentials.mjs" "$PG" >"$WORK/credentials.json"
# The test talks http on its own port under vg.test. Only this temporary copy is adapted; the
# shipped file keeps https and the placeholder.
sed -e "s/const ALLOWED_BASE_DOMAIN = '[^']*';/const ALLOWED_BASE_DOMAIN = 'vg.test';/" \
  -e "s/const SCHEME = 'https';/const SCHEME = 'http';/" \
  -e "s/const PORT = '';/const PORT = ':$PROXY_PORT';/" "$FLOW_FILE" >"$WORK/flow.json"
chmod 755 "$WORK"
chmod 644 "$WORK/flow.json" "$WORK/credentials.json"
limit 300 docker run --rm --network "$NET" "${N8N_ENV[@]}" -v "$WORK:/t28:ro" --entrypoint sh "$N8N_IMAGE" -c \
  'n8n import:credentials --input=/t28/credentials.json && n8n import:workflow --input=/t28/flow.json && n8n publish:workflow --id=vgChatAssistant1' \
  >"$WORK/import.log" 2>&1 || { tail -n 30 "$WORK/import.log" >&2; exit 1; }
limit 120 docker run -d --name "$N8N" --network "$NET" -p 127.0.0.1:$N8N_PORT:5678 \
  --add-host acme.vg.test:host-gateway --add-host globex.vg.test:host-gateway \
  --add-host acme.vg.test.evil.test:host-gateway --add-host evil-vg.test:host-gateway \
  -v vg-t28-n8n-data:/home/node/.n8n "${N8N_ENV[@]}" "$N8N_IMAGE" >/dev/null
ready=0
for _ in $(seq 1 90); do
  # Registered once the webhook refuses a call without its key (404 before that).
  code="$(curl -s -m 5 -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$N8N_PORT/webhook/vantegrate-chat-assistant" || true)"
  if [[ "$code" == 401 || "$code" == 403 ]]; then ready=1; break; fi
  sleep 1
done
[[ $ready -eq 1 ]] || { echo "[t28] n8n did not activate the flow" >&2; exit 1; }

echo "[t28] running the scenarios"
T28_API_PORT=$API_PORT T28_STUB_PORT=$STUB_PORT T28_PROXY_PORT=$PROXY_PORT T28_N8N_PORT=$N8N_PORT \
  T28_PG="$PG" T28_N8N="$N8N" T28_FLOW="$FLOW_FILE" limit 1500 node "$ROOT/scripts/n8n/chat-assistant-test.mjs"
