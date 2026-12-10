# Operations: Rust backend (vantegrate-core-api)

Deploys the same way braviktools-back does today: Docker on the shared OCI VM, image in OCIR pinned by digest, Postgres in the same stack, the platform's Caddy as the edge, SSH deploy from GitHub Actions. **One API instance only** (rate limits and the tenant cache are per process, S18).

| Piece | File |
|---|---|
| Image | `backend/Dockerfile` (context `backend/`) |
| Stack | `ops/compose/docker-compose.prod.yml` (`core-api`, `postgres`, one-shots `migrate` and `provision` under profile `tools`) |
| Variables template | `ops/compose/vars.template` -> `/opt/vantegrate-core/vars.env` on the VM |
| CD | `.github/workflows/backend-cd.yml` (manual dispatch or `backend-v*` tag; never on branch pushes) |

## Build

```sh
docker build -f backend/Dockerfile -t vantegrate-core-api:local backend
docker run --rm vantegrate-core-api:local migrate   # fails fast on a missing MIGRATION_DATABASE_URL
```

Migrations are embedded in the binary (`sqlx::migrate!`), so the image needs no SQL files. Runs as uid 10001, CA certificates included, `HEALTHCHECK` on `/readyz`. Commands: `serve` (default), `migrate`, `provision`, `seed-dev` (dev only).

## First deploy on the VM

1. DNS and TLS for `BASE_DOMAIN` and `*.BASE_DOMAIN` (tenants live at `<slug>.<BASE_DOMAIN>`, S10): see open questions.
2. Run the CD once (workflow dispatch). It syncs the compose and `backend/db` to `/opt/vantegrate-core`, creates `vars.env` from the template and stops. Fill `vars.env` (below) and run it again.
3. Postgres initdb runs `backend/db/bootstrap.sql` on the first start of an empty volume: it creates `vantegrate_migrator` (DDL, CI/CD only) and `vantegrate_app` (runtime, NOBYPASSRLS) with the passwords from `vars.env`. For an external Postgres, run it yourself as superuser:
   ```sh
   psql -w -X -v ON_ERROR_STOP=1 -d vantegrate \
        -v migrator_password="$VANTEGRATE_MIGRATOR_PASSWORD" \
        -v app_password="$VANTEGRATE_APP_PASSWORD" -f backend/db/bootstrap.sql
   ```
4. CD runs `migrate` before swapping the API, then `up -d --no-deps core-api` and waits for the healthcheck.

## Day-to-day commands (on the VM, in `/opt/vantegrate-core`)

```sh
C="sudo docker compose --env-file vars.env -f docker-compose.prod.yml"
$C pull core-api
$C --profile tools run --rm migrate                  # DDL as vantegrate_migrator
$C --profile tools run --rm provision --file /tenants/<slug>.toml   # see below
$C up -d --no-deps core-api                          # serve
$C logs -f core-api
```

**provision** (L187 decision 3): idempotent, creates the tenant, its first admin with a one-time password (printed once on stdout; keep it out of CI logs), licences, grants and navigation. Copy the production `deploy/tenants/<slug>.toml` (no `dev_fixture`; the file name must be `<slug>.toml`) to `/opt/vantegrate-core/tenants/` first; the compose mounts `./tenants` read-only at `/tenants`. The first tenant is `bravik-tool` (`deploy/tenants/bravik-tool.toml` in the repository; copy it as `/opt/vantegrate-core/tenants/bravik-tool.toml`). The CD does not sync tenant files: copy them by hand (they hold no secrets).

## Variables and secrets

All names are in `ops/compose/docker-compose.prod.yml`; real values only in `/opt/vantegrate-core/vars.env` (mode 0640).

Required: `CORE_API_IMAGE` (written by CD), `POSTGRES_PASSWORD`, `VANTEGRATE_MIGRATOR_PASSWORD`, `VANTEGRATE_APP_PASSWORD`, `DATABASE_URL` (role `vantegrate_app`), `MIGRATION_DATABASE_URL` (role `vantegrate_migrator`), `JWT_SECRET` (>= 32 chars; shared with whatever else verifies the tokens), `BASE_DOMAIN` (bare domain, no scheme/port).

Optional: `TRUSTED_PROXIES` (set it to the Caddy address/CIDR on the edge network, otherwise all users share one rate-limit bucket), `N8N_PROVIDER_TOKEN`, `N8N_PROVIDER_HMAC_KEY`, `CHANNEL_SECRETS_KEY` (+ `_KEY_ID`, `_PREVIOUS_KEYS` for rotation), `N8N_WEBHOOK_URL`, `N8N_ARCONTE_WEBHOOK_URL`, `CHAT_OPENROUTER_*`, `META_GRAPH_BASE_URL` (https), `STORAGE_S3_*`, plus the tuning knobs (limits, timeouts, `CHAT_*`, `WEB_CHAT_*`) whose defaults are already in the compose. `SEED_PASSWORD` / `SEED_TENANTS_DIR` belong to `seed-dev` and are never set in production.

GitHub secrets (create them in this repository; same names and values as braviktools-back): `OCIR_REGION`, `OCIR_NAMESPACE`, `OCIR_USERNAME`, `OCIR_AUTH_TOKEN`, `VM_HOST`, `VM_USER`, `SSH_PRIVATE_KEY`. Optional variables: `IMAGE_NAME`, `BACKEND_PUBLIC_HOST`. Runtime secrets are not stored in GitHub.

Generation (hex keeps the DB passwords URL-safe for `DATABASE_URL`):

```sh
openssl rand -hex 32      # JWT_SECRET
openssl rand -hex 32      # N8N_PROVIDER_TOKEN (>= 20 chars required by the gate)
openssl rand -hex 32      # N8N_PROVIDER_HMAC_KEY (hex, 32+ chars; leave unset to run bearer-only)
openssl rand -base64 32   # CHANNEL_SECRETS_KEY (base64 of exactly 32 bytes; losing it makes stored channel credentials unreadable)
openssl rand -hex 24      # POSTGRES_PASSWORD, VANTEGRATE_MIGRATOR_PASSWORD, VANTEGRATE_APP_PASSWORD (one run each)
```

Then `DATABASE_URL=postgres://vantegrate_app:<app password>@postgres:5432/vantegrate` and `MIGRATION_DATABASE_URL=postgres://vantegrate_migrator:<migrator password>@postgres:5432/vantegrate`. The passwords are only read by initdb on the first start; changing them later needs `ALTER ROLE` (re-run `bootstrap.sql`, it is idempotent).

## Rollback

CD stores the previous image in `/opt/vantegrate-core/.previous_image` and restores it if the deploy fails. Migrations are forward-only and run before the swap, so keep them expand/contract compatible with the previous image.
