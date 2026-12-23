#!/usr/bin/env bash
# Playwright e2e of apps/web against the Rust backend (T54, S2, S32), black box through a real browser:
#   throwaway database (lib-db.sh, owned by vantegrate_migrator + hardened) -> migrate + seed-dev
#   (tenants/acme, globex, bravik) as vantegrate_migrator -> `vantegrate-core-api serve` as the
#   NON-superuser vantegrate_app role (BASE_DOMAIN=localhost, CHAT_DISPATCH_ENABLED=false, login and
#   web-chat limits effectively off, bot batch window far away so no bot job fires) -> `next dev` with
#   BACK_URL pointing at it and the SAME JWT_SECRET -> `playwright test` (apps/web/playwright.config.ts).
# Tenants are reached as http://<slug>.localhost:<web port> (Chromium resolves *.localhost); the
# public web-chat calls go straight to the API with a Host header.
# Always stops both servers (whole process groups) and drops the database; logs are kept on failure.
# The exit code is Playwright's (or the first setup failure).
# Env overrides: see lib-db.sh; E2E_API_PORT (3948), E2E_WEB_PORT (3950); extra arguments are passed
# to `playwright test` (e.g. scripts/e2e/run-e2e.sh auth).
# SMTP sink (user-onboarding): the API mails to the mailer crate's SMTP simulator (the smtp_sink
# example, on E2E_SMTP_PORT, default API port + 7) with fake credentials; every message lands as
# a JSON file in a directory handed to Playwright as E2E_MAIL_DIR (onboarding.spec.ts reads the
# invitation / recovery link there). Links point at the e2e web server (PUBLIC_WEB_URL_TEMPLATE).
# No real mail server is ever reachable from this runner.
# LLM stub (VantiOS chat): the API never inherits CHAT_OPENROUTER_URL / CHAT_OPENROUTER_KEY. Only when
# BOTH E2E_LLM_STUB_URL and E2E_LLM_STUB_KEY are set they are handed to the API as CHAT_OPENROUTER_URL
# and CHAT_OPENROUTER_KEY (the vantios spec serves the stub itself), e.g.
#   E2E_LLM_STUB_URL=http://127.0.0.1:3961 E2E_LLM_STUB_KEY=e2e-stub-key-0123456789abcdef \
#     scripts/e2e/run-e2e.sh vantios
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
API_PORT="${E2E_API_PORT:-3948}"
WEB_PORT="${E2E_WEB_PORT:-3950}"
HOST=127.0.0.1
SMTP_PORT_E2E="${E2E_SMTP_PORT:-$((API_PORT + 7))}"
# shellcheck source=../contracts/lib-db.sh
source "$REPO_ROOT/scripts/contracts/lib-db.sh"
DB_NAME="e2e_rust_$(date +%s)_$$"
LOG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/e2e-rust.XXXXXX")"
API_PID=""
WEB_PID=""
SINK_PID=""

export PATH="$HOME/.cargo/bin:$PATH"
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-1.100.1}"
export MISE_AUTO_INSTALL=0

# Shared by the API (verifies the session JWT) and the web (its BFF verifies it locally too).
JWT_SECRET="e2e-secret-that-is-at-least-32-chars-long-0123"
E2E_PASSWORD="E2e-Seed-Pass-1!"

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  for pid in "$WEB_PID" "$API_PID" "$SINK_PID"; do
    [[ -n "$pid" ]] || continue
    kill -- "-$pid" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
    kill -9 -- "-$pid" 2>/dev/null || true
  done
  drop_database "$DB_NAME" \
    && echo "[e2e] dropped database $DB_NAME" || echo "[e2e] WARNING: could not drop $DB_NAME" >&2
  if [[ $rc -ne 0 ]]; then echo "[e2e] logs kept at $LOG_DIR" >&2; else rm -rf "$LOG_DIR"; fi
  exit $rc
}
trap cleanup EXIT INT TERM

MIGRATOR_URL="postgres://$MIGRATOR_ROLE:$MIGRATOR_PASSWORD@$PGHOST_NAME:$PGPORT_NAME/$DB_NAME"
APP_URL="postgres://$APP_ROLE:$APP_ROLE_PASSWORD@$PGHOST_NAME:$PGPORT_NAME/$DB_NAME"

# Fail early (before the slow steps) when a port is already taken: a stale server would answer
# the readiness probes and the suite would run against the wrong backend.
for port in "$API_PORT" "$WEB_PORT" "$SMTP_PORT_E2E"; do
  if curl -sS --max-time 2 -o /dev/null "http://$HOST:$port/" 2>/dev/null; then
    echo "[e2e] port $port is already in use (set E2E_API_PORT / E2E_WEB_PORT / E2E_SMTP_PORT)" >&2
    exit 1
  fi
done

ensure_postgres
echo "[e2e] creating database $DB_NAME (owner $MIGRATOR_ROLE, hardened)"
create_hardened_database "$DB_NAME"

