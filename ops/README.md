# Operations: Rust backend (vantegrate-core-api)

Deploys the same way braviktools-back does today: Docker on the shared OCI VM, image in OCIR pinned by digest, Postgres in the same stack, the platform's Caddy as the edge, SSH deploy from GitHub Actions. **One API instance only** (rate limits and the tenant cache are per process, S18).

| Piece | File |
|---|---|
| Image | `backend/Dockerfile` (context `backend/`) |
| Stack | `ops/compose/docker-compose.prod.yml` (`core-api`, `postgres`, one-shots `migrate` and `provision` under profile `tools`) |
| Variables template | `ops/compose/vars.template` -> `/opt/vantegrate-core/vars.env` on the VM |
| CD | `.github/workflows/backend-cd.yml` (manual dispatch or `backend-v*` tag; never on branch pushes) |
| Web image | `apps/web/Dockerfile` (context `apps/web`; Next standalone, port 3000, healthcheck `/api/health`) |
| Web service | `web` in the same compose (alias `vantegrate-web` on `vantegrate_default`, image `WEB_IMAGE`) |
| Web CD | `.github/workflows/web-cd.yml` (manual dispatch or `web-v*` tag; deploys only `web`) |
| Platform Caddy (all sites) | `ops/platform/Caddyfile`, deployed by `.github/workflows/platform-cd.yml`, checked on PRs by `.github/workflows/platform.yml` (see "Platform Caddy") |
| Tenant-host routing notes | `ops/caddy/tenant-host.caddy` (comments only; the site block lives in `ops/platform/Caddyfile`) |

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

## Web on the tenant host (apps/web)

The new web is served on the same host as the API (`<slug>.my.<domain>`, e.g. `bravik.my.vantegrateos.com`): its BFF forwards the browser `Host` to the API (the tenant is resolved from it) and its cookies are host-only. Caddy splits the host by path:

- API (`core-api:3000`): `/api/v1/*`, `/readyz`, `/livez`, `/webhooks/meta/*`, the public web chat and n8n paths (`/api/chat/send`, `GET /api/chat/messages`, `/api/chat/needs-human`, `/api/chat/display-name`), `/api/chat/folders/*`, `/api/chat/folder-rules*`, Rust-only conversation actions, the public catalog, `/api/customers/from-agent`, `/api/admin/products/*`, `/api/assistant-runtime-configs*`, `/api/core/media/*`.
- Web (`vantegrate-web:3000`): everything else. Names both define under `/api/chat/*` (`conversations*`, `operators`, `views/counts`, `folders`) belong to the web (cookie session through the BFF); the exact-path pairs `/api/chat/messages` vs `/messages/{id}` and `/api/chat/display-name` vs `/display-name/{id}` split by path alone. The full table and rationale are in the header of `ops/caddy/tenant-host.caddy`.

The Caddy site block is in `ops/platform/Caddyfile` (see "Platform Caddy"); `ops/caddy/tenant-host.caddy` only keeps the routing rationale.

Deploy: run `backend-cd` first (the API must be healthy), then `web-cd`. `web-cd` builds `apps/web/Dockerfile` (native build on the runner; only the runtime stage, a prebuilt `sharp` install, is emulated for an arm64 VM), pins the image by digest, writes `WEB_IMAGE` in `vars.env`, copies the compose and runs `up -d --no-deps web` (the API is not recreated), then smoke-tests `https://<host>/api/health` (web), `/readyz` (API) and `/login`. Variables (`/opt/vantegrate-core/vars.env`): `WEB_IMAGE` (written by CD), `JWT_SECRET` (the same value as the API), `BACK_URL` (default `http://core-api:3000`, host-only), optional `SESSION_TTL_SECONDS`, `REFRESH_TTL_SECONDS`, `ASSISTANT_RUNTIME_TENANT_ID`, `ASSISTANT_RUNTIME_BOT_ID`. `TRUST_FORWARDED_HOST` stays unset because Caddy keeps the browser `Host`. Optional repo variables: `WEB_IMAGE_NAME`, `WEB_PUBLIC_HOST`. Rollback: the previous image is in `.previous_web_image` and is restored on failure (first deploy: `web` is stopped).

