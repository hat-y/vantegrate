# AGENTS.md — Contrato Operativo de Vantegrate Core

Este repositorio aloja **Vantegrate Core**, un monorepo multi-tenant (modelo Bridge) para un equipo de 8 desarrolladores con frontend en Next.js, backend objetivo en Rust (Axum + Tokio) y soporte multiplataforma (Web, Tauri 2.0 Desktop/Mobile y UniFFI).

## Reglas Innegociables (Siempre Activas)
1. **Inmutabilidad de `core/`:** nunca edites archivos en `apps/web/src/core/`, `backend/crates/vantegrate-core-*` ni `packages/design-tokens/` al trabajar para un cliente específico (`tenants/<slug>/`). Toda mejora transversal se promueve por PR al upstream con aprobación de Core Leads.
2. **Aislamiento Multi-Tenant Obligatorio:** ninguna consulta SQL puede omitir `TenantContext` ni saltarse PostgreSQL RLS (`SET LOCAL app.tenant_id`).
3. **Tipos y Contratos Únicos:** nunca definas DTOs manualmente en el frontend; todo contrato nace en `vantegrate-core-types` (vía [1Password typeshare](https://github.com/1Password/typeshare) u OpenAPI) y los errores HTTP siguen [RFC 9457](https://redocly.com/blog/problem-details-9457).
4. **Identificadores y Dinero:** usa siempre **UUIDv7** para IDs, `TIMESTAMPTZ` UTC para fechas y `NUMERIC`/centavos (nunca `float`) para dinero.
5. **Cero Valores Hardcodeados en UI:** prohibido escribir colores hex/RGB directos o saltarse las primitivas de `core/design-system/`.
6. **Cero Tests Cosméticos:** nunca escribas unit tests con mocks tautológicos ni pruebes detalles privados de implementación.
7. **Toda capacidad se otorga con Conjuntos de permisos:** prohibido crear listas de habilitación paralelas (switches por tenant, arrays `enabled_*`, flags en Setup); toda funcionalidad nueva, incluidas las acciones de IA, expone un grant `tool.<clave>:execute` que el admin asigna en Conjuntos de permisos, y las acciones de IA exigen su grant propio **y** la capacidad de la pantalla.

## Enrutamiento de Lectura Progresiva (Carga Solo lo que Necesites)
Antes de modificar código, abre **únicamente** el documento de la capa que vas a tocar:

- **UI, CSS, Layout, CLS o Responsive (`apps/web/`, `packages/design-tokens/`):** leer `DESIGN.md`.
- **Trabajo para un cliente (`tenants/sapsa/`, `tenants/porala/`, `custom/`), Feature Flags o i18n:** leer `docs/architecture/01-multi-tenant-bridge.md`.
- **Estructura del monorepo, `CODEOWNERS` o workflows CI:** leer `docs/architecture/02-monorepo-core-custom.md`.
- **Tablas `meta_*`, JSONB, migraciones SQL, RLS u offline sync:** leer `docs/architecture/03-database-metadata-rls.md`.
- **OAuth 2.1, Permission Sets, API `/api/v1/`, MCP o Skills de Agentes:** leer `docs/architecture/04-auth-permissions-mcp.md`.
- **SLOs de latencia, caché, seguridad CI, observabilidad o dónde poner tests:** leer `docs/architecture/05-latency-testing-ops.md`.
- **Alta de un cliente nuevo, `deploy/tenants/`, `ops/platform/` (Caddy de la VM) o el workflow `provision`:** leer `docs/runbooks/provisioning.md`.

## Verificación Antes de Cerrar Cualquier PR
Ejecuta siempre las compuertas deterministas correspondientes a las carpetas tocadas:
- Frontend: `pnpm typecheck`, `pnpm lint` (incluye reglas de `DESIGN.md`), y tests afectados.
- Backend: `cargo fmt --all --check`, `cargo clippy -- -D warnings`, `cargo test` (incluye suite RLS contra Postgres real) y `typeshare --check`.

## Lecciones Aprendidas (errores que ya rompieron CI/CD; no repetirlos)
Cada error nuevo que rompa CI/CD o una entrega se agrega acá como regla, con la fecha y el síntoma.
1. **Formato Rust antes de commitear** (2026-12-10, CI backend rojo en `main`; 2026-12-11, PR #4, `cargo fmt --check` en `navigation.rs`): acortar un string puede hacer que rustfmt junte una llamada multilínea en una sola línea. Aunque el diff parezca una sola palabra, correr `cargo fmt --all` y `cargo fmt --all --check` antes de cada commit que toque `backend/`.
2. **Tests independientes de la zona horaria** (2026-12-10, CI web rojo: `expected '06:05' to be '09:05'`): el CI corre en UTC. Nunca construir fechas locales (`new Date(y, m, d, h)`) para esperar una hora de Buenos Aires; usar instantes `Date.UTC(...)`. Correr los tests web también con `TZ=UTC` antes de pushear.
3. **Suite de contratos completa, no por partes** (2026-12-10): `scripts/contracts/run-rust.sh` corta en la primera suite que falla y oculta las siguientes. Antes de dar por verde, correrla completa hasta `exit=0`.
4. **Cambiar un permiso o gate obliga a buscar todos los tests que lo otorgan** (2026-12-10, `records_rust` quedó desactualizado): grep del recurso (`tab.<app>.<slug>`, `tool.<name>`) en `backend/tests/` y `apps/web/src/` y actualizar fixtures en el mismo commit.
5. **Varias sesiones en paralelo comparten el mismo `.git`** (2026-12-10, se pusheó una rama ajena a `main`): cada sesión trabaja solo en su worktree y su rama; nunca `push`, `reset`, `checkout` ni `stash` sobre ramas o worktrees ajenos, y nunca pushear directo a `main` (siempre PR). Para la suite de contratos usar un `CONTRACT_PORT` propio (el 3918 por defecto choca entre sesiones).
6. **Tests que comparten una cuenta fixture no corren en paralelo** (2026-12-10, CI backend: `auth_limits` 429 `RATE_LIMITED` en la cuenta de contrato): el límite de login por email+tenant es estado en memoria del servidor; una suite que gasta o usa ese cupo corre con `--test-threads=1` o cada test registra su propia cuenta. Que pase local no prueba nada: el runner de CI tiene otra cantidad de hilos.
7. **El límite de tiempo de cada suite deja margen para el runner de CI** (2026-12-10, `records_rust` cortada por `alarm 300` tras ~295 s, exit 142): si una suite pasa del 60 % de su `alarm` en CI, subir el límite o partirla en el mismo PR.
8. **No mergear a `main` con checks pendientes o rojos** (2026-12-11, el PR #4 se mergeó y el backend quedó rojo en `main`): esperar a que los checks del PR terminen en verde. Un merge adelantado deja `main` rota aunque el cambio sea chico.
9. **Todo modal lleva `description`, y el CI web corre la suite entera** (2026-12-11, PR #17: `npm run lint` en verde y `npm test` rojo): cada `<Modal>`, `<EntityFormModal>` y `<ConfirmDialog>` necesita `description=` en el tag de apertura, o el archivo lleva `// modal-no-description: razón`. El job `check` corre `npm test` de toda `apps/web`. Los tests de la carpeta tocada no alcanzan: `src/__tests__/modal-description-audit.test.ts` recorre `src/`. Ese audit cortaba el tag en el primer `>`, así que un `onClose={() => ...}` antes de `description` se leía como modal sin descripción aunque el lint (que sí parsea JSX) pasara. El scanner ahora ignora `>` dentro de strings, paréntesis y llaves. Antes de pushear frontend, correr `npm test` completo, no solo los tests del módulo.
10. **La consola es una sola y Arconte muestra esa** (2026-12-11, Bravik mostraba «Consola de chat» en Sellium y otra «Consola» en Arconte que decía «Filtros de Arconte»; ocultar la de Arconte dejó las facturas que entran por el chat sin consola ahí): la consola es la de Sellium. Arconte la lista también, porque una factura puede entrar por ese chat, pero es la misma pantalla: mismas vistas, el mismo tool `tool.chat-console-read:execute` y la licencia `sellium-chat`. No hay modo Arconte ni «Filtros de Arconte». La pestaña de Arconte es slug `consola`, label `Consola`, componente `ArconteConsolePage`, que monta la consola de Sellium en `/arconte/consola`. El seed solo inserta pestañas que faltan: `0044` la ocultó y volver a ponerla en el seed no la reactiva; eso es `0045_restore_arconte_console_tab.sql` (`is_active = true`). El label viejo «Consola de chat» lo renombra `0042_sellium_console_label.sql`; no volver a usarlo. Cambiar el componente sin la pestaña, y sin desplegar, no se ve en Bravik.