echo "[e2e] building the API"
cd "$REPO_ROOT/backend"
cargo build --locked --quiet -p vantegrate-core-api
cargo build --locked --quiet -p vantegrate-integration-tests --example smtp_sink
BIN="$REPO_ROOT/backend/target/debug/vantegrate-core-api"
SINK_BIN="$REPO_ROOT/backend/target/debug/examples/smtp_sink"
MAIL_DIR="$LOG_DIR/mail"

echo "[e2e] migrating (as $MIGRATOR_ROLE)"
MIGRATION_DATABASE_URL="$MIGRATOR_URL" "$BIN" migrate

echo "[e2e] seeding acme, globex and bravik (as $MIGRATOR_ROLE)"
MIGRATION_DATABASE_URL="$MIGRATOR_URL" SEED_PASSWORD="$E2E_PASSWORD" \
SEED_TENANTS_DIR="$REPO_ROOT/tenants" "$BIN" seed-dev

# Waits for a URL to answer 2xx; fails fast when the process died.
wait_ready() {
  local name="$1" pid="$2" url="$3" log="$4" tries="$5"
  for _ in $(seq 1 "$tries"); do
    if ! kill -0 "$pid" 2>/dev/null; then echo "[e2e] $name exited early:" >&2; tail -n 80 "$log" >&2; exit 1; fi
    if curl -fsS --max-time 5 -o /dev/null "$url" 2>/dev/null; then return 0; fi
    sleep 0.5
  done
  echo "[e2e] $name not ready ($url):" >&2; tail -n 80 "$log" >&2; exit 1
}

echo "[e2e] starting the SMTP sink on $HOST:$SMTP_PORT_E2E (mail dir $MAIL_DIR)"
mkdir -p "$MAIL_DIR"
perl -e 'setpgrp(0, 0); exec @ARGV' "$SINK_BIN" --port "$SMTP_PORT_E2E" --dir "$MAIL_DIR" \
  >"$LOG_DIR/smtp_sink.log" 2>&1 &
SINK_PID=$!
disown "$SINK_PID"
for _ in $(seq 1 40); do
  kill -0 "$SINK_PID" 2>/dev/null || { echo "[e2e] smtp_sink exited early:" >&2; cat "$LOG_DIR/smtp_sink.log" >&2; exit 1; }
  grep -q listening "$LOG_DIR/smtp_sink.log" 2>/dev/null && break
  sleep 0.25
done

# S29: one tenant created by the REAL `provision` command (as vantegrate_migrator), exactly as
# production creates it: the first admin gets an INVITATION e-mail (no password is ever printed), so
# provision needs the mailer: it runs against the SMTP sink started above, and the invitation lands
# in the mail dir where password.spec.ts reads it. The file is fixed, so the run is deterministic.
PROVISION_SLUG="e2e-provisioned"
E2E_PROVISIONED_EMAIL="first-admin@$PROVISION_SLUG.example.test"
mkdir -p "$LOG_DIR/provision"
cat >"$LOG_DIR/provision/$PROVISION_SLUG.toml" <<TOML
slug = "$PROVISION_SLUG"
name = "E2E Provisioned"
modules = []

[[profiles]]
slug = "default"
label = "Default"

[[permission_sets]]
key = "system_administrator"
label = "Administrador del sistema"
grants = ["setup:manage"]

[[users]]
email = "$E2E_PROVISIONED_EMAIL"
display_name = "First Admin"
profile = "default"
permission_sets = ["system_administrator"]
TOML
echo "[e2e] provisioning $PROVISION_SLUG (as $MIGRATOR_ROLE; invitation goes to the SMTP sink)"
MIGRATION_DATABASE_URL="$MIGRATOR_URL" BASE_DOMAIN=localhost \
SMTP_HOST="$HOST" SMTP_PORT="$SMTP_PORT_E2E" SMTP_SECURITY=none \
SMTP_USERNAME=sink-user SMTP_PASSWORD=sink-password-for-tests-only \
SMTP_FROM="Vantegrate <noreply@vantegrate.test>" \
PUBLIC_WEB_URL_TEMPLATE="http://{slug}.localhost:$WEB_PORT" \
  "$BIN" provision --file "$LOG_DIR/provision/$PROVISION_SLUG.toml" >"$LOG_DIR/provision.log" 2>&1 \
  || { echo "[e2e] provision failed:" >&2; cat "$LOG_DIR/provision.log" >&2; exit 1; }
if ! grep -rqs "$E2E_PROVISIONED_EMAIL" "$MAIL_DIR"; then
  echo "[e2e] provision sent no invitation to $E2E_PROVISIONED_EMAIL (mail dir $MAIL_DIR)" >&2
  exit 1
fi