The web passes the person's address to the API (`X-Forwarded-For`), which counts logins by it only when the `web` container is covered by `TRUSTED_PROXIES`; otherwise everyone who signs in through the page shares one budget.

## Platform Caddy

The shared Caddy of the VM (container `platform-caddy-1`, compose project `platform`, which also holds the certificates in the `caddy_data` volume) belongs to this repository. `ops/platform/Caddyfile` is the single source of truth for **every** site it serves (`*.my.vantegrateos.com` tenants, `demo`, `braviktools`, `patagoniavoz`, `htglobal`, `usaautopartsexport`), with literal host names. braviktools-back no longer renders or applies it.

- **Deploy:** change `ops/platform/Caddyfile` in a PR (the `platform` check runs `caddy validate` with the pinned image), merge to `main`; `platform-cd` (or Actions › platform-cd › Run workflow, behind the `production` environment) validates it inside the container, backs the live file up to `/opt/platform/backups/Caddyfile.<UTC>`, writes it over `/opt/platform/Caddyfile` with `cat >`, runs `caddy reload` and smoke-tests every host over HTTPS; on a failed reload or smoke it restores the backup and fails.
- **Never edit `/opt/platform/Caddyfile` by hand** (the next run overwrites it). The file is a single-file bind mount: if you ever must touch it, write with `cat >`, never `mv` or `sed -i` (that changes the inode and the container keeps the old file).
- `platform-cd` only deploys the Caddyfile: it never runs compose up/down, never removes orphans or volumes. Keep the pinned Caddy digest in `platform.yml` and `platform-cd.yml` equal to the VM's `CADDY_IMAGE`.
- `demo.vantegrateos.com` redirects (302) to `bravik.my.vantegrateos.com`.

## Day-to-day commands (on the VM, in `/opt/vantegrate-core`)

```sh
C="sudo docker compose --env-file vars.env -f docker-compose.prod.yml"
$C pull core-api
$C --profile tools run --rm migrate                  # DDL as vantegrate_migrator
$C --profile tools run --rm provision --file /tenants/<slug>.toml   # see below
$C up -d --no-deps core-api                          # serve
$C up -d --no-deps web                               # apps/web (WEB_IMAGE must be set; web-cd does this)
$C logs -f core-api
```

**provision** (L187 decision 3): idempotent, creates the tenant, licences, grants and navigation, and e-mails an invitation (the same one Setup sends: link valid 48 h; redeeming it sets the password) to every user it creates; no password exists anywhere. It needs `SMTP_USERNAME`/`SMTP_PASSWORD` (and the other `SMTP_*`), `BASE_DOMAIN` and `PUBLIC_WEB_URL_TEMPLATE` from the vars file (the compose service passes them, on the `edge` network for outbound SMTP) and refuses to start, before writing anything, without a mailer. stdout is `invited<TAB>email` per mail sent; if a mail fails it is listed on stderr, the exit is non-zero, and running `provision` again re-invites exactly the users who never redeemed and have no live link. Copy the production `deploy/tenants/<slug>.toml` (no `dev_fixture`; the file name must be `<slug>.toml`) to `/opt/vantegrate-core/tenants/` first; the compose mounts `./tenants` read-only at `/tenants`. The first tenant is `bravik` (`deploy/tenants/bravik.toml` in the repository; copy it as `/opt/vantegrate-core/tenants/bravik.toml`). The CD does not sync tenant files: copy them by hand (they hold no secrets).

## Variables and secrets

All names are in `ops/compose/docker-compose.prod.yml`; real values only in `/opt/vantegrate-core/vars.env` (mode 0640).

