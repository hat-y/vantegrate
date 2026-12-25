# Flujos de n8n

## Regla: todo flujo que usa IA informa lo que gastó

Vale para cualquier agente o flujo, nuevo o existente (regla 9 de `AGENTS.md`). La respuesta del webhook lleva
`procesamiento` al lado de lo que ya devuelve:

```json
{
  "output": "…",
  "procesamiento": {
    "modelo": "openai/gpt-6-luna",
    "tokens_entrada": 900,
    "tokens_salida": 40,
    "costo_usd": 0.00123
  }
}
```

- **Valores reales** de esa ejecución: OpenRouter los devuelve en `model`, `usage.prompt_tokens`,
  `usage.completion_tokens` y `usage.cost`. Si el flujo llama a varios modelos, se suman los tokens y el costo, y
  `modelo` es el que respondió.
- **Si no se sabe el costo, se omite `costo_usd`.** Nunca se manda 0 ni un estimado: 0 significa gratis.
- **También si el flujo falla después de gastar**, con `"ok": false` y su `procesamiento`.
- **La credencial de OpenRouter es la del cliente**, nunca una compartida: el tope general es el de su cuenta.
- La app y la persona las pone el backend; el flujo no las manda.

Sin esto los usos figuran como «sin costo informado» y **no cuentan para los topes** de Configuración → Aplicaciones →
Consumo y topes.

**Al sumar un agente o flujo nuevo:** (1) el flujo devuelve `procesamiento`; (2) quien lo llama desde el backend guarda la
fila con `ai_ledger::record` y un `source` propio, agregado al CHECK de `ai_usage_ledger` y a `AiUsageKind`; (3) respeta el
tope de su app (`ai_usage::ensure_open` o `stopped`); (4) una prueba de contrato comprueba las tres cosas; (5) se hace una
ejecución real y se mira que aparezca con su costo en Consumo y topes.

| Flujo | Lo usa Vantegrate | Informa su costo |
| --- | --- | --- |
| Lectura de facturas y documentos | **No**: Arconte le pide a OpenRouter desde el backend | Sí |
| Asistente que contesta los chats (Sellium) | Sí | **Todavía no** |

El flujo de lectura de facturas **no se modifica ni se borra**: otro sistema puede estar usándolo.

## Correo entrante → Arconte

Workflow **«Vantegrate · Correo entrante → Arconte»** (`inbound-email-arconte.json`). Lee la casilla global
`vantegratedemo@gmail.com` por IMAP y entrega cada mail crudo, firmado, a
`POST /api/v1/webhooks/inbound-email` (`backend/crates/vantegrate-core-api/src/email_intake.rs`).
n8n solo transporta: el backend resuelve cliente y casilla por destinatario, lee adjuntos y crea los documentos
(`odd/tasks/email-intake.md`, S3 y S9). Un lector IMAP del backend podrá reemplazarlo usando la misma entrada.

Nodos: **Correo entrante (IMAP)** (INBOX, no leídos, formato «resolved», marca como leído) → **Firmar payload**
(Code: destinatarios del sobre, reconstrucción RFC 822, base64 y HMAC) → **Entregar a Vantegrate** (HTTP, 3 intentos con 5 s, timeout 60 s) →
error → **Fallo de entrega** (Stop and Error, dispara el error workflow «Error Handler - Alerta por mail»).

### Esquema de firma (el de `ProviderGateConfig`)

- `Authorization: Bearer <N8N_PROVIDER_TOKEN>`.
- Cuerpo JSON `{"recipients":[...],"rawMessage":"<base64 RFC 822>"}`, enviado byte a byte como se firmó.
- `X-Webhook-Timestamp: <segundos unix>` (tolerancia 300 s) y `X-Webhook-Signature: t=<mismo timestamp>,v1=<hex>`,
  con `hex = HMAC-SHA256(clave, cuerpo)`; la clave es `N8N_PROVIDER_HMAC_KEY` decodificada de hex a bytes.
- Destinatarios: `Delivered-To` / `X-Original-To` / `X-Forwarded-To` y, si faltan, `To` / `Cc` (nunca el remitente).

