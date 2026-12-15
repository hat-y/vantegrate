# 03. Base de Datos Orientada a Metadata, RLS y Sincronización Offline

## Modelo Híbrido sobre PostgreSQL (Inspirado en Salesforce)
Adaptación moderna del Universal Data Dictionary ([Salesforce Architects](https://architect.salesforce.com/docs/architect/fundamentals/guide/platform-multitenant-architecture.html)) evitando tablas EAV puras ([PostgreSQL JSONB vs EAV](https://www.reddit.com/r/PostgreSQL/comments/47fbl6/replacing_eav_with_jsonb_in_postgresql/)). Todas las tablas llevan `tenant_id UUID NOT NULL` e IDs **UUIDv7 (RFC 9562)** ([Fresha Data Engineering](https://medium.com/fresha-data-engineering/uuidv7-in-postgresql-the-really-dense-story-766799f34447)):

1. **Navegación y Permisos:**
   - `meta_apps (id, tenant_id, slug, label, icon, sort_order, is_active, is_system)`: el slug es inmutable; una app se desactiva (`is_active`), nunca se borra.
   - `meta_tabs (id, tenant_id, app_id, slug, label, icon, component_key, object_id, config, sort_order, is_active, is_system)`: sin `route_path`; una pestaña renderiza un componente (`component_key`), un objeto (`object_id`, pestaña de objeto) o ambos; `config` es JSONB (objeto). La administración (`/api/v1/admin/navigation`) deja una fila por cambio en `setup_audit_trail (id, tenant_id, actor_id, action, section, target_type, target_key, before, after, created_at)`, solo-inserción para el rol de la app (ADR-0001 D40).
   - Las tablas de auditoría solo-inserción (`setup_audit_trail`, `custom_object_record_audit`) fijan `created_at` con `clock_timestamp()` (no `now()`, que es el inicio de la transacción), para que el orden de auditoría siga el orden real de escritura (migración 0020).
   - `meta_profiles (id, tenant_id, name, default_app_id, session_policy_json)` — perfil mínimo base: **sin grants** (solo app por defecto y política de sesión).
   - `meta_permission_sets (id, tenant_id, slug, label)` y `meta_permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask)`.
   - `meta_permission_set_groups (id, tenant_id, key, label)` + `..._group_components (group_id, permission_set_id)`.
   - `meta_muting_permission_sets (id, tenant_id, permission_set_group_id, key, label)` + sus grants (`resource_type`, `resource_key`, `actions_mask`): un muting set **pertenece a exactamente un grupo** y solo resta permisos dentro de ese grupo.
   - Asignaciones a usuarios: `user_permission_sets (user_id, permission_set_id, expiration_date)` y `user_permission_set_groups (user_id, permission_set_group_id, expiration_date)`; `expiration_date` es `TIMESTAMPTZ` nullable y una asignación vencida no aporta nada. **No existe asignación usuario↔muting set**: se aplica a todo usuario que tenga el grupo.
   - Visibilidad (no capacidades): `roles (parent_role_id)` + `role_ancestors (role_id, ancestor_id, depth)` (cierre transitivo por tenant, para no recorrer el árbol con una CTE recursiva en cada lectura) y OWD por objeto (`Private`, `Public Read`, `Public Read-Write`; default `Private`).
   - En el backend Rust estas tablas RBAC se llaman sin el prefijo `meta_` (`permission_sets`, `permission_set_groups`, `muting_permission_sets`, `roles`, etc.); todas con `tenant_id`, RLS forzada y FKs compuestas `(id, tenant_id)`.
   - **Capacidades efectivas** de un usuario (una sola consulta): sets directos vigentes + por cada grupo vigente (unión de los grants de sus sets − grants de su muting set), combinados con OR sobre `actions_mask`. Un permiso muteado en el grupo A sigue concedido si llega de un set directo o del grupo B. Roles y perfiles nunca aportan capacidades (sin Management Access); la capacidad de administración es `setup:manage`.
2. **Diccionario de Objetos y Campos:**
   - `meta_objects (id, tenant_id, api_name, label, is_custom)`
   - `meta_fields (id, tenant_id, object_id, api_name, data_type, is_required, validation_rules_json, ui_widget)`
3. **Almacenamiento de Registros:**
   - Entidades universales en tablas SQL tipadas con columna de extensión `custom_fields JSONB DEFAULT '{}'`.
   - Objetos custom en `custom_object_records (id, tenant_id, object_id, data JSONB, owner_id, created_at, updated_at, deleted_at)` con índice GIN (`USING GIN (data jsonb_path_ops)`). Validación estricta de esquema en `vantegrate-core-metadata` antes de persistir.
   - Campos indexados (`isIndexed`, se define al crear el campo): tabla tipada `custom_object_field_index` al estilo MT_Indexes de Salesforce, con una fila por (registro, campo indexado) y el valor en `num_value` / `date_value` / `text_value` (prefijo de 512 caracteres) / `bool_value`, mantenida por el store en la misma transacción que cada escritura (ADR-0001 D38). No se usan columnas generadas ni índices de expresión sobre el JSON: `pg_input_is_valid` y el cast texto→`timestamptz` no son `IMMUTABLE`. Los valores guardados que no parsean se tratan como NULL al ordenar y filtrar (D37).

## Aislamiento con Row-Level Security (RLS)
Siguiendo [Postgres RLS for Multi-Tenant SaaS](https://medium.com/@wsx5031060310guy/postgres-row-level-security-for-multi-tenant-saas-explained-b334200e0834):
```sql
ALTER TABLE custom_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_records FORCE ROW LEVEL SECURITY;

-- A RESTRICTIVE policy only narrows rows already allowed by a PERMISSIVE one;
-- on its own it denies everything. The permissive base allows all rows and
-- tenant_isolation is the actual guard.
CREATE POLICY allow_all ON custom_records
  AS PERMISSIVE
  USING (true)
  WITH CHECK (true);

CREATE POLICY tenant_isolation ON custom_records
  AS RESTRICTIVE
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
```
En cada transacción el middleware ejecuta `SET LOCAL app.tenant_id = '<uuid>'`. La aplicación se conecta con un rol sin `SUPERUSER` ni `BYPASSRLS` (los superusuarios ignoran RLS aunque esté forzado).

## Roles (migrator vs app)
Dos roles fijos, creados **una sola vez por entorno** por un superusuario con `backend/db/bootstrap.sql` (initdb del contenedor en local, un paso `psql` en CI, ops/Terraform en producción); nunca desde las migraciones. Las contraseñas llegan como variables de `psql`, no viven en el archivo.

| Rol | Uso | Atributos |
|---|---|---|
| `vantegrate_migrator` | Dueño de la base y del schema `public`; corre migraciones y `seed-dev` (DDL). Solo CI/CD y tooling. | `LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS` |
| `vantegrate_app` | Conexión del backend en runtime. Solo los `GRANT` por tabla de las migraciones (sin `ALTER DEFAULT PRIVILEGES`; `tenants` solo SELECT, `refresh_tokens` sin DELETE). | `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT` |

`bootstrap.sql` también revoca `CREATE` sobre `public` y `TEMP` sobre la base (a `PUBLIC` y al rol app), otorga `CONNECT` + `USAGE` al rol app y fija su `search_path` en esa base. Ese endurecimiento por base vive en `backend/db/harden_database.sql`, que los runners reutilizan para bases descartables. Las migraciones solo crean tablas, índices, políticas RLS y `GRANT`s al rol ya existente. Como `FORCE ROW LEVEL SECURITY` aplica también al dueño, el seed pasa por `Store::begin_tenant`. Local: `docker compose up -d` (Postgres 17 en el puerto 5433), ver `backend/tests/README.md`.

## Almacenamiento de objetos (archivos, media)
Los binarios no viven en Postgres: van a un bucket **S3-compatible** (MinIO en local, cualquier proveedor S3/R2 en producción) a través del crate `vantegrate-core-storage` (trait `ObjectStore`: `put`, `get`, `delete`, `presign_get`). La tabla `stored_objects` (RLS + `FORCE`, mismo par de políticas) guarda solo metadatos: `module_key`, `object_key`, `content_type`, `size_bytes`, `sha256`, `created_by`, `deleted_at`. El rol app puede `SELECT`, `INSERT` y `UPDATE (deleted_at)`; nunca `DELETE`.

La cola de trabajos en segundo plano es la tabla `jobs` (migración 0022, RLS + `FORCE`, mismo par de políticas): el rol app hace `SELECT`/`INSERT`/`DELETE` (purga de retención) y `UPDATE` solo de `payload`, `run_at`, `attempts`, `locked_until`, `last_error`, `state`, `batch_open`, `updated_at`; el worker reclama por tenant dentro de `begin_tenant`, sin rol ni función cross-tenant. Ver sección *Trabajos en segundo plano* en `05-latency-testing-ops.md` y ADR-0001 D44.
- **Claves por construcción:** `<tenant_id>/<module>/<uuidv7>`, generadas por el crate; ninguna ruta acepta un path del cliente, y toda operación rechaza claves de otro tenant o módulo. Un `CHECK` de la tabla repite el prefijo.
- **Política de subida del llamador:** límite de bytes y lista de `content-type` permitidos, validados antes de tocar la red (413 / 415).
- **Sin configuración:** `STORAGE_S3_*` ausente = "no configurado" (503 `STORAGE_NOT_CONFIGURED`), nunca un fallo de arranque; fallos del proveedor = 502 `STORAGE_ERROR`. Variables y decisión: ADR-0001 D43. Local: `docker compose up -d minio minio-init`.
- **Orden de escritura:** subir el objeto, luego registrar la fila en la transacción del tenant; al borrar, marcar `deleted_at` y después eliminar el objeto del bucket (un objeto huérfano es recuperable, una fila sin objeto no).

## Pedidos: líneas, stock y numeración (T56)

El pedido es un registro del objeto builtin `Order` (cliente, estado, notas). Lo que el registro genérico no puede guardar vive en tablas con RLS + `FORCE` y el mismo par de políticas: `order_items` (líneas con `qty > 0` y `unit_price_cents >= 0` como snapshot de precio), `product_stock` (`quantity >= 0`), el ledger append-only `stock_movements` (`delta <> 0`, motivo `confirm|cancel|rollback|adjust|seed`) y `order_number_counters` (contador por tenant y año para `ORD-AAAA-NNN`, sin huecos).

Las claves foráneas a registros llevan `object_id` y fijan el api name (`Order`/`Product`) con claves compuestas `(id, tenant_id, object_id)` y `(object_id, tenant_id, api_name)`: una línea no puede apuntar a un registro de otro tenant ni a un registro de otro objeto, sin triggers. El stock se siembra una vez desde el campo `stock` del Product y luego solo cambia con una fila del ledger; los locks `FOR UPDATE` se toman en orden de product id. Ver ADR D46.

## Chat: conversaciones, mensajes y outbox (T60)

`chat_folders`, `chat_folder_rules`, `console_conversations`, `console_conversation_reads`, `console_messages`, `console_events` y `chat_outbound_messages` (migración 0026) son tablas con RLS + `FORCE`, mismo par de políticas y FKs compuestas `(id, tenant_id)`. Una conversación es única por `(tenant_id, channel, session_key)`; el mensaje entrante se deduplica por `external_id` (índice único parcial por conversación), nunca por texto. El backend es el hub: cada mensaje a entregar crea una fila de `chat_outbound_messages` en la misma transacción, que un worker reclama con `FOR UPDATE SKIP LOCKED`. `console_events` es solo `SELECT`/`INSERT` para el rol app; los mensajes solo permiten `UPDATE (deleted_at)`; ninguna tabla de chat permite `DELETE` salvo las reglas de carpeta. Decisión: ADR-0001 D52.

Asignación y lectura (S37): `console_conversations` suma `assigned_user_id` (FK compuesta a `users`, `ON DELETE SET NULL` solo sobre la columna del usuario), `assignment_group_key` y `assigned_at`, con `UPDATE` permitido sobre esas tres columnas. Asignar (o desasignar) escribe las columnas y un evento `Assignment` (`previous_value`/`new_value` = ids de usuario o `NULL`) en una sola transacción; si no cambia nada no se escribe nada. `console_conversation_reads` guarda el marcador por usuario (`last_read_message_date`, solo avanza; PK `(tenant_id, conversation_id, user_id)`, RLS + `FORCE`, `SELECT`/`INSERT`/`UPDATE (last_read_message_date, updated_at)`): una conversación está no leída para un usuario si tiene un mensaje entrante más nuevo que su marcador. El store ofrece los filtros `assigned_to`, `unassigned`, `unread_for` y los contadores por vista (Mías, Sin asignar, Necesitan persona, Con el agente, No leídas, Abiertas) en una sola consulta agregada sobre conversaciones abiertas. Por ahora todos ven todo; la asignación no restringe visibilidad.

## Archivos adjuntos de VantiOS (migración `0058`)
Los bytes viven en el almacenamiento de objetos bajo el tenant (`<tenant_id>/vantios/<uuidv7>`, módulo `vantios` de `stored_objects`, migración `0021`/`0046`) y `ai_attachments` ata cada objeto a una conversación: UUIDv7, `tenant_id`, `thread_id`, `message_id` (NULL mientras el archivo solo está subido, se fija una vez al enviar el mensaje), `user_id`, `stored_object_id`, `file_name` (1 a 200), `kind` (`image`, `pdf`, `docx`, `text`), `content_type` (lista cerrada: PNG, JPEG, WebP, PDF, docx, `text/plain`, `text/markdown`), `size_bytes`, `created_at`. Todas las referencias son FKs **compuestas con `tenant_id`** (hilo, mensaje, usuario y el objeto, que además queda fijado al módulo `vantios`: un objeto de chat, Arconte o medios no se puede adjuntar). RLS + FORCE con las dos políticas habituales; el rol de la app puede `SELECT`, `INSERT`, `DELETE` (la API solo borra un archivo pendiente de su dueño) y `UPDATE (message_id)`, nada más. Se borra con su conversación: `ON DELETE CASCADE` en hilo y mensaje; el job de retención (`0052`) además marca `deleted_at` en los `stored_objects` de los hilos purgados en la misma sentencia y borra después las copias del bucket (si falla, queda en el log con su clave para limpiar a mano: la fila ya no existe, no hay reintento).

## Base de conocimiento de VantiOS (migración `0056`)
`vantios_knowledge_chunks` guarda los fragmentos que consulta la herramienta `kb.search`: UUIDv7, `tenant_id UUID NULL`, `doc_slug`, `doc_title`, `section`, `position`, `source` (la cita), `body` (1 a 4000 caracteres), `created_at`/`updated_at` `TIMESTAMPTZ` y `search`, un `tsvector` generado en español (título peso A, sección B, texto C) con índice GIN. **Dos niveles en una tabla:** `tenant_id IS NULL` es conocimiento **global** de Vantegrate (igual para todos, escrito en Markdown en `backend/knowledge/vantegrate/`, formato en `backend/knowledge/README.md`) y `tenant_id` con valor es conocimiento del cliente. RLS + FORCE con `allow_all` más políticas RESTRICTIVE **por comando**: `SELECT` acepta `tenant_id IS NULL OR tenant_id = app.tenant_id`; `INSERT`/`UPDATE`/`DELETE` aceptan solo `tenant_id = app.tenant_id`, o una fila global **únicamente si el usuario de la conexión es el dueño de la tabla** (`vantegrate_migrator`; se compara `current_user`, no un setting que una sesión pueda falsear). Una sesión de tenant nunca crea, cambia ni borra una fila global ni ajena. Las filas globales las sincroniza el comando `migrate` (después de las migraciones, con la conexión del dueño `MIGRATION_DATABASE_URL`) desde los `.md` embebidos con `include_str!` (`vantios/knowledge.rs`): upsert idempotente de lo que hay y borrado de lo que ya no está; hay que desplegar con `migrate` para publicar un cambio de contenido. Una columna `vector` para pgvector (T6) se agrega después con `ALTER TABLE ... ADD COLUMN` sin reescribir nada.

## Modo Offline (Desktop Tauri 2.0 / Mobile UniFFI)
SQLite/libSQL embebido replicando exclusivamente los datos del `tenant_id` autenticado con protocolo bidireccional `push()`/`pull()` ([Turso Sync](https://turso.tech/blog/turso-sync-local-first-sqlite-with-push-and-pull)) o cola *outbox* local con resolución determinista y *tombstones*.