Required: `CORE_API_IMAGE` (written by CD), `POSTGRES_PASSWORD`, `VANTEGRATE_MIGRATOR_PASSWORD`, `VANTEGRATE_APP_PASSWORD`, `DATABASE_URL` (role `vantegrate_app`), `MIGRATION_DATABASE_URL` (role `vantegrate_migrator`), `JWT_SECRET` (>= 32 chars; shared with whatever else verifies the tokens), `BASE_DOMAIN` (bare domain, no scheme/port).

Optional: `TRUSTED_PROXIES` (set it to the CIDR of the edge network, which covers Caddy and the web; otherwise all users share one rate-limit bucket), `CORS_ALLOWED_ORIGINS` (comma-separated exact origins, e.g. `https://braviktools.vantegrateos.com`, allowed to call the public catalog and web chat from a browser; unset = no CORS, see ADR D69), `N8N_PROVIDER_TOKEN`, `N8N_PROVIDER_HMAC_KEY`, `CHANNEL_SECRETS_KEY` (+ `_KEY_ID`, `_PREVIOUS_KEYS` for rotation), `N8N_WEBHOOK_URL`, `N8N_WEBHOOK_TOKEN` (sent as `Authorization: Bearer` on every call to the chat flow; set the same value in the flow's webhook credential, and add it to `vars.env` by hand: `configure-env` does not write it), `CHAT_OPENROUTER_*` (Arconte reads documents with them: without `CHAT_OPENROUTER_KEY` reading is off; a company's own credential replaces only the key), `META_GRAPH_BASE_URL` (https), `STORAGE_S3_*`, plus the tuning knobs (limits, timeouts, `CHAT_*`, `WEB_CHAT_*`) whose defaults are already in the compose. `SEED_PASSWORD` / `SEED_TENANTS_DIR` belong to `seed-dev` and are never set in production.

GitHub secrets (create them in this repository; same names and values as braviktools-back): `OCIR_REGION`, `OCIR_NAMESPACE`, `OCIR_USERNAME`, `OCIR_AUTH_TOKEN`, `VM_HOST`, `VM_USER`, `SSH_PRIVATE_KEY`. Optional variables: `IMAGE_NAME`, `BACKEND_PUBLIC_HOST`. Runtime secrets are not stored in GitHub.

Generation (hex keeps the DB passwords URL-safe for `DATABASE_URL`):

```sh
openssl rand -hex 32      # JWT_SECRET
openssl rand -hex 32      # N8N_PROVIDER_TOKEN (>= 20 chars required by the gate)
openssl rand -hex 32      # N8N_PROVIDER_HMAC_KEY (hex, 32+ chars; leave unset to run bearer-only)
openssl rand -hex 32      # N8N_WEBHOOK_TOKEN (>= 20 chars; optional)
openssl rand -base64 32   # CHANNEL_SECRETS_KEY (base64 of exactly 32 bytes; losing it makes stored channel credentials unreadable)
openssl rand -hex 24      # POSTGRES_PASSWORD, VANTEGRATE_MIGRATOR_PASSWORD, VANTEGRATE_APP_PASSWORD (one run each)
```

Then `DATABASE_URL=postgres://vantegrate_app:<app password>@postgres:5432/vantegrate` and `MIGRATION_DATABASE_URL=postgres://vantegrate_migrator:<migrator password>@postgres:5432/vantegrate`. The passwords are only read by initdb on the first start; changing them later needs `ALTER ROLE` (re-run `bootstrap.sql`, it is idempotent).

## Request limits and origin check

Counters live in the API process: **every budget is per instance** (two instances allow twice as much, a restart forgets them). Exceeding one answers 429 `RATE_LIMITED` with `Retry-After`. Defaults apply when unset; to change one in production, set it in the compose variables.

