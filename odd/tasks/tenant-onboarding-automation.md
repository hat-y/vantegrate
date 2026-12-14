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

## Tasks

- [x] T1 — S1a — API `ask` endpoint for on-demand TLS (vantegrate backend, tests) — inline — commit: cf4b7cf
- [x] T2 — S2, S5 — `provision` invites the new users by e-mail; compose `provision` service gets the mailer
  env — inline — commit: a8a69e3
- [x] T3 — S3 — existing `provision.yml` also runs on merge of `deploy/tenants/*.toml` (+ `deploy/**` in
  backend checks) — inline — commit: f9830bd
- [ ] T4 — S1b — wildcard `on_demand` block in braviktools-back Caddy template (other repository; needs
  explicit consent) and keep the Clisa host there meanwhile — pending consent — commit: _
- [x] T5 — S4 — runbook `docs/runbooks/provisioning.md` describes the new flow — inline — commit: d64251b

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
