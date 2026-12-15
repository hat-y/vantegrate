# Tenant onboarding automation

Creating a production tenant today needs SSH to the VM, a hand-copied file, a one-time password rescued
from stdout and a hand edit of the shared platform Caddy. Goal: write `deploy/tenants/<slug>.toml`, open a
PR, merge it, and the initial admin receives an invitation e-mail. One reviewed PR per piece.

## Specs

- **S1 — No Caddy edit per tenant.** User chose: "Sí, las tres (plan + PRs separados)", first item proposed
  as: "**Caddy con comodín.** Reemplazar la lista de dominios por `*.my.vantegrateos.com`, con certificado
  automático. Caddy le pregunta a la API si el cliente existe antes de emitirlo, así nadie puede pedir
  certificados para dominios inventados. Se configura una vez y **nunca más se toca Caddy** por un cliente
  nuevo."
  - S1a: the API answers Caddy's on-demand TLS `ask` (`GET ...?domain=<host>`): 2xx only when `<host>` is
    `<slug>.<BASE_DOMAIN>` of an existing active tenant, non-2xx otherwise. Not reachable from the public
    edge.
  - S1b: the platform Caddy serves `*.my.vantegrateos.com` with `on_demand` TLS gated by S1a. The platform
    Caddyfile is rendered from braviktools-back `scripts/platform/templates/Caddyfile`
    (`ops/caddy/tenant-host.caddy` header); hand edits on the VM are lost on `platform.sh apply`.
- **S2 — Invitation instead of a printed password.** Proposed as: "**`provision` que invita en vez de
  imprimir una contraseña.** Ahora que el correo funciona, `provision` puede crear al admin sin contraseña y
  mandarle el mail de invitación, igual que la invitación de usuarios del Setup. Se elimina el paso de la
  contraseña temporal y no queda ningún secreto suelto."
- **S3 — Provision on merge.** Proposed as: "**Workflow en GitHub Actions.** Al mergear un PR que agrega
  `deploy/tenants/<slug>.toml`, el workflow copia el archivo a la VM y corre `provision` con las claves que
  ya están en GitHub. Sin SSH manual."
- **S4 — Resulting flow.** "Con las tres, **crear un cliente nuevo queda así: escribís el archivo, abrís el
  PR, lo mergeás y al admin le llega el mail.**"
- **S5 — Sender.** "Por elm omento usemos el de vantegratedemo@gmail.com": keep the current production
  SMTP account; no sender change.

- **S6 — The VM platform belongs to vantegrate.** "y debemos de pasar la plataforma de la VM a vantegrate, porque el
  otro no tiene nada que ver". The shared Caddy (the only live platform piece) is configured and deployed from
  this repository; braviktools-back no longer writes `/opt/platform/Caddyfile`. Every site keeps working and keeps
  its certificates. `demo.vantegrateos.com`: "Que apunte a Vantegrate".
- **S7 — braviktools.** "Mantener el front, apagar la base vieja": `braviktools.vantegrateos.com` (`bravik-front`)
  keeps serving; `platform-backend-postgres-1` is backed up and stopped.

## Tasks

- [x] T1 — S1a — API `ask` endpoint for on-demand TLS (vantegrate backend, tests) — inline — commit: cf4b7cf
- [x] T2 — S2, S5 — `provision` invites the new users by e-mail; compose `provision` service gets the mailer
  env — inline — commit: a8a69e3
- [x] T3 — S3 — existing `provision.yml` also runs on merge of `deploy/tenants/*.toml` (+ `deploy/**` in
  backend checks) — inline — commit: f9830bd
