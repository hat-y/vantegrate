#!/usr/bin/env bash
# Local VantiOS demo: same setup as scripts/e2e/run-e2e.sh (hardened throwaway DB, migrate + seed-dev
# acme/globex/bravik, API as the non-superuser app role, next dev) but it KEEPS RUNNING until Ctrl+C.
# LLM: with CHAT_OPENROUTER_KEY set in your environment the real model is used (the URL defaults to
# https://openrouter.ai; CHAT_OPENROUTER_URL / CHAT_OPENROUTER_MODEL etc. are passed through too); otherwise scripts/dev/vantios-llm-stub.mjs
# (simulated model) is started on :3961.
# Env: VANTIOS_DEMO_STORAGE=1 turns on attachments (compose MinIO); VANTIOS_DEMO_KEEP_DB=1 keeps the database on exit; VANTIOS_DEMO_API_PORT (3948),
# VANTIOS_DEMO_WEB_PORT (3000), VANTIOS_DEMO_STUB_PORT (3961); lib-db.sh overrides apply.
# Only processes started here are stopped (own process groups); a busy port aborts with a message.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
API_PORT="${VANTIOS_DEMO_API_PORT:-3948}"
WEB_PORT="${VANTIOS_DEMO_WEB_PORT:-3000}"
STUB_PORT="${VANTIOS_DEMO_STUB_PORT:-3961}"
HOST=127.0.0.1
# shellcheck source=../contracts/lib-db.sh
source "$REPO_ROOT/scripts/contracts/lib-db.sh"

# Watchdog mode (started by the demo itself, in its own process group): when the demo process
# disappears in any way, even SIGKILL where no trap runs, stop the server groups and drop the
# database. Arguments: <demo pid> <db name> <keep db 0|1> <server group leader pids...>
if [[ "${1:-}" == "--watch" ]]; then
  parent="$2" db="$3" keep="$4"
  shift 4
  while kill -0 "$parent" 2>/dev/null; do sleep 1; done
  for pid in "$@"; do kill -- "-$pid" 2>/dev/null || true; done
  sleep 3
  for pid in "$@"; do kill -9 -- "-$pid" 2>/dev/null || true; done
  [[ "$keep" == "1" ]] || drop_database "$db" >/dev/null 2>&1 || true
  exit 0
fi
DB_NAME="vantios_demo_$(date +%s)_$$"
LOG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/vantios-demo.XXXXXX")"
API_PID=""
WEB_PID=""
STUB_PID=""
DB_CREATED=0

export PATH="$HOME/.cargo/bin:$PATH"
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-1.100.1}"
export MISE_AUTO_INSTALL=0

# Dev-only fixtures (same as the e2e).
JWT_SECRET="e2e-secret-that-is-at-least-32-chars-long-0123"
DEMO_PASSWORD="E2e-Seed-Pass-1!"
ADMIN_EMAIL="admin@bravik.example.test"
OPERATOR_EMAIL="operator@bravik.example.test"

stop_group() {
  local pid="$1"
  [[ -n "$pid" ]] || return 0
  kill -- "-$pid" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
  kill -9 -- "-$pid" 2>/dev/null || true
}

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  echo
  echo "[demo] stopping..."
  stop_group "$WEB_PID"
  stop_group "$API_PID"
  stop_group "$STUB_PID"
  if [[ $DB_CREATED -eq 1 ]]; then
    if [[ "${VANTIOS_DEMO_KEEP_DB:-}" == "1" ]]; then
      echo "[demo] kept database $DB_NAME (VANTIOS_DEMO_KEEP_DB=1)"
    elif drop_database "$DB_NAME"; then
      echo "[demo] dropped database $DB_NAME"
    else
      echo "[demo] WARNING: could not drop $DB_NAME" >&2
    fi
  fi
  echo "[demo] logs at $LOG_DIR"
  [[ $rc -eq 130 || $rc -eq 143 ]] && rc=0
  exit $rc
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

port_busy() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

