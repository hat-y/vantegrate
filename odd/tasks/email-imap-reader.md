# Lectura IMAP de la casilla propia del cliente desde el backend

T7 de `odd/tasks/email-intake.md`, primera entrega: el backend lee por IMAP la casilla propia de una casilla de Vantegrate y entrega cada mail por la misma entrada que el webhook (`email_intake::ingest`), sin n8n ni reenvío. OAuth de Google y Microsoft queda para la segunda entrega.
Rama `feat/email-imap-reader`. Relacionado: `odd/tasks/email-intake.md` (S9, S14, L17), Credenciales externas (0069, 0073), jobs (`vantegrate-core-store/src/jobs.rs`, patrón `enqueue_job_unless_recent` de `vantios/retention.rs`).

## Specs

- **S1 · Orden de entrega.** Origen (S9 de email-intake): "Si luego esto se quiere cambiar a querer tocar el backend se puede tambien, verdad?" Decisión: "IMAP primero, OAuth después (Recomendado)": primera entrega IMAP con usuario y contraseña de aplicación (Gmail, Outlook, cualquier proveedor) leído por un job del backend; OAuth de Google y Microsoft en una segunda entrega sobre el mismo lector.
- **S2 · App OAuth (segunda entrega).** Decisión: "Una app de Vantegrate para todos (Recomendado)": el cliente solo aprieta «Conectar» y acepta. No se implementa en esta entrega.
- **S3 · No tocar la casilla del cliente.** Decisión: "No tocarla: recordar hasta dónde leyó (Recomendado)": se guarda el último UID leído por carpeta y nunca se modifica la casilla del cliente (sin marcar leído, sin mover, sin borrar); si la entrega falla, se reintenta sola.
- **S4 · Frecuencia.** Decisión: "Cada 2 minutos (Recomendado)": cada casilla conectada se revisa cada 2 minutos.
- **S5 · Credenciales (regla 8 de AGENTS.md).** "toda API key, token o secreto de servicios externos y de clientes se gestiona únicamente en **Setup → Integraciones → Credenciales externas** (`external_credentials`, cifrada con AES-256-GCM, de solo escritura y gobernada por `tool.external-credentials:execute`). Nunca exponer secretos en texto plano en respuestas, logs ni prompts de LLM; los flujos y agentes solo referencian el identificador de la credencial y el backend inyecta el secreto en memoria."
- **S6 · Permisos (regla 7 de AGENTS.md).** "toda funcionalidad nueva [...] expone un grant `tool.<clave>:execute` que el admin asigna en Conjuntos de permisos". Configurar la lectura de una casilla usa el grant existente `tool.email-mailbox:execute`.

## Tasks

- [ ] T1 · S1, S3–S6 · Backend: migración 0077 (configuración de lectura IMAP por casilla y su cursor UID/UIDVALIDITY), job periódico `email-imap` cada 2 min por casilla, lector IMAP (TLS, `BODY.PEEK[]`, solo UIDs nuevos) que llama a `ingest` con la dirección propia de la casilla, API de administración (configurar, probar conexión, estado), typeshare, tests · worker · Risk: items 2 y 5 (credenciales, nueva dependencia)
- [ ] T2 · S1, S5, S6 · Web: en Setup → Integraciones → Correo, sección «Lectura directa (IMAP)» por casilla (credencial de Credenciales externas, servidor, puerto, carpeta, «Probar conexión», estado y último error) · worker · después de T1
- [ ] T3 · S1–S6 · Verificación independiente, docs (`ops/n8n/README.md`, `docs/architecture/04`), review nativa · verify

## Log

- **L1** Pedido: elegir T7 (`"T7: el backend lee la casilla del cliente (Recomendado)"`) y luego las cuatro decisiones S1–S4 citadas arriba. Contexto del explorador: no hay OAuth ni IMAP en el backend; `ingest(state, recipients, raw)` es idempotente por `(mailbox_id, message_id)` y `source_reference`; `external_credentials` guarda un secreto por `provider` con `auth_type` basic + `username` + `base_url` (0073); no hay cron, el patrón periódico es `enqueue_job_unless_recent`; próxima migración libre 0077 (`origin/main` termina en 0076).