| Variable | Default | What it counts, per window |
| --- | --- | --- |
| `WEBHOOK_RATE_WINDOW_SECS` | 60 | Window of the three below |
| `WEBHOOK_AUTH_FAIL_IP_MAX` | 30 | Refused signature or token per client address, per webhook (Meta, inbound email). A correctly signed delivery is never refused because of these |
| `WEBHOOK_META_MAX` | 6000 | Signed Meta deliveries per tenant (every receipt is one; Meta retries a 429) |
| `WEBHOOK_EMAIL_MAX` | 6000 | Signed inbound mails per client address. n8n sends the mail of every tenant from one address and marks it read before posting, so a 429 can lose it: this only stops a runaway sender, never a burst |
| `VANTIOS_RATE_WINDOW_SECS` | 60 | Window of the three below |
| `VANTIOS_RUNS_MAX` | 20 | VantiOS messages per tenant and person, on top of the monthly budget |
| `VANTIOS_UPLOADS_MAX` | 30 | VantiOS file uploads per tenant and person |
| `VANTIOS_VOICE_MAX` | 15 | Voice notes transcribed per tenant and person |
| `AGENT_LLM_RATE_WINDOW_SECS` | 60 | Window of the one below |
| `AGENT_LLM_RATE_MAX` | 60 | Model calls of the chat assistant per tenant and conversation (`/api/v1/agent/llm/chat/completions`) |

Fixed, not configurable: a person may ask for 5 email-change links per hour (request and resend together).

The client address is the socket peer unless it is in `TRUSTED_PROXIES`: without it everything behind Caddy shares one failure budget (signed deliveries still pass, and the email ceiling covers all senders together).

Origin check (no setting): a POST, PUT, PATCH or DELETE without an `Authorization` header, with or without a session (login included), whose `Sec-Fetch-Site`, `Origin` or `Referer` names another origin than the request `Host` gets 403 `FORBIDDEN`; a sibling tenant subdomain is another origin. `/api/chat/send` (the public web chat) and the webhooks are exempt. Caddy must keep the original `Host`.

## Backups

A daily copy of the database on the host and in the bucket (`ops/backup/`, a systemd timer). A rollback of the image does not undo migrations: take a copy first (`sudo systemctl start vantegrate-backup.service`). Installing, testing and restoring: `docs/runbooks/backups.md`.

## User sessions

The API records, per sign-in, a short device label and the client address (IPv6 cut to its /64), and deletes what nobody has used for 90 days (daily job). The address is the real one only when the web server and Caddy are in `TRUSTED_PROXIES`.

## Chat flow webhook key (`N8N_WEBHOOK_TOKEN`)

The order matters: the flow must never demand a key Vantegrate is not sending yet.

To require it:

1. Add `N8N_WEBHOOK_TOKEN` to `vars.env` on the VM by hand and recreate the API. It now sends
   `Authorization: Bearer <token>`; a flow that does not ask for it ignores the header.
2. Send one chat message and check the flow received the header.
3. Only then make the webhook node of the flow require it (Header Auth credential with the same value).

To go back, the other way round:

1. Stop requiring it in n8n.
2. Only then remove the variable from `vars.env` (or roll the API back to a version that does not send it).

## Rollback

CD stores the previous image in `/opt/vantegrate-core/.previous_image` and restores it if the deploy fails. Migrations are forward-only and run before the swap, so keep them expand/contract compatible with the previous image.

## Settings from GitHub (workflow `configure-env`)

`CHAT_OPENROUTER_KEY`, `SMTP_USERNAME`, `SMTP_PASSWORD` and `SMTP_FROM` can live as secrets of the `production` environment (`gh secret set <NAME> --env production`, which prompts for the value) and be written into `/opt/vantegrate-core/vars.env` with Actions › configure-env › Run workflow. Only keys whose secret is set are written; the previous file is kept as `vars.env.bak`, core-api is recreated, and the old file is restored if it does not become healthy.