USE_STUB=1
[[ -n "${CHAT_OPENROUTER_KEY:-}" ]] && USE_STUB=0

ports=("$API_PORT" "$WEB_PORT")
[[ $USE_STUB -eq 1 ]] && ports+=("$STUB_PORT")
for port in "${ports[@]}"; do
  if port_busy "$port"; then
    echo "[demo] port $port is already in use; free it or override VANTIOS_DEMO_API_PORT / VANTIOS_DEMO_WEB_PORT / VANTIOS_DEMO_STUB_PORT" >&2
    exit 1
  fi
done

MIGRATOR_URL="postgres://$MIGRATOR_ROLE:$MIGRATOR_PASSWORD@$PGHOST_NAME:$PGPORT_NAME/$DB_NAME"
APP_URL="postgres://$APP_ROLE:$APP_ROLE_PASSWORD@$PGHOST_NAME:$PGPORT_NAME/$DB_NAME"

ensure_postgres
echo "[demo] creating database $DB_NAME (owner $MIGRATOR_ROLE, hardened)"
create_hardened_database "$DB_NAME"
DB_CREATED=1

echo "[demo] building the API"
cd "$REPO_ROOT/backend"
cargo build --locked --quiet -p vantegrate-core-api
BIN="$REPO_ROOT/backend/target/debug/vantegrate-core-api"

echo "[demo] migrating (as $MIGRATOR_ROLE)"
MIGRATION_DATABASE_URL="$MIGRATOR_URL" "$BIN" migrate
echo "[demo] seeding acme, globex and bravik (as $MIGRATOR_ROLE)"
MIGRATION_DATABASE_URL="$MIGRATOR_URL" SEED_PASSWORD="$DEMO_PASSWORD" \
SEED_TENANTS_DIR="$REPO_ROOT/tenants" "$BIN" seed-dev

wait_ready() {
  local name="$1" pid="$2" url="$3" log="$4" tries="$5"
  for _ in $(seq 1 "$tries"); do
    if ! kill -0 "$pid" 2>/dev/null; then echo "[demo] $name exited early:" >&2; tail -n 80 "$log" >&2; exit 1; fi
    if curl -fsS --max-time 5 -o /dev/null "$url" 2>/dev/null; then return 0; fi
    sleep 0.5
  done
  echo "[demo] $name not ready ($url):" >&2; tail -n 80 "$log" >&2; exit 1
}

LLM_ENV=()
if [[ $USE_STUB -eq 1 ]]; then
  echo "[demo] starting the simulated LLM on $HOST:$STUB_PORT"
  VANTIOS_STUB_PORT="$STUB_PORT" perl -e 'setpgrp(0, 0); exec @ARGV' node "$REPO_ROOT/scripts/dev/vantios-llm-stub.mjs" \
    >"$LOG_DIR/llm-stub.log" 2>&1 &
  STUB_PID=$!
  disown "$STUB_PID"
  for _ in $(seq 1 40); do
    kill -0 "$STUB_PID" 2>/dev/null || { echo "[demo] LLM stub exited early:" >&2; cat "$LOG_DIR/llm-stub.log" >&2; exit 1; }
    grep -q listening "$LOG_DIR/llm-stub.log" 2>/dev/null && break
    sleep 0.25
  done
  LLM_ENV=("CHAT_OPENROUTER_URL=http://$HOST:$STUB_PORT" "CHAT_OPENROUTER_KEY=demo-stub-key-0123456789abcdef")
  LLM_MODE="SIMULADO (stub local en :$STUB_PORT, respuestas marcadas '(Modelo simulado)')"
else
  # Real model: pass the caller's CHAT_OPENROUTER_* through (never printed).
  for v in $(compgen -e | grep '^CHAT_OPENROUTER_' || true); do
    LLM_ENV+=("$v=${!v}")
  done
  LLM_MODE="REAL (OpenRouter, CHAT_OPENROUTER_KEY del entorno)"
fi

