# ADR-0002: Permission model (capabilities vs record visibility)

- Status: **accepted** — option C (S24 in `odd/tasks/rust-backend-migration.md`)
- Already decided: grants stored as `resource_type / resource_key / actions_mask` (S21), muting sets kept (S22) with group-scoped Salesforce semantics and expiring group assignments (S25), admin is a permission such as `setup:manage` (S23).

## The question behind the question

Any permission system answers two different questions. Mixing them is the root of most RBAC pain:

1. **Capability** — *what may this user do?* Create orders, edit the `customers.phone` field, see the "Chat Console" tab, run a mutating AI tool.
2. **Visibility** — *which records may this user touch?* All orders, only mine, mine and my team's, the ones shared with me.

A capability without visibility is useless (`orders:read` but zero visible orders), and visibility without capability is meaningless.

## What the TS baseline does today

| Concern | Mechanism |
|---|---|
| Capability | 1 role per user (`role_permissions`) + permission sets (with expiration) + groups − muting sets (global: a muting key is subtracted from everything the user has) |
| Capability, odd part | **Management Access**: a user also inherits the permission sets granted to users in *descendant* roles (permissions flow **up** the tree) |
| Visibility | Org-wide default per object (OWD) + owner + owners in descendant roles + manual record shares + sharing rules (criteria → user or role) |
| Admin | hard-coded `role_key = 'admin'` bypasses everything |

So in TS the **role does both jobs**: it carries capabilities *and* positions the user in the visibility tree.

## Options

### A. Parity with TS — role does both

Same as today, ported to Rust with tenancy.

- \+ Zero redesign; frontend and data shapes stay.
- − Every org-chart change (moving someone under a new manager) silently changes what they can *do*, not only what they *see*.
- − Management Access (permissions flowing up) is unusual and hard to reason about: a manager gains capabilities because a subordinate was granted a set.
- − Contradicts docs 03/04.

### B. Docs only — Profile + Permission Sets, no hierarchy

Capabilities from 1 minimal profile + additive sets/groups (− muting). Visibility only from owner, OWD, manual shares and sharing rules.

- \+ Simplest model; matches docs 03/04.
- − "A manager sees the records of their team" has no natural expression: it needs one sharing rule per team, maintained by hand, and breaks whenever teams change.
- − Loses a TS behavior that the CRM (customers, orders, chat) relies on.

### C. Salesforce split — capabilities from Profile + Sets, visibility from the role hierarchy (recommended)

- **Profile** (exactly 1 per user, minimal): default app, session policy, nothing else — or, optionally, a baseline of grants.
- **Capabilities** = permission sets + groups − muting (S22, S25), stored as `resource_type/resource_key/actions_mask` (S21). Admin is just a capability (`setup:manage`, S23). Muting follows Salesforce: a muting set belongs to exactly one group and mutes permissions only inside that group, for every user who has the group (a group's contribution = union of its sets' grants − its muting set's grants); it never affects direct sets or other groups, and there is no user↔muting assignment. Assignments of both direct sets and groups may carry an expiration date.
- **Role** (0 or 1 per user) = a node in a per-tenant hierarchy used **only for visibility**: managers see records owned by users below them; sharing rules may target a role (and optionally its subordinates).
- **Visibility** = OWD per object (Private / Public Read / Public Read-Write) + owner + role hierarchy + manual shares + sharing rules. Users with `view_all` / `modify_all` on an object skip the filter.
- **Management Access is dropped**: permissions never flow up the tree.

- \+ Moving someone in the org chart changes only what they see; granting a set changes only what they can do. Each question has exactly one place to look.
- \+ Covers every TS use case except Management Access, and matches how Salesforce users already think.
- \+ Tenants with a flat organization simply don't define roles: visibility falls back to OWD + shares.
- − More concepts than B (role tree + OWD + shares + rules); needs a per-tenant `role_ancestors` closure table so the visibility filter does not run a recursive CTE on every read (doc 05: CRUD p99 < 120 ms).
- − Requires mapping the TS data (role → profile + set + role node) — trivial here because we start from a clean seed (S4).

## Worked examples (option C)

| Scenario | How it is expressed |
|---|---|
| Sales agent may create orders but not delete them | Set `Sales Agent`: `object/orders` = read + create + edit |
| Supervisor may also delete | Set `Supervisor` adds delete, or a group `Supervisor` = `Sales Agent` + `Supervisor` |
| A temporary auditor until month end | Set `Auditor` (or a group) assigned with an expiration date |
| A group grants delete but its members must not have it | Muting set inside that group mutes `object/orders:delete` for every member; a user who also gets delete from a direct set or from another group keeps it |
| A manager sees all orders of their team | Role `Sales Manager` above `Sales Agent`; OWD of orders = Private |
| Everyone sees all products but only admins edit them | OWD products = Public Read; edit only through a set |
| Chat operators see one specific conversation of another team | Manual record share |
| Every "VIP" customer is visible to the Key Accounts role | Sharing rule `tier = VIP` → role `Key Accounts` |
| AI agent runs a mutating tool | Capability `tool/<name>:execute`, plus human approval (doc 04), never above the caller's own grants |

## Open questions for the decision

1. Do the clients we know (Sellium operators, Sapsa, Porala) need **"managers see their team's records"**? If none do, option B is enough and C can come later.
2. Should the **Profile carry grants** (a baseline everyone with that profile gets) or only defaults (app, session policy), with every grant coming from sets?
3. Confirm dropping **Management Access**.
4. OWD defaults per object for new tenants (Private vs Public Read).

## Decision

Option **C**, with these answers to the open questions:

1. Managers must see their team's records → role hierarchy for visibility: "Sí → opción C (jerarquía para visibilidad)".
2. The Profile carries no grants, only the default app and session policy: "No: solo app por defecto y política de sesión".
3. Management Access is dropped: "Sí, eliminarlo".
4. OWD is configurable per object and defaults to Private: "Configurable por objeto, default Private".

Consequences for the TS contract (recorded in ADR-0001 when T9 lands): `GET/PUT /api/roles/:key/permissions` no longer grant capabilities through roles — capabilities are only assigned through permission sets and groups; `/me.role_key` reports the user's role node (visibility) and `permissions[]` the effective capability keys rendered back to `resource:action` strings.

Muting and expiration (S25, recorded in ADR-0001 D20/D21/D22): muting sets are group-scoped as in Salesforce (the TS user↔muting assignment and its routes disappear) and group assignments expire like direct set assignments (`user_permission_set_groups.expiration_date`).