### Configuración en n8n (una vez, en la UI; nunca se commitean secretos)

1. Importar `inbound-email-arconte.json` (Workflows → Import from file). Queda **inactivo**.
2. Crear la credencial **IMAP** «Gmail vantegratedemo (IMAP)»: usuario `vantegratedemo@gmail.com`, contraseña de
   aplicación de Google (cuenta con verificación en dos pasos), host `imap.gmail.com`, puerto `993`, SSL activado.
   Seleccionarla en el nodo «Correo entrante (IMAP)».
3. Crear la credencial **Header Auth** «Vantegrate inbound-email (Bearer)»: Name `Authorization`, Value
   `Bearer <N8N_PROVIDER_TOKEN de producción>`. Seleccionarla en «Entregar a Vantegrate».
4. Definir la variable de entorno **`VANTEGRATE_INBOUND_HMAC_KEY`** = `N8N_PROVIDER_HMAC_KEY` de producción (hex).
   Esta instancia no tiene Variables (licencia) y el sandbox del Code no puede leer credenciales; el nodo lee
   `$env`. Si el host bloquea `$env` en nodos (`N8N_BLOCK_ENV_ACCESS_IN_NODE=true`), hay que permitirlo o pegar la
   clave en la constante `KEY_HEX` del nodo «Firmar payload» solo en la UI, sin exportarla.
5. El workflow ya tiene como error workflow a «Error Handler - Alerta por mail» (no se modifica).

URL del backend: `https://bravik.my.vantegrateos.com/api/v1/webhooks/inbound-email`. La ruta no resuelve cliente
por Host (lo hace por destinatario), así que sirve cualquier host de cliente que Caddy enrute a `/api/v1/*`.

### Activación

Activar **solo después** de desplegar el PR #111 y de fijar `EMAIL_INBOUND_ADDRESS=vantegratedemo@gmail.com` en
producción (secret `EMAIL_INBOUND_ADDRESS` del entorno `production` + workflow `configure-env`). Antes, el
backend responde 404 y el correo queda marcado como leído.

Probar: enviar un mail con adjunto a `vantegratedemo+<cliente>.<casilla>@gmail.com` (alias que muestra Setup →
Integraciones → Correo) y revisar la ejecución en n8n (HTTP 202) y la mesa de entrada de Arconte.

### Lectura IMAP desde el backend (casilla propia del cliente)

Una casilla con dirección propia puede leerse directo desde el backend, sin n8n ni reenvío
(`odd/tasks/email-imap-reader.md`): Setup → Integraciones → Correo → casilla → «Lectura (IMAP)», con una
credencial de usuario y contraseña de Credenciales externas. Un job de la cola `email-imap` revisa cada casilla
cada ~2 minutos, solo lee (`EXAMINE` + `BODY.PEEK[]`, nunca marca, mueve ni borra), recuerda el último UID y
entrega por la misma entrada (`email_intake::ingest`). Arranca desde los correos que lleguen después de
conectarla. Este workflow de n8n sigue sirviendo a la casilla global y a los alias por reenvío.

### Límites conocidos

- «Marcar como leído» ocurre al leer: si la entrega falla tras los reintentos, el correo no se reprocesa solo;
  el error workflow avisa y se reenvía a mano (marcarlo como no leído en Gmail).
- En formato «raw» el nodo IMAP v2 entrega solo la parte TEXT, sin encabezados (sin destinatarios). Por eso lee en
  «resolved» y «Firmar payload» reconstruye el mensaje: encabezados originales (un encabezado repetido, como
  `Received`, conserva solo su última línea), texto, HTML y cada adjunto. No es el mensaje byte a byte: la
  estructura MIME original (partes en línea, firmas S/MIME) no se conserva. Lo reemplaza el lector IMAP del backend (T7).
- Si `N8N_PROVIDER_HMAC_KEY` no está definida en el backend (solo Bearer), la firma se ignora y `KEY_HEX` puede
  llevar cualquier hex de 32 caracteres.
