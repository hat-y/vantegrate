# Chat console permissions (base)

Groundwork so every Sellium chat console action is governed by permissions (Permission Sets), before the new
SF-parity actions are built. Scope: the base only; new action permissions come one per feature later.
Branch: feat/chat-console-permissions.

## Specs

- **S1** (request, verbatim): "En el vantegrate tambien necesitamos que todo tenga permisos porque asi se va a manejar, esto esta bien planteado en la app verdad?"
- **S2** (scope choice, verbatim): "Sí, primero la base" — "Unificar las claves de permisos (chat:read vs tool.*), auditoría de tomar/devolver/asignar y separar Transferir de Enviar. Después los permisos nuevos de a uno, con cada función."
- **S3** Unify permission keys: the chat console tab (`apps/web/src/core/navigation/sellium.ts`, `requiredPermission: 'chat:read'`) and any frontend gate must use the same keys the backend grants (`tool.chat-console-*:execute`, see `backend/crates/vantegrate-core-types/src/chat.rs`). No legacy `chat:*` key may remain as a gate; a user with the read tool sees the tab, a user without it does not.
- **S4** Audit: take control, return control and assign/transfer write an immutable audit row (who, tenant, conversation, action, previous/new assignee, timestamp), per `docs/architecture/04-auth-permissions-mcp.md` §4, under tenant context/RLS.
- **S5** Split Transfer from Send: assign/transfer requires its own tool permission `tool.chat-console-transfer:execute`; holding `send` alone no longer allows assigning (403), holding `transfer` alone allows it. Permission sets that today let operators assign keep that ability (seed/grant migration), the frontend hides or disables the assign control without the grant, and the existing assign behavior is otherwise unchanged. Taking control keeps auto-assigning the caller under the take-control permission alone (L6); the list of assignable people keeps its current rule (users who can send or take control). The migration grants only transfer; sets holding only the chat console tab grant are not given the read tool (L8).
- **S6** Every rule is enforced server-side (deny by default, 403) and covered by tests through the public API (Rust) and the UI gate (web); AGENTS.md gates pass: `pnpm typecheck`, `pnpm lint`, affected web tests, `cargo clippy -- -D warnings`, `cargo test` (RLS suite on real Postgres), `typeshare --check`.

## Tasks

| ID | Task | Specs | Route | Commit |
|---|---|---|---|---|
| T1 | Map current state: how nav `requiredPermission` is evaluated, where capabilities reach the web, seed/grant locations, audit table | S3-S5 | explore | |
| T2 | Unify permission keys (tab + gates + tests) | S3, S6 | worker | 6fc6a7b |
| T3 | Split Transfer from Send (core-types, handler, grant migration/seed, web gate, tests) | S5, S6 | worker | a31be85 |
| T4 | Audit rows for take/return/assign-transfer (+ tests) | S4, S6 | worker | 266b155 |
| T5 | Independent verification (security, high risk) + native review per commit | S1-S6 | verify | (stale nav test fix, see L9) |

Risk: item 2 (permissions/guards) on T2-T4 → each its own commit, independent verify.

## Log

- **L1** (user, verbatim): "En el vantegrate tambien necesitamos que todo tenga permisos porque asi se va a manejar, esto esta bien planteado en la app verdad?"
- **L2** Audit (explore): model is SF-like (profiles + permission sets + groups + muting, `tool.<name>:execute` ≈ Custom Permission, server-side deny-by-default). Gaps: nav tab gated by `chat:read` (confirmed `navigation/sellium.ts:26`) while backend grants `tool.chat-console-*`; no audit on console actions; assign gated by `ChatSend` (`chat_console.rs:1279`).
- **L3** (user choice, verbatim): "Sí, primero la base".
- **L4** SF reference (org dapsa-prod, read-only): custom permissions Sellium_OpenConsole, Sellium_CompactConsole, Sellium_StartConversation, Sellium_SuperviseTeam, Sellium_SeeAllAssignmentGroups, Sellium_ReceiveAlerts, Sellium_ManageStickers, LiftConversationOptOut, granted via ConversationConsole_* permission sets. Future per-action keys proposed: block-contact, start-template, call, supervise-team, view-all-groups, lift-opt-out, internal-notes, alerts, stickers (out of this feature's scope).
- **L5** T1 map (explore): tab gate `sellium.ts:26` evaluated by `filterNavByRequiredPermission` against `/api/auth/me` permissions (`auth.rs:683-700`), but no production caller found yet; other legacy gate `AgentPersonalityControl.tsx:30` (`chat:configure_agent`); tab grants `tab.sellium.chat-console:visible` seeded separately; assign handler `chat_console.rs:1276-1281` uses ChatSend; header always shows assign (`ChatThreadHeader.tsx:161`); grants seeded in `store/src/chat_console.rs:136-141` + tenant TOMLs; next migration 0035; audit table `setup_audit_trail` (0018, append-only, RLS) with writer `TenantTx::insert_setup_audit`.
- **L6** (user choice, verbatim): "No, tomar el control alcanza" — "Tomar el control sigue auto-asignándote con su propio permiso. Transferir se exige solo para asignar a otra persona o reasignar desde el modal."
- **L8** Native review of a31be85 flagged that migration 0035 also granted the read tool to every set holding the chat console tab grant (widens API access). User choice (verbatim): "Quitar ese backfill" — "Solo se otorga Transferir. Quien tenía la pestaña sin el permiso de lectura deja de verla (igual no podía usarla). No se amplía ningún acceso."
- **L9** T5 verify: S3, S4, S5 met (R3-001 not a defect: repeat take/return is 409 before any audit row). S6 was unmet only because `records_rust/navigation.rs` granted the chat console tab without the read tool; fixed by adding `tool.chat-console-read:execute`. Full contract suite (CONTRACT_PORT=4818): 35 suites, 807 passed, 0 failed; clippy, cargo test (393), typeshare, tsc, eslint, vitest (2549) green. Note: another session pushed these commits to origin/main by mistake; the user restored main to 851b2f7.
- **L7** Parent decisions: chat console tab key = `tool.chat-console-read:execute` (S3: read tool decides the tab; tab visibility grant stays a separate layer); `chat:configure_agent` is in S3 scope (map to the backend key that actually grants it, or report if none); audit reuses `setup_audit_trail` with section `chat_console`, target_type `conversation`, only on real changes (not `Unchanged`).
