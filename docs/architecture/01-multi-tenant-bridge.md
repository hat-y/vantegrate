# 01. Multi-Tenancy Bridge, Flujo Multi-Equipo, Feature Flags e i18n

## Modelo Bridge (AWS SaaS Lens)
Basado en [AWS Well-Architected SaaS Lens](https://docs.aws.amazon.com/es_es/wellarchitected/latest/saas-lens/silo-pool-and-bridge-models.html) y [Storm Reply](https://cloud-isv.de/en/insights/saas-auf-aws-multi-tenant-architekturmuster.html):
- **Pool por defecto (90% de clientes):** un único plano de cómputo compartido (Next.js + Axum) con aislamiento estricto por `tenant_id` y PostgreSQL RLS.
- **Silo selectivo (Enterprise / regulados):** misma imagen de aplicación apuntando a una base de datos dedicada cuando un contrato exige aislamiento físico.

## Flujo Multi-Equipo (Ejemplo: Sapsa y Porala)
- **80% Metadata (`tenants/<slug>/`):** cada cliente tiene sus definiciones declarativas de `meta_apps`, `meta_tabs`, `meta_objects`, `meta_fields`, permisos y `theme.override.css`. Los equipos de Sapsa y Porala nunca se pisan en Git.
- **20% Código Custom (decisión T14):** `tenants/<slug>/` contiene solo configuración; el código de producto vive en `apps/web/src/core/modules/<módulo>/` habilitado por licencia. Un override de cliente futuro se registra en el registry con clave `"<slug>:Componente"` (p. ej. `"sapsa:SapsaDashboard"`) y se carga con `next/dynamic` / `import()` dinámico para que un cliente jamás descargue código de otro. En Rust, las extensiones por cliente van en `crates/vantegrate-custom/src/tenants/<slug>/`. Ver `02-monorepo-core-custom.md`.
- **Local:** se prueba por subdominio (`sapsa.localhost:3000` vs `porala.localhost:3000`) contra el mismo backend.

## Feature Flags por Tenant
Dado que múltiples clientes comparten el mismo binario en modo Pool:
- Toda funcionalidad nueva se despliega detrás de un flag evaluado por `(tenant_id, flag_key)` almacenado en metadata/caché.
- Permite lanzamientos progresivos (interno -> Sapsa -> Porala -> general) y apagado instantáneo sin rollback de código.

### Licencias de módulo por tenant (T35, ADR-0001 D41)
Los módulos de cliente (`sellium-orders`, `sellium-chat`, `assistant-runtime`, `arconte`, `media`) son core pero se habilitan por tenant con una licencia en `tenant_modules`, y no con un flag que el tenant pueda cambiar:
- **Quién la da:** el operador de la plataforma (rol dueño de las tablas: seed/provisioning), igual que una licencia de Salesforce. El rol de la app solo tiene `SELECT`; un admin del tenant no puede licenciarse a sí mismo.
- **Efecto:** sin licencia el módulo es invisible (`GET /api/v1/navigation` omite apps y tabs con ese `module_key`) y su API se rechaza con `403 MODULE_NOT_LICENSED` (extractor `RequireModule<M>`, antes de cualquier capacidad o dato). `/api/v1/auth/me` lista `modules` para que el frontend oculte la UI.
- **Licencia + permisos:** son capas distintas. La licencia dice si el tenant tiene el módulo; los permission sets dicen qué usuario lo ve (una app activa y con grants). Se necesitan ambas.
- Los flags (`tenant_id, flag_key`) de arriba siguen siendo para lanzamientos progresivos de funciones nuevas, no para licenciar módulos.

## Internacionalización (i18n) y Zonas Horarias
- Las etiquetas de `meta_tabs`, `meta_fields` y mensajes de error RFC 9457 soportan claves de traducción (`i18n_key`) con fallback al texto base.
- Las fechas viajan siempre en UTC (`ISO-8601`) y las monedas incluyen `currency_code` ISO-4217; el formateo local ocurre exclusivamente en la UI vía `Intl.DateTimeFormat` / `Intl.NumberFormat`.