# Invitation and recovery emails (user-onboarding S3): forward the caller's SMTP_* settings ONLY
# when they are set (the real mailbox, always: there is no fake mode here); never printed. Without
# them the API starts with the mailer not configured. The links point at this demo's web port.
# Default kept in its own variable: inside ${VAR:-...} the `}` of `{slug}` would close the expansion.
DEFAULT_WEB_URL_TEMPLATE="http://{slug}.localhost:$WEB_PORT"
MAIL_ENV=("PUBLIC_WEB_URL_TEMPLATE=${PUBLIC_WEB_URL_TEMPLATE:-$DEFAULT_WEB_URL_TEMPLATE}")
for v in SMTP_HOST SMTP_PORT SMTP_USERNAME SMTP_PASSWORD SMTP_FROM SMTP_SECURITY SMTP_TIMEOUT_MS; do
  if [[ -n "${!v:-}" ]]; then MAIL_ENV+=("$v=${!v}"); fi
done

# Object storage for VantiOS attachments (vantios-knowledge S8/S9): off unless VANTIOS_DEMO_STORAGE=1,
# then the compose MinIO with the same dev defaults as scripts/contracts/run-rust.sh (the bucket is
# created idempotently). Without it the paperclip stays hidden (storage not configured).
STORAGE_ENV=()
if [[ "${VANTIOS_DEMO_STORAGE:-}" == 1 ]]; then
  S3_ENDPOINT="${STORAGE_S3_ENDPOINT:-http://127.0.0.1:9000}"
  if ! curl -fsS --max-time 5 "$S3_ENDPOINT/minio/health/ready" >/dev/null 2>&1; then
    echo "[demo] starting the compose MinIO (docker compose up -d minio)"
    (cd "$REPO_ROOT" && docker compose up -d --wait minio >/dev/null) \
      || { echo "[demo] could not start MinIO (is OrbStack running?)" >&2; exit 1; }
  fi
  (cd "$REPO_ROOT" && docker compose run --rm minio-init >/dev/null 2>&1) \
    || { echo "[demo] minio-init (bucket creation) failed" >&2; exit 1; }
  STORAGE_ENV=("STORAGE_S3_ENDPOINT=$S3_ENDPOINT"
    "STORAGE_S3_BUCKET=${STORAGE_S3_BUCKET:-vantegrate-dev}"
    "STORAGE_S3_ACCESS_KEY_ID=${STORAGE_S3_ACCESS_KEY_ID:-${MINIO_ROOT_USER:-minio_dev_user}}"
    "STORAGE_S3_SECRET_ACCESS_KEY=${STORAGE_S3_SECRET_ACCESS_KEY:-${MINIO_ROOT_PASSWORD:-minio_dev_secret}}")
  echo "[demo] attachments: object storage on $S3_ENDPOINT"
fi

echo "[demo] starting the API on $HOST:$API_PORT as $APP_ROLE"
env -u N8N_ARCONTE_WEBHOOK_URL -u N8N_PROVIDER_TOKEN -u N8N_PROVIDER_HMAC_KEY -u CHANNEL_SECRETS_KEY \
  -u CHAT_OPENROUTER_URL -u CHAT_OPENROUTER_KEY -u META_GRAPH_BASE_URL \
  -u STORAGE_S3_ENDPOINT -u STORAGE_S3_BUCKET -u STORAGE_S3_ACCESS_KEY_ID -u STORAGE_S3_SECRET_ACCESS_KEY \
  -u SMTP_HOST -u SMTP_PORT -u SMTP_USERNAME -u SMTP_PASSWORD -u SMTP_FROM -u SMTP_SECURITY \
  -u SMTP_TIMEOUT_MS -u PUBLIC_WEB_URL_TEMPLATE \
  ${LLM_ENV[@]+"${LLM_ENV[@]}"} ${STORAGE_ENV[@]+"${STORAGE_ENV[@]}"} "${MAIL_ENV[@]}" \
  DATABASE_URL="$APP_URL" BIND_ADDR="$HOST:$API_PORT" BASE_DOMAIN=localhost LOG_FILTER=info \
  JWT_SECRET="$JWT_SECRET" DATABASE_POOL_MAX=8 SHUTDOWN_DRAIN_SECS=5 \
  LOGIN_RATE_IP_MAX_ATTEMPTS=1000000 LOGIN_RATE_EMAIL_MAX_FAILURES=1000000 \
  CHAT_DISPATCH_ENABLED=false \
  N8N_WEBHOOK_URL="http://$HOST:1/webhook/chat" CHAT_BATCH_WINDOW_MS=600000 \
  WEB_CHAT_SEND_IP_MAX=1000000 WEB_CHAT_SEND_SESSION_MAX=1000000 \
  WEB_CHAT_READ_IP_MAX=1000000 WEB_CHAT_READ_SESSION_MAX=1000000 \
  perl -e 'setpgrp(0, 0); exec @ARGV' "$BIN" serve >"$LOG_DIR/api.log" 2>&1 &
