# 02. Monorepo Gobernado (Equipo de 8) y Patrón Core vs. Custom

## Decisión de Monorepo
Para un equipo de 8 desarrolladores donde contratos de API, metadata, Design Tokens y agentes de IA cambian juntos, un monorepo gobernado habilita PRs atómicos y evita el antipatrón de monolito distribuido ([CodeRabbit](https://www.coderabbit.ai/blog/monorepo-vs-polyrepo); [GainHQ](https://gainhq.com/blog/monorepo-vs-polyrepo/)).

## Estructura del Repositorio
```text
vantegrate/
├── .github/
│   ├── CODEOWNERS
│   └── workflows/               # CI filtrado por paths (web vs backend vs tokens)
├── AGENTS.md
├── DESIGN.md
├── docs/
│   ├── architecture/            # Módulos cortos para agentes y equipo
│   ├── adr/                     # Architectural Decision Records
│   ├── user-guide/core/         # Manual base del producto
│   └── llms.txt                 # Índice Markdown para agentes
├── packages/design-tokens/      # W3C DTCG + Style Dictionary
├── tenants/                     # Metadata, overrides y docs por cliente (sapsa/, porala/)
├── apps/web/
│   ├── src/core/                # [READ-ONLY] AppShell, auth, registry, primitivas, comparator
│   ├── src/custom/tenants/      # [WRITE] Vistas custom por cliente
│   └── tests/                   # Tests E2E (Playwright) y pruebas de integración UI
└── backend/                     # Cargo Workspace (espejo en TS durante prototipo)
    ├── crates/
    │   ├── vantegrate-core-types/    # Structs + typeshare
    │   ├── vantegrate-core-auth/     # JWT, TenantContext, RBAC
    │   ├── vantegrate-core-store/    # Postgres + SQLx/SeaORM + RLS
    │   ├── vantegrate-core-metadata/ # Motor de metadata y validación
    │   ├── vantegrate-core-api/      # Axum routers + OpenAPI + MCP
    │   └── vantegrate-custom/        # Extensiones por cliente vía traits
    └── tests/                   # Tests de integración reales (Postgres + RLS + MCP)
```

## Flujo de Contratos (typeshare)
Los DTOs nacen en `backend/crates/vantegrate-core-types` con `#[typeshare]` y se generan a TypeScript en `packages/api-types/src/index.ts` (paquete `@vantegrate/api-types`, solo tipos; `apps/web` lo resuelve con un alias de `tsconfig`/`vitest`, sin pnpm workspace). El archivo generado nunca se edita a mano.
- Regenerar: `scripts/typeshare/generate.sh`; verificar drift: `scripts/typeshare/generate.sh --check` (CI `backend.yml` falla si hay diferencia). `typeshare-cli` está fijado en `mise.toml`.
- Mapeo: `u64`/`i64` (contadores, segundos) -> `number` con `#[typeshare(serialized_as = "u32"|"i32")]`; UUID y fechas ya viajan como `String` (UUIDv7 / RFC 3339 UTC); `serde_json::Value` -> `unknown` (`typeshare.toml`); dinero siempre `NUMERIC`/centavos serializado como string, nunca `float`.
- Limitación: typeshare emite `Option<T>` como `campo?: T`, aunque Rust serializa `null`; trátese como `T | null | undefined` al consumir.

## Gobernanza Obligatoria
1. **Propiedad con `.github/CODEOWNERS`:** cambios en `core/` y `design-tokens/` requieren aprobación de Core Leads; cambios en `tenants/<slug>/` fluyen con revisión entre pares ([Modexa](https://medium.com/@Modexa/monorepo-vs-polyrepo-the-real-tradeoffs-at-scale-01e8290937bc)).
2. **CI filtrado por rutas (`paths:`):** cambios en `apps/web/**` usan caché de pnpm/Turborepo y jamás disparan compilación de Rust; cambios en `backend/**` usan caché de Cargo/`sccache` ([Devico](https://devico.io/blog/typescript-monorepo-architecture)).
3. **Dependencias unidireccionales:** el frontend `core/` nunca importa desde `custom/`; en Rust, los handlers nunca ejecutan SQL directo saltando `vantegrate-core-store` ([Thomas Tartrau](https://tartrau.fr/blog/en/layered-architecture-rust-api-axum-sqlx)).
