# 05. Latencia, Seguridad en CI, Operación y Política de Testing

## 1. Presupuestos de Latencia (SLOs) y Caché de Metadata
| Operación | p50 | p99 | Estrategia |
| :--- | :--- | :--- | :--- |
| Bootstrap Metadata UI | < 15 ms | < 50 ms | Caché en memoria/Redis `meta:{tenant_id}:v{meta_version}` |
| CRUD Estándar (con RLS) | < 30 ms | < 120 ms | PgBouncer en modo transacción + SQLx preparado |
| Consultas `custom_records` (JSONB) | < 45 ms | < 180 ms | Índice GIN + filtro `tenant_id` + `object_id` |
| Agente IA (TTFT) | < 800 ms | < 2.500 ms | Streaming inmediato; overhead propio del backend < 25 ms |

Invalidación de caché atómica incrementando `meta_version` en la misma transacción de escritura.

## 2. Operación, Seguridad CI y Noisy Neighbor
- **Variables de entorno:** validación *fail-fast* al arranque (`config.rs` / `env.ts`), nunca `process.env` o `std::env` dispersos.
- **Secretos de clientes:** cifrados en reposo con KMS / *Envelope Encryption* por tenant (nunca en `config_json`).
- **Seguridad en CI:** `cargo audit` y `pnpm audit` bloqueantes ante vulnerabilidades críticas; CORS restringido dinámicamente por subdominio de tenant.
- **Noisy Neighbor & Observabilidad:** rate limiting y cuotas LLM por `tenant_id`; logs JSON + trazas OpenTelemetry con `tenant_id`, `user_id`, `request_id`; tareas > 2 s en cola asíncrona con `idempotency_key` y Dead-Letter Queue.
- **Migraciones Zero-Downtime:** patrón estricto Expand & Contract; backups PITR + exportación lógica por `tenant_id`.

## 3. Organización Modular de `tests/` y Política de Qué Tests SÍ y NO se Permiten
Basado en el **Testing Trophy** ([Dev.to](https://dev.to/craftedwithintent/understanding-the-testing-pyramid-and-testing-trophy-tools-strategies-and-challenges-k1j)): el objetivo es **máxima confianza con la menor cantidad de tests lentos o frágiles**.

### Dónde vive cada test (modularizado por propósito)
```text
backend/
├── crates/<crate>/src/*.rs       # Unit tests SOLO para lógica pura compleja (#[cfg(test)])
└── tests/                        # Suite de integración modular (contra Postgres real en CI)
    ├── rls_isolation/            # Bloqueante: tenant_a vs tenant_b (0 filas cruzadas)
    ├── metadata_validation/      # Validación de meta_fields sobre JSONB
    ├── permissions_rbac/         # Permission Sets + Groups + Field-Level Security
    └── api_mcp_contracts/        # Contratos HTTP RFC 9457 + seguridad de tools MCP

apps/web/
├── src/**/__tests__/             # Solo helpers puros complejos (parsers, formateadores)
└── tests/
    └── e2e/                      # Playwright: 3 a 5 flujos críticos + chequeo CLS <= 0.1 y Reflow
```

### Qué tests SÍ se permiten (Alto Valor)
1. **Aislamiento RLS y Seguridad:** tests reales con dos tenants sintéticos verificando que ninguna query, filtro JSONB ni tool MCP filtre datos cruzados.
2. **Contratos y Reglas de Negocio:** validación de esquemas dinámicos, resolución de Permission Sets, compatibilidad de `/api/v1/`, respuestas RFC 9457 y lógica pura compleja (cálculos financieros, resolución de conflictos offline).
3. **E2E Críticos (máx. 5 flujos):** login OAuth/PKCE, carga de AppShell por metadata del tenant, CRUD custom, aprobación de una tool mutante del agente y auditoría automática de `CLS <= 0.1` + Reflow mobile (`375px`).
4. **Evals de Skills:** solo para skills en `skills/core/`.

### Qué tests están PROHIBIDOS (Tests Cosméticos / Basura)
- **Mocks tautológicos:** tests que mockean una base de datos o servicio solo para comprobar que el mock devolvió lo que el propio test hardcodeó.
- **Tests de detalles de implementación:** verificar clases CSS internas, nombres de funciones privadas, getters/setters o que un componente React "se montó sin crashear" (eso ya lo cubren TypeScript y Playwright).
- **Perseguir cobertura artificial:** prohibido exigir "80% de unit tests" por métrica vacía.
- **Tests *flaky* tolerados:** si un test falla intermitentemente, se arregla en 48 h o se elimina; prohibido reintentar en bucle en CI.
