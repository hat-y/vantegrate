# Alta de usuarios con invitación y recuperación por enlace

Alta de usuarios desde el Setup con invitación por correo, recuperación de contraseña por enlace (pedida por la persona o enviada por el admin) y envío por SMTP con una casilla Gmail con contraseña de aplicación.
Rama `feat/user-onboarding` desde `main` (8f85ac1). Push, PR y merge con CI verde autorizados por el usuario para esta tanda de trabajo.

## Specs

- **S1 · Alta con invitación.** "el tema de registrar un nuevo usuario, nosotros le enviamos su correo y su contrasenia y luego ellos tienen que cambiar o como es" → decisión final: el admin crea al usuario en el Setup (nombre, email, conjuntos de permisos) y el sistema le envía un correo de invitación con un enlace para crear su contraseña; no hay contraseña temporal. Inicia sesión con su email en la dirección de su cliente.
- **S2 · Recuperación por enlace.** "lo de reseteo de contrasenia estaria bueno que sea con un link que ahi redireccione al recuperar contrasenia en vez de darle una contrasenia". «¿Olvidaste tu contraseña?» en el login envía un enlace para elegir una nueva; la respuesta es siempre la misma exista o no el email. El admin tiene «Enviar enlace de recuperación» en cada usuario; nunca ve ni genera una contraseña.
- **S3 · Envío con una casilla existente.** "No podemos usar un correo que tenemos con una app y enviar correos asi? SOlo para poder probar." Decisiones: "Gmail / Google Workspace" (SMTP `smtp.gmail.com:587` STARTTLS con contraseña de aplicación) y "Siempre la casilla real" (también en dev; los tests automáticos usan un simulador SMTP y nunca envían correos reales). Credenciales solo en variables de entorno, nunca en el repo.
- **S4 · Seguridad de los enlaces.** Enlaces de un solo uso, con vencimiento (invitación 48 h, recuperación 1 h), guardados solo como hash, limitados por tenant con RLS (AGENTS regla 2); usar uno fija la contraseña, quita `must_change_password` y revoca las demás sesiones; pedidos de recuperación con límite de frecuencia; contraseña nueva con el mínimo vigente de contraseña nueva.
- **S5 · Sin contraseñas permanentes elegidas por otro.** `POST /api/v1/auth/register` hoy crea usuarios con contraseña tipeada por el admin y sin `must_change_password` (contraseña permanente). Se reemplaza por el alta con invitación (S1).

## Tasks

| ID | Specs | Tarea | Ruta | Commit |
|---|---|---|---|---|
| T1 | S3 | Mailer SMTP (config por entorno, plantillas en español de invitación y recuperación, simulador para tests) | worker | — |
| T2 | S1, S2, S4, S5 | Tokens de contraseña (migración con RLS), endpoints de alta con invitación, envío de enlace por el admin, olvido público, canje del enlace; register reemplazado; tests de contrato | worker | — |
| T3 | S1, S2 | Web: «Nuevo usuario» y «Enviar enlace de recuperación» en el Setup, «¿Olvidaste tu contraseña?» y página para crear o elegir contraseña; tests y e2e | worker | — |
| T4 | S1–S5 | Verificación independiente, revisión, e2e, prueba real con la casilla, PR y merge | verify | — |

## Log

- **L1** "Okey por otra parte, el tema de registrar un nuevo usuario, nosotros le enviamos su correo y su contrasenia y luego ellos tienen que cambiar o como es". Exploración: hoy solo `provision` crea usuarios con contraseña de un solo uso y `must_change_password`; `/auth/register` crea con contraseña del admin sin forzar el cambio; no hay correo, ni recuperación, ni pantalla de alta. Primera decisión: "Primero la rápida, después correos".
- **L2** "Si me gusta, o sea nosotros le enviariamos un correo y de ahi iria a resetear contrasenia verdad? Con que iniciaria sesion con su usuario?" → usuario = email, en la dirección del cliente.
- **L3** "No podemos usar un correo que tenemos con una app y enviar correos asi? SOlo para poder probar. Ademas lo de reseteo de contrasenia estaria bueno que sea con un link que ahi redireccione al recuperar contrasenia en vez de darle una contrasenia". Decisiones: "Gmail / Google Workspace" y "Siempre la casilla real". Se pasa directo a invitación y recuperación por enlace (reemplaza la etapa de contraseña temporal).
