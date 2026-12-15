# «Ver como» e invitación diferida

Un administrador crea un usuario sin mandarle el correo, entra «como» ese usuario para comprobar qué ve y qué puede hacer, y después le manda la invitación.
Rama `feat/login-as`. Relacionado: `odd/tasks/user-admin.md` (desactivar, cerrar sesiones, cambio de email; migraciones 0056–0058).

## Specs

- **S1 · Probar un usuario antes de invitarlo.** "Tambien hay algo que quiero es que como hacemos para que cuando cree un usuario probar si realmente ve lo que tiene que ver, si puede hacer las acciones que debe y demas sin mandarle el correo y luego bueno poder mandarle el correo, eso podriamos hacerlo?" Decisión: "«Ver como» + invitar después (recomendado)": al crear un usuario se puede no enviar la invitación; el detalle del usuario ofrece «Ver como» y «Enviar invitación» (y reenviar).
- **S2 · Acciones reales, auditadas.** Decisión: "Acciones reales, auditadas": viendo como otra persona el admin puede ejecutar todo lo que esa persona puede; cada acción queda registrada como «admin X en nombre de Y» (auditoría y registros que hoy guardan el actor).
- **S3 · Quién.** Decisión: "Grant propio para admins (recomendado)": grant normal `tool.login-as:execute` asignable en Conjuntos de permisos (regla 7), incluido en los conjuntos de administrador.
- **S4 · A quién.** Decisión: "No a otros administradores (recomendado)": solo usuarios sin `setup:manage`, del mismo cliente, activos.
- **S5 · Duración.** Decisión: "Hasta que salga": la sesión «viendo como» dura hasta que el admin sale (banner fijo «Estás viendo como X · Salir»); al salir vuelve a su propia sesión. Cerrar sesiones del usuario o desactivarlo corta también la vista.

## Tasks

- [x] T1 · S1–S5 · Explorar auth/sesiones (JWT, refresh, generación de sesión de #84, auditoría, alta de usuario e invitación) · explore · ver L3
- [x] T2 · S1 · Alta sin invitación + «Enviar invitación» · worker · PR #92 (rama feat/deferred-invite) (Risk: item 2)
- [x] T3 · S2–S5 · Sesión «Ver como» (backend: token con actor, grant, reglas, auditoría) · worker · commits 0b4abd1, 3606e9b, 914c41a (Risk: item 2)
- [x] T4 · S2, S5 · UI: botón en el detalle del usuario, banner, salir · worker · commit 0c2c299

## Log

- **L1** (pedido original): "Tambien hay algo que quiero es que como hacemos para que cuando cree un usuario probar si realmente ve lo que tiene que ver, si puede hacer las acciones que debe y demas sin mandarle el correo y luego bueno poder mandarle el correo, eso podriamos hacerlo?"
- **L2** Decisiones: "«Ver como» + invitar después (recomendado)"; "Acciones reales, auditadas"; "Grant propio para admins (recomendado)"; "No a otros administradores (recomendado)"; "Hasta que salga".
- **L3** Exploración (T1): el JWT no tiene claim de actor (`vantegrate-core-auth/src/jwt.rs:16-31`); el Principal sale de `sub` (`capability.rs:~100-145`) y responde 403 `PASSWORD_CHANGE_REQUIRED` con `must_change_password` (los invitados lo tienen en true); la invalidación es por `users.session_generation` (0058); auditoría única `setup_audit_trail.actor_id` (0018) más `custom_object_record_audit.actor_id` (0011); el actor se toma de `principal.user.id` en cada handler; alta en `create_invited_user` (`onboarding.rs:~240-340`) con correo incondicional; reenvío ya existe (`POST /admin/users/{id}/password-link`).
- **L4** Diseño técnico (decisión del agente): token «ver como» con `sub` = usuario visto y claim nuevo `act` = admin; sesión en tabla propia (`login_as_sessions`: admin, usuario, inicio, fin) que se renueva solo por su endpoint mientras la sesión no terminó, el admin sigue activo, con el grant y su generación de sesión vigente, y el usuario sigue activo y no es admin; sin refresh normal. El Principal lleva `acting_admin`; con él se ignora `must_change_password`. La auditoría registra al admin sin tocar cada handler: `SET LOCAL app.impersonator_id` en la transacción del tenant y columna `impersonator_id` con default desde ese ajuste en `setup_audit_trail`, `custom_object_record_audit`, `ai_usage_ledger` y una tabla de eventos de la sesión. El consumo de IA se carga al usuario visto (es su sesión) y queda marcado con el admin. Migraciones de esta feature desde `0067` (0065–0066 reservadas para credenciales externas, lección 12). Invitación diferida: `sendInvitation: false` en el alta crea al usuario sin enlace ni correo; «Enviar invitación» reusa `password-link` (emite `Invite` también cuando nunca hubo uno).
- **L5** Verificación: revisiones nativas aprobadas (0b4abd1+3606e9b, 0c2c299, 914c41a); verificador independiente S2–S5 sin bloqueos (migraciones 0001–0068 limpias, rls 212, auth 37, users_admin 23, login_as 9). Refuerzos aplicados (914c41a): una vista abierta por admin (lock + índice único parcial), el logout del admin cierra sus vistas, tests de regresión (rutas de admin, refresh normal, vista anidada, target que pasa a admin). Aviso: el logout dentro de una vista es logout completo del admin.
