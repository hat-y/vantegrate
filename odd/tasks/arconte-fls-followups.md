# Arconte field-permission follow-ups + platform permission audit

Closes the follow-ups left after PRs #120–#123 and audits the whole platform for capabilities not
governed by permission sets. Branch fix/arconte-fls-followups.

## Specs

- S1. Fix the flaky web test `PermissionSetDetail.editor.test.tsx` › "a failed save says so with «Reintentar», keeps the changes, and the retry sends the same grants" (failed on CI for #120: "expected [ { …(2) } ] to have a length of 2 but got 1"; passes locally). Fix the race, never weaken the assertion.
- S2. Other Arconte screens that render document fields show «Sin acceso» (not empty) for fields the user cannot read: console summaries/document cards (`ConversationDocumentCard`), insights page, purchase-prices page, `DocumentsTable` columns.
- S3. Review advisories: (a) supplier filter when only `supplierTaxId` is readable or when both supplier fields are hidden — pin the behavior with contract tests; (b) sort by a non-FIELDS column that carries field data (e.g. lines) without read is rejected like an unknown order; (c) `ToResolvePanel` never points at or lists a check for a field the user cannot read; (d) the Releer test actually clicks Releer and asserts the reprocess request; (e) a saved visual-report snapshot of Arconte data is not shown to a user who lost read on its fields (recheck on open).
- S4. "toda la plataforma deberia manejarse con permisos ya que justamente es un estilo SF asi que te podes hacer una auditoria por si algo no esta manejado por permisos sets?" — read-only audit of every API route, AI tool/action and screen: list each capability not governed by a permission-set grant (object CRUD, field FLS, `tool.<key>:execute`), parallel enable lists (AGENTS rule 7), and the TS `resourceHasFlsGrants` fail-open vs Rust fail-closed mismatch. Output: findings with path:line and a proposed fix plan; no code changes in this task.

- S5. Admins, Salesforce style (decision L4): remove the `setup:manage` bypass of Arconte capabilities and field permissions; a migration grants the administrator permission set(s) every Arconte object, field and action grant so no admin loses access, and it stays visible and revocable in Conjuntos de permisos.
- S6. Feature switches, two layers (decision L4): a tenant switch decides whether a feature exists (Releer, Convenio, WhatsApp intake, WhatsApp reply, email intake) and lives in a Setup feature-settings page gated by its own grant (e.g. `tool.arconte-settings:execute`), not only `setup:manage`; user-run features (Releer, Convenio) also need the user's own grant; automatic ones (intakes, reply) need only the switch.
- S7. Meta channel credentials move to `external_credentials` (rule 8): stored there, written only with `tool.external-credentials:execute`, existing values migrated, never returned in clear.
- S8. n8n agent endpoints (orders_n8n.rs, customers_agent.rs) act as the agent user: require that user's `orders:create` / `customers:create` (and field permissions where they apply), besides the provider signature.
- S9. Medium/low audit items: own grants for chat folders, bot environment and assistant runtime; TS field permissions fail-closed like Rust; media access checks the owning object's grant; no Bravik-specific values in core; `/internal/tenant-status` not reachable from outside.

## Tasks

- T1 [S1,S2,S3c,S3d] Web fixes — route: worker — commit: pending
- T2 [S3a,S3b,S3e] Backend fixes — route: worker — commit: pending
- T3 [S4] Platform permission audit — route: explore (read-only) — commit: n/a
- T4 [S1–S3] Verification + review — route: inline checks + native review — commit: n/a

- T5 [S5,S6] Admins + feature switches — route: worker — commit: pending (own PR)
- T6 [S7] Meta credentials to external_credentials — route: worker — commit: pending (own PR)
- T7 [S8] n8n agents with the agent user's grants — route: worker — commit: pending (own PR)
- T8 [S9] Medium/low audit items — route: worker(s) — commit: pending (own PR)

## Log

- L1 (user, verbatim): "Okey solucionemos todo esto, menos lo que no podemos y el aceptar cuit tampoco. Por otra parte toda la plataforma deberia manejarse con permisos ya que justamente es un estilo SF asi que te podes hacer una auditoria por si algo no esta manejado por permisos sets?"
- L2 (scope): excluded «Aceptar CUIT igual» (user) and the branded inbound email domain (infrastructure: DNS/mail provider, not code).
- L3 (T3 audit, read-only): High: (1) `setup:manage` bypasses every Arconte capability and FLS (arconte_documents.rs:89-100, 323-326); (2) Meta channel credentials are stored through channel_integrations `/credentials/{kind}` outside `external_credentials`, gated only by setup:manage (rule 8); (3) n8n agent endpoints (orders_n8n.rs from_agent, customers_agent.rs) check licence, provider HMAC and an active user, but not the agent user's `orders:create`/`customers:create`. Med: `settings.features` toggles (Reread, Agreement, WhatsAppIntake, WhatsAppReply, EmailIntake) act as parallel enable lists (rule 7); chat folders, bot_environment and assistant runtime gated only by `setup:manage`; media visibility by owning object unverified; TS `resourceHasFlsGrants` fail-open vs Rust fail-closed (UX mismatch; the server filters). Low: public web chat by sessionId (by design), `/internal/tenant-status` exposure unverified, hardcoded Bravik slugs/emails in core. OK: chat console, email mailboxes, external credentials, Vanti actions, records/orders FLS, Meta webhook HMAC.
- L4 (user decisions): admins "Estilo SF: permiso explícito"; switches, after asking how Salesforce handles per-customer activation, "Sí, así" (two layers: tenant switch + user grant; automatic features only switch, under its own settings grant); scope "Admins + interruptores", "Credenciales de Meta a Credenciales externas", "Agentes n8n con permisos del usuario agente", "Resto medio/bajo". Each lands as its own PR.
- L6 (T7 done): n8n agent routes (orders/customers from-agent) act as the `X-Agent-Session-User` user (`agent_principal`, `records::require_create`): `orders:create` / `customers:create` plus edit on the fields written, checked before any lookup; 403 FORBIDDEN / FIELD_PERMISSION, nothing written. The header is now required on customers/from-agent (400 like orders) — user decision "Exigirlo y actualizar n8n al desplegar"; runbook cutover-bravik 8.3/8.3b updated. Access preserved by provisioning, no migration: bravik/acme/globex admin sets already hold the grants; clisa admin got customers:create + Name/phone edit (deploy/tenants/clisa.toml). Checks: fmt, clippy, cargo test, typeshare, shards records + core exit 0.
