# 04. Auth, Permission Sets, API Versionada, MCP y Skills (Modelo Uber)

## 1. Autenticación Multiplataforma (OAuth 2.1 + OIDC + PKCE S256)
- **Web (Next.js):** Access Token en memoria (5–15 min) + Refresh Token con rotación en cookie `HttpOnly; Secure; SameSite=Lax`.
- **Desktop (Tauri 2.0):** navegador del sistema + callback localhost/deep-link + Refresh Token en Keychain/Credential Manager/Secret Service.
- **Mobile (iOS/Android):** `ASWebAuthenticationSession` / Custom Tabs + Keychain / Keystore.
- **Claims JWT mínimos:** `sub`, `tenant_id`, `profile_id`, `org_slug`. Soporte SSO corporativo B2B (OIDC/SAML) por tenant.

## 2. Roles y Permisos (Minimal Profile + Permission Sets)
Basado en [Salesforce Admins Blog (2026)](https://admin.salesforce.com/blog/2026/the-salesforce-admins-guide-to-profiles-and-permissions):
- 1 `Profile` mínimo por usuario (solo defaults de app/layout/sesión).
- N `Permission Sets` aditivos reutilizables agrupables en `Permission Set Groups`.
- Defensa en 4 capas: PostgreSQL RLS -> visibilidad de Apps/Tabs -> CRUD/Field-Level Security -> permisos de ejecución de *tools* de IA (el agente nunca corre con privilegios elevados).

## 3. Versionado de API, Compatibilidad y Errores
- **Contrato primario `/api/v1/` (OpenAPI 3.1):** generado desde Zod (prototipo) o `utoipa` (Rust).
- **Regla de compatibilidad hacia atrás (crítica para Desktop/Mobile):** dentro de `/api/v1/` solo se permiten cambios **aditivos** (campos opcionales nuevos). Prohibido renombrar, cambiar tipos o eliminar campos sin abrir `/api/v2/` y una ventana formal de deprecación.
- **Errores HTTP:** formato único **RFC 9457 (`application/problem+json`)** con `type`, `title`, `status`, `detail`, `instance`, `traceId` y `errors[]` ([Redocly](https://redocly.com/blog/problem-details-9457)).

## 4. Servidor MCP y Protección contra Prompt Injection
- Capa MCP vía HTTP Streamable ([rmcp](https://github.com/modelcontextprotocol/rust-sdk)) sobre la lógica de dominio.
- Seguridad conforme a [MCP OAuth 2.1 Spec](https://modelcontextprotocol.io/specification/draft/basic/authorization) y [AuthZed](https://authzed.com/learn/mcp-oauth-2-1-authentication): Resource Indicators (RFC 8707), prohibido *token passthrough*, autorización por recurso (Permission Sets + RLS), clasificación `read-only` vs `mutating` (aprobación humana obligatoria en mutantes) y *audit log* inmutable.
- **Defensa contra Prompt Injection:** todo texto recuperado de registros de base de datos o entradas de clientes se inyecta delimitado estrictamente como dato no confiable, nunca concatenado en instrucciones del sistema, y nunca puede elevar permisos de una *tool*.

## 5. Gobernanza y Evaluación de Skills de Agentes (Modelo Uber)
Basado en [Uber Engineering (2026)](https://www.uber.com/us/en/blog/optimizing-ubers-agent-skills/):
- **3 Niveles:** `tenants/<slug>/skills/` (1 aprobación par + CI), `skills/core/` (Core Lead + suite completa de evals), `Always-On` (conjunto mínimo curado).
- **Carga progresiva:** nombre/descripción (~100 tokens) -> cuerpo (<500 líneas) -> scripts/referencias bajo demanda.
- **Code over LLMs:** pasos deterministas en scripts, tabla explícita de recuperación de errores y subagentes livianos para tareas repetitivas.
- **Evals 5/80/15 + Ablation + Telemetría:** 5% golden, 80% prompts reales, 15% autor, midiendo resultado y trayectoria; *ablation testing* (con vs. sin skill); cada PR rechazado por fallo de agente se convierte en un caso de evaluación.
