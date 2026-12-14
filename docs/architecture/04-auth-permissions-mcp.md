# 04. Auth, Permission Sets, API Versionada, MCP y Skills (Modelo Uber)

## 1. Autenticación Multiplataforma (OAuth 2.1 + OIDC + PKCE S256)
- **Web (Next.js):** Access Token en memoria (5–15 min) + Refresh Token con rotación en cookie `HttpOnly; Secure; SameSite=Lax`.
- **Desktop (Tauri 2.0):** navegador del sistema + callback localhost/deep-link + Refresh Token en Keychain/Credential Manager/Secret Service.
- **Mobile (iOS/Android):** `ASWebAuthenticationSession` / Custom Tabs + Keychain / Keystore.
- **Claims JWT mínimos:** `sub`, `tenant_id`, `profile_id`, `org_slug`. Soporte SSO corporativo B2B (OIDC/SAML) por tenant.

## 2. Roles y Permisos (Minimal Profile + Permission Sets)
Basado en [Salesforce Admins Blog (2026)](https://admin.salesforce.com/blog/2026/the-salesforce-admins-guide-to-profiles-and-permissions):
- 1 `Profile` mínimo por usuario: solo app por defecto y política de sesión, **sin grants**.
- N `Permission Sets` aditivos reutilizables (grants `resource_type/resource_key/actions_mask`) agrupables en `Permission Set Groups`. Las asignaciones de sets y de grupos pueden **vencer** (`expiration_date`); una asignación vencida no aporta nada.
- **Muting Permission Sets (como Salesforce):** viven dentro de un grupo y quitan permisos de ese grupo a todos sus miembros. Aporte de un grupo = unión de los grants de sus sets − grants de su muting set. No existe asignación directa usuario↔muting set, y el muting de un grupo nunca afecta sets directos ni otros grupos (un permiso muteado en el grupo A sigue concedido si llega de un set directo o del grupo B).
- **Capacidades solo desde sets y grupos.** El administrador no es un rol: es la capacidad `setup:manage` (p. ej. el endpoint de registro la exige). `/me` devuelve `role_key` (nodo de visibilidad) y `permissions[]` como `resource:action`.
- **Rol = solo visibilidad.** Los roles forman una jerarquía por tenant (`parent_role_id` + cierre `role_ancestors`) que determina qué registros ve cada usuario (el superior ve lo de sus subordinados); jamás otorgan capacidades y no existe Management Access (los permisos no suben por el árbol).
- **Visibilidad de registros:** OWD configurable por objeto (default `Private`) + dueño + jerarquía de roles + shares manuales + sharing rules; `view_all`/`modify_all` en un objeto saltan el filtro.
- Defensa en 4 capas: PostgreSQL RLS -> visibilidad de Apps/Tabs -> CRUD/Field-Level Security -> permisos de ejecución de *tools* de IA (el agente nunca corre con privilegios elevados).

### Toda capacidad se otorga con Conjuntos de permisos
Quién puede hacer qué se decide **solo** en Conjuntos de permisos (Setup > Conjuntos de permisos). Una funcionalidad nueva no trae su propia lista de habilitación (un interruptor por tenant, un array `enabled_*` en settings, un flag que el admin enciende en otra pantalla): **expone grants** y el admin los asigna a los conjuntos que correspondan. Setup puede *mostrar* quién tiene cada grant, nunca otorgarlo por otra vía.
- Cada capacidad es un grant `tool.<clave>:execute` (o el `resource:action` que corresponda), declarado como constante en `vantegrate-core-types`, válido en el parser/CHECK de grants, sembrado con la regla explícita de quién lo recibe y listado en el editor de Conjuntos de permisos con su etiqueta y descripción en español. Ejemplo: `tool.vantios-orders-confirm:execute`.
- **Acciones de IA (VantiOS):** cada acción de escritura tiene su propio grant `tool.vantios-<app>-<acción>:execute`. VantiOS la ofrece, la propone y la confirma solo si la persona tiene **ese grant Y la capacidad de la pantalla** que exige la ruta REST (se vuelven a pedir al confirmar; si se revoca alguno después de proponer, la confirmación responde 403). Los administradores (`setup:manage`) no reciben las acciones automáticamente: las asignan como cualquier otro permiso. El switch por organización (`enabled_actions`, migración 0049) fue eliminado en la 0050.
- **Grants de plataforma (no asignables por el cliente):** una excepción explícita y única hoy: `tool.vantios-models:execute` (elegir los modelos de VantiOS en Setup › VantiOS › Modelos). Lo decide Vantegrate, no el cliente, así que ningún administrador del tenant puede agregarlo a un conjunto, quitarlo, ni darse el conjunto que lo contiene (asignarlo, cambiarle el vencimiento, revocarlo, borrarlo o meterlo en un grupo): la API responde `403 PLATFORM_GRANT` (403 y no 422: el cuerpo es válido y la persona puede administrar Setup; lo que no tiene es autoridad sobre ese grant, y ninguna entrada la cambia) y un trigger de la migración `0053` lo rechaza también al rol de la app (`vantegrate_app`) aunque una ruta nueva se olvide del chequeo. El editor de Conjuntos de permisos no lo lista. Se otorga solo con el CLI de alta, que corre como rol dueño (mismo criterio que las licencias de módulo, 0019): en el TOML del tenant, `[vantegrate_team] users = ["cuenta@vantegrate…"]` (cada email también declarado en `[[users]]`) crea o actualiza el conjunto `vantegrate_team` («Equipo Vantegrate»: `setup:manage` para llegar a Setup + el grant) y lo asigna a exactamente esas cuentas en cada corrida: sacar un email de la lista lo revoca; es idempotente. El rol dueño no cambia por tenant: no hay acceso entre tenants (RLS sigue igual).
- Las migraciones que introducen un grant solo insertan (`ON CONFLICT DO NOTHING`), por tenant y con la licencia correspondiente, y documentan en el encabezado a quién se lo dan y por qué.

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