- [x] T4 — S1b — wildcard `*.my.vantegrateos.com` `on_demand` block, now in vantegrate `ops/platform/Caddyfile`
  after T6–T8 (interim: braviktools-back PR #117 keeps the Clisa host) — inline — commit: _
- [x] T5 — S4 — runbook `docs/runbooks/provisioning.md` describes the new flow — inline — commit: d64251b

- [x] T6 — S6 — `ops/platform/`: full Caddyfile (every live site; demo -> Vantegrate) and `platform-cd.yml`
  (validate, reload, smoke); the existing `platform` compose project, container and volumes stay untouched — worker — commit: 6757514
- [x] T7 — S6 — braviktools-back `cd.yml` stops running `platform.sh apply` / recreating Caddy on the VM
  (other repository; consented) — inline — commit: _
- [x] T8 — S6 — cutover: back up `platform_caddy_data`, first `platform-cd` run, smoke every host — inline — commit: _
- [x] T9 — S7 — back up and stop `platform-backend-postgres-1` (braviktools old DB); front stays — needs explicit go at
  run time (destructive) — commit: _

## Log

- L1 (user, verbatim): "Okey pero para cada vez que creemos un nuevo cliente va a ser asi de dificil? no
  podemos hacerlo de otra manera? Por elm omento usemos el de vantegratedemo@gmail.com"
- L2 (user choice): "Sí, las tres (plan + PRs separados)" — "Caddy comodín, provision con invitación por
  mail y workflow al mergear".
- L3 (evidence): production SMTP is on (Gmail default host, `SMTP_FROM=Vantegrate
  <vantegratedemo@gmail.com>`); links default to `https://{slug}.my.vantegrateos.com`. The `provision`
  compose service only gets `MIGRATION_DATABASE_URL`. `backend.yml` does not trigger on `deploy/**`.
- L4 (evidence): Clisa's host was added by hand to `/opt/platform/Caddyfile` on 2026-12-14 (backup
  `.bak-pre-clisa-20261214-204257`); it is lost on the next `platform.sh apply` until T4 lands in
  braviktools-back.
- L5 (evidence): `.github/workflows/provision.yml` already existed (manual dispatch, choice list `[bravik]`, discarded stdout). T3 adapts it instead of adding a new workflow; a unit test loads every `deploy/tenants/*.toml` and `backend.yml` runs on `deploy/tenants/**`.
- L6 (user, verbatim): "para que tocamos braviktools back?? si el backend y front esta en vantegrate?" then "y debemos de pasar la plataforma de la VM a vantegrate, porque el otro no tiene nada que ver". Decision: move ownership of the VM platform (shared Caddy and what platform.sh manages) from braviktools-back into vantegrate; T4 (wildcard) will land there instead of braviktools-back. Mapping in progress before planning tasks.
- L7 (evidence, 2026-12-15): T1–T3 deployed (backend-cd c203223 includes 05f8bbb): ask endpoint 200/404 from inside
  platform-caddy-1; prod `provision` service has SMTP_*/BASE_DOMAIN/PUBLIC_WEB_URL_TEMPLATE and `edge`.
- L8 (evidence): VM map. Platform = Caddy only alive (`platform-caddy-1`, network `vantegrate_default`). Sites:
  bravik/clisa .my (vantegrate), braviktools (`bravik-front`, services.json), demo ({$API_HOST} -> `backend:3000` +
  `vantegrate-next:3000`, both NOT running; traffic is bots), patagoniavoz (`patagonia-voz-web`, services.json),
  htglobal and usaautopartsexport (hand-added). `platform-backend-postgres-1` runs without its backend.
- L9 (user decisions): demo -> "Que apunte a Vantegrate" (interpreted: redirect to the demo tenant
  https://bravik.my.vantegrateos.com); braviktools -> "Mantener el front, apagar la base vieja".
- L10 (evidence, 2026-12-15): T7 merged (VantegrateOSBackend#118, 8182294), T6 merged (#75, 1a48e65); platform-cd run 49453904453 (production approved at the user's request: "hacelo vos") succeeded: bravik/clisa readyz 200, demo 302 -> bravik.my, braviktools 200, patagoniavoz 302 (own mirror), htglobal 200, usaautopartsexport 200. Backups on the VM: caddy_data-20261215T031702Z.tgz (7 certs), Caddyfile.pre-vantegrate-20261215T031702Z, Caddyfile.20261215T034339Z.
- L11 (evidence, 2026-12-15): T9 done at the user's go ("Sí, backup y apagar"): `pg_dumpall` of platform-backend-postgres-1 to `/opt/platform/backups/braviktools-postgres-20261215T034634Z.sql.gz` (106 KB, 40 tables, ends with "dump complete", 0 client connections), container stopped (restart policy unless-stopped keeps it stopped; container and volume kept: `docker start platform-backend-postgres-1` undoes it). All hosts still 200 afterwards. T4 is PR #76 (review approved, verifier V1-V4 met).
