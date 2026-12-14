# 04. Auth, Permission Sets, API Versionada, MCP y Skills (Modelo Uber)

## 1. Autenticación Multiplataforma (OAuth 2.1 + OIDC + PKCE S256)
- **Web (Next.js):** Access Token en memoria (5–15 min) + Refresh Token con rotación en cookie `HttpOnly; Secure; SameSite=Lax`.
- **Desktop (Tauri 2.0):** navegador del sistema + callback localhost/deep-link + Refresh Token en Keychain/Credential Manager/Secret Service.
- **Mobile (iOS/Android):** `ASWebAuthenticationSession` / Custom Tabs + Keychain / Keystore.
- **Claims JWT mínimos:** `sub`, `tenant_id`, `profile_id`, `org_slug`. Soporte SSO corporativo B2B (OIDC/SAML) por tenant.

### Alta de usuarios, invitación y recuperación (enlaces de un solo uso)
Nadie elige ni ve la contraseña de otra persona. El alta y la recuperación usan **enlaces de un solo uso** enviados por correo (SMTP configurado solo por entorno: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_SECURITY`; vacío = sin envío y las acciones del admin responden 503 `EMAIL_NOT_SENT`; la base de los enlaces es `PUBLIC_WEB_URL_TEMPLATE`).
- `POST /api/v1/admin/users` (`setup:manage`): crea al usuario sin contraseña usable (`must_change_password`), le asigna los conjuntos y envía la invitación (48 h). `POST /api/v1/auth/register` hace lo mismo (rechaza `password`). `POST /api/v1/admin/users/{id}/password-link` reenvía la invitación o envía un enlace de recuperación (1 h); el admin nunca ve el token.
- Públicos (el tenant sale del Host): `POST /api/v1/auth/password/forgot` (siempre 202 igual, con límite por IP y por email+tenant, el envío ocurre después de responder), `GET /api/v1/auth/password/token/{token}` y `POST /api/v1/auth/password/reset` (410 `LINK_INVALID` para enlace desconocido, ya usado, reemplazado por uno nuevo, de otro tenant o de un usuario inactivo; 410 `LINK_EXPIRED` solo cuando venció por tiempo; fija la contraseña con la política de contraseña nueva (más abajo), quita `must_change_password` y revoca todas las sesiones).
- Tabla `password_tokens` (migración 0054, RLS forzado por `tenant_id`): solo se guarda el SHA-256 del token de 32 bytes; un enlace nuevo del mismo propósito deja inválidos a los anteriores sin usar (se marcan como terminados con `used_at`), y al canjear se verifica en el mismo `UPDATE` que el usuario sigue activo.

### Política de contraseña nueva (barra de fortaleza)
Una sola regla para `POST /auth/password/reset` y `POST /auth/password`, en el backend y en la web: **mínimo 8 caracteres** (valores escalares Unicode; el máximo sigue siendo 1024 bytes) **y fortaleza «Media» o mejor**. Se aceptan todos los caracteres (espacios, acentos, emoji, símbolos): lo único que se hace con la contraseña es hashearla con argon2id.
- Estimador: `vantegrate-core-auth::password_strength` (Rust, autoridad) y su port `apps/web/src/core/auth/passwordStrength.ts` (solo para la barra). Aritmética entera (centésimas de bit), así que no hay redondeos que los separen. Nivel 0..4 (Muy débil, Débil, Media, Fuerte, Muy fuerte) más códigos de pista: `avoid_common`, `avoid_personal`, `avoid_sequence`, `avoid_repeat`, `avoid_year`, `add_length`, `add_words`, `add_mixcase`, `add_digit`, `add_symbol`. Sube con el largo, la mezcla de clases y varias palabras; baja con la lista de comunes (`common_passwords.txt`, también en escritura leet), secuencias y filas de teclado, repeticiones, años y el nombre del email o el slug del cliente.
- Paridad: `backend/tests/fixtures/password_strength_vectors.json` lo leen un test unitario de Rust y uno de vitest; la lista de comunes de la web se compara con el archivo del backend. Cambiar una regla obliga a cambiar los dos y regenerar los vectores.
- Rechazo: menos de 8 caracteres, igual al email o igual a la actual = 400 `VALIDATION_ERROR` (como antes); fortaleza menor a «Media» = 400 `PASSWORD_TOO_WEAK` con `errors[]` en `/newPassword`: una entrada `level:<0..4>` y una `hint:<código>` por pista. Un intento rechazado no consume el enlace ni cambia el hash. El login sigue aceptando las contraseñas existentes.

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
- **Modelos de VantiOS:** Setup › VantiOS › Modelos se gobierna con el grant normal `tool.vantios-models:execute`, incluido en los conjuntos de administrador (`setup:manage`, migración `0053` y seed) y asignable o removible en Conjuntos de permisos como cualquier otro.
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