echo "[e2e] starting the API on $HOST:$API_PORT as $APP_ROLE"
# Each server runs in its own process group (setpgrp): cleanup signals the whole group.
# The bot is wired to a dead address with a 10 min batch window: no bot job runs during the suite,
# so the web-chat conversation stays quiet until the operator takes control.
LLM_STUB_ENV=()
if [[ -n "${E2E_LLM_STUB_URL:-}" && -n "${E2E_LLM_STUB_KEY:-}" ]]; then
  LLM_STUB_ENV=("CHAT_OPENROUTER_URL=$E2E_LLM_STUB_URL" "CHAT_OPENROUTER_KEY=$E2E_LLM_STUB_KEY")
fi
env -u SMTP_HOST -u SMTP_PORT -u SMTP_SECURITY -u SMTP_USERNAME -u SMTP_PASSWORD -u SMTP_FROM \
  -u SMTP_TIMEOUT_MS -u PUBLIC_WEB_URL_TEMPLATE \
  -u N8N_ARCONTE_WEBHOOK_URL -u N8N_PROVIDER_TOKEN -u N8N_PROVIDER_HMAC_KEY -u CHANNEL_SECRETS_KEY \
  -u CHAT_OPENROUTER_URL -u CHAT_OPENROUTER_KEY -u META_GRAPH_BASE_URL \
  -u STORAGE_S3_ENDPOINT -u STORAGE_S3_BUCKET -u STORAGE_S3_ACCESS_KEY_ID -u STORAGE_S3_SECRET_ACCESS_KEY \
  ${LLM_STUB_ENV[@]+"${LLM_STUB_ENV[@]}"} \
  DATABASE_URL="$APP_URL" BIND_ADDR="$HOST:$API_PORT" BASE_DOMAIN=localhost LOG_FILTER=info \
  JWT_SECRET="$JWT_SECRET" DATABASE_POOL_MAX=8 SHUTDOWN_DRAIN_SECS=5 \
  LOGIN_RATE_IP_MAX_ATTEMPTS=1000000 LOGIN_RATE_EMAIL_MAX_FAILURES=1000000 \
  CHAT_DISPATCH_ENABLED=false \
  SMTP_HOST="$HOST" SMTP_PORT="$SMTP_PORT_E2E" SMTP_SECURITY=none \
  SMTP_USERNAME=sink-user SMTP_PASSWORD=sink-password-for-tests-only \
  SMTP_FROM="Vantegrate <noreply@vantegrate.test>" \
  PUBLIC_WEB_URL_TEMPLATE="http://{slug}.localhost:$WEB_PORT" \
  N8N_WEBHOOK_URL="http://$HOST:1/webhook/chat" CHAT_BATCH_WINDOW_MS=600000 \
  WEB_CHAT_SEND_IP_MAX=1000000 WEB_CHAT_SEND_SESSION_MAX=1000000 \
  WEB_CHAT_READ_IP_MAX=1000000 WEB_CHAT_READ_SESSION_MAX=1000000 \
  perl -e 'setpgrp(0, 0); exec @ARGV' "$BIN" serve >"$LOG_DIR/api.log" 2>&1 &
API_PID=$!
disown "$API_PID"
wait_ready "API" "$API_PID" "http://$HOST:$API_PORT/readyz" "$LOG_DIR/api.log" 60

echo "[e2e] starting next dev on :$WEB_PORT (BACK_URL=http://$HOST:$API_PORT)"
cd "$REPO_ROOT/apps/web"
env BACK_URL="http://$HOST:$API_PORT" JWT_SECRET="$JWT_SECRET" NEXT_TELEMETRY_DISABLED=1 \
  perl -e 'setpgrp(0, 0); exec @ARGV' ./node_modules/.bin/next dev -p "$WEB_PORT" >"$LOG_DIR/web.log" 2>&1 &
WEB_PID=$!
disown "$WEB_PID"
wait_ready "next dev" "$WEB_PID" "http://$HOST:$WEB_PORT/api/health" "$LOG_DIR/web.log" 240

# Warm up the routes the suite opens first (next dev compiles on demand; the first hit is slow and
# would eat the per-test timeout). Each tenant host goes through the real Host-based tenant lookup.
for slug in acme globex bravik "$PROVISION_SLUG"; do
  curl -sS --max-time 120 -o /dev/null --resolve "$slug.localhost:$WEB_PORT:$HOST" \
    "http://$slug.localhost:$WEB_PORT/login" || true
done

echo "[e2e] playwright test"
rc=0
E2E_WEB_PORT="$WEB_PORT" E2E_API_URL="http://$HOST:$API_PORT" E2E_PASSWORD="$E2E_PASSWORD" \
E2E_OUTPUT_DIR="$LOG_DIR/playwright-results" E2E_MAIL_DIR="$MAIL_DIR" \
E2E_PROVISIONED_SLUG="$PROVISION_SLUG" E2E_PROVISIONED_EMAIL="$E2E_PROVISIONED_EMAIL" \
  ./node_modules/.bin/playwright test "$@" || rc=$?
exit $rc