API_PID=$!
disown "$API_PID"
wait_ready "API" "$API_PID" "http://$HOST:$API_PORT/readyz" "$LOG_DIR/api.log" 60

echo "[demo] starting next dev on :$WEB_PORT (BACK_URL=http://$HOST:$API_PORT)"
cd "$REPO_ROOT/apps/web"
env BACK_URL="http://$HOST:$API_PORT" JWT_SECRET="$JWT_SECRET" NEXT_TELEMETRY_DISABLED=1 \
  perl -e 'setpgrp(0, 0); exec @ARGV' ./node_modules/.bin/next dev -H "$HOST" -p "$WEB_PORT" >"$LOG_DIR/web.log" 2>&1 &
WEB_PID=$!
disown "$WEB_PID"
wait_ready "next dev" "$WEB_PID" "http://$HOST:$WEB_PORT/api/health" "$LOG_DIR/web.log" 240

# Warm up the first routes (next dev compiles on demand).
curl -sS --max-time 120 -o /dev/null --resolve "bravik.localhost:$WEB_PORT:$HOST" \
  "http://bravik.localhost:$WEB_PORT/login" || true

perl -e 'setpgrp(0, 0); exec @ARGV' bash "$REPO_ROOT/scripts/dev/vantios-demo.sh" --watch \
  "$$" "$DB_NAME" "${VANTIOS_DEMO_KEEP_DB:-0}" "$WEB_PID" "$API_PID" ${STUB_PID:+"$STUB_PID"} \
  >/dev/null 2>&1 &

cat <<BANNER

==================== VantiOS demo lista ====================
 URL:        http://bravik.localhost:$WEB_PORT
 Admin (con VantiOS):      $ADMIN_EMAIL
 Operador de Sellium (sin VantiOS): $OPERATOR_EMAIL
 Contraseña (fixture dev): $DEMO_PASSWORD
 LLM:        $LLM_MODE
 Logs:       $LOG_DIR  (api.log, web.log$([[ $USE_STUB -eq 1 ]] && echo ", llm-stub.log"))
 Base:       $DB_NAME$([[ "${VANTIOS_DEMO_KEEP_DB:-}" == "1" ]] && echo " (se conserva)" || echo " (se borra al salir)")

 Ctrl+C para cortar
============================================================
BANNER

while true; do
  # The servers run in their own process groups (setpgrp), so if whatever launched this script
  # dies without signalling it, nobody else stops them: once orphaned (parent is init), clean up.
  if [[ "$(ps -o ppid= -p $$ | tr -d ' ')" == "1" ]]; then
    echo "[demo] the launcher went away; stopping the demo" >&2
    exit 0
  fi
  for pid in "$API_PID" "$WEB_PID" ${STUB_PID:+"$STUB_PID"}; do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "[demo] a server process ($pid) died; see logs in $LOG_DIR" >&2
      exit 1
    fi
  done
  sleep 1
done
