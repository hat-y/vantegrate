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
- **El asistente de los chats no tiene credencial de OpenRouter**: le pide el modelo a Vantegrate (abajo), que anota
  el costo. Un turno que pasó por ahí no necesita `procesamiento`: si lo manda, se ignora.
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
| Asistente que contesta los chats (Sellium) | Sí | El común (`chat-assistant.json`) pide el modelo a Vantegrate. El anterior, **no** |

El flujo de lectura de facturas **no se modifica ni se borra**: otro sistema puede estar usándolo.

## Asistente de los chats: un flujo para todas las empresas

Vantegrate llama al webhook del chat (`N8N_WEBHOOK_URL`) con `Authorization: Bearer <N8N_WEBHOOK_TOKEN>` si está
configurado. El nodo Webhook tiene que exigir esa clave (credencial Header Auth, que no se commitea).

El orden para exigir la clave (primero Vantegrate, después n8n; para volver atrás, al revés) está en `ops/README.md`.

Cuerpo de cada turno, además de los campos de siempre (`waId`, `displayName`, `wamids`, `userMsg`, `adjuntos`,
`businessPhoneNumberId`, `channel`, `conversationId`, `tenant`, `entorno`):

| Campo | Qué es |
| --- | --- |
| `apiUrl` | Dirección de esa empresa (`https://<empresa>.<dominio>`); todas las llamadas van ahí |
| `turnPass` | Permiso de ese turno: 10 minutos, esa empresa y esa conversación. No guardarlo ni mostrarlo |
| `botId` | El asistente publicado que atiende (Sellium → Asistente del chat); `null` si no hay ninguno publicado |
| `assistantUserId` | La persona elegida ahí, o `null`. Informativo: con el permiso actúa siempre ella, se mande lo que se mande |

Todas las llamadas llevan `Authorization: Bearer {{turnPass}}`. No hace falta token general ni firma HMAC. La
memoria del flujo se separa por `tenant` + `conversationId`, nunca solo por el teléfono.

| Pedido (sobre `apiUrl`) | Cuerpo |
| --- | --- |
| `GET /api/assistant-runtime-configs/{botId}/published` | |
| `POST /api/customers/from-agent` | `{"displayName", "channel": "{{channel}}", "phone", "sessionId": "{{waId}}"}`. En WhatsApp `phone` es `waId` |
| `POST /api/v1/n8n/orders/preview` | `{"items": [{"productId", "qty"}]}` |
| `POST /api/v1/n8n/orders/from-agent` | `{"customerId", "items": [{"productId", "qty"}], "notes"?, "channel": "{{channel}}"}` |
| `POST /api/chat/display-name` | `{"manyChatId": "{{waId}}", "channel": "{{channel}}", "displayName"}` |
| `POST /api/chat/needs-human` | `{"manyChatId": "{{waId}}", "channel": "{{channel}}", "errorSummary"}` |
| `POST /api/v1/agent/llm/chat/completions` | El de OpenRouter |

Con el permiso no se manda `X-Agent-Session-User`.

**El cliente de la conversación.** `customers/from-agent` resuelve **un** cliente por conversación y siempre antes de
pedir. Devuelve `{id, name, created}` con `name` igual al `displayName` enviado (nunca el guardado). `orders/from-agent`
solo acepta ese `id` como `customerId` (otro: 403). En el chat web, un segundo teléfono distinto responde
409 `CONVERSATION_HAS_CUSTOMER`: pedir una persona.

| Respuesta de las rutas | Qué pasó | Qué hace el flujo |
| --- | --- | --- |
| 409 `CONTACT_BLOCKED` | El contacto está bloqueado: no se cargan clientes ni pedidos | Terminar |
| 409 `ASSISTANT_CANNOT_ORDER` | Nadie elegido, o esa persona está inactiva o sin permiso para algún campo (cliente: `Name`, `phone`; pedido: `customerId`, `notes`). La conversación ya pasó a una persona | Contestar normalmente y avisar que alguien va a cargar el pedido. La respuesta de ese turno sí se envía |
| 409 `CONVERSATION_NOT_WITH_ASSISTANT` | Una persona tomó la conversación (o, para clientes y pedidos, la cerró después de emitido el permiso) | Terminar |
| 403 | Otro cliente, otra conversación, o una prueba intentando escribir | No reintentar |

**«Probar en el flujo real»** llega igual que un turno (con `chatInput`, `sessionId` y `channel: "Web"`), con un permiso
de prueba: solo lee la configuración publicada, previsualiza y pide el modelo. Las demás rutas responden 403: el flujo
tiene que contestar igual. El gasto queda como prueba.

El catálogo (`GET /api/products`, `/api/products/{slug}`, `/api/categories`) es público y no cambia.

`channel` va siempre en `display-name` y `needs-human` (si falta, es `Web`). Con el permiso de otra conversación la
respuesta es 403; vencido, mal firmado o en la dirección de otra empresa, 401.

Si el flujo falla en el último reintento, la conversación pasa sola a una persona.

**Pedir una persona** por la ruta hace que la respuesta de ese turno no se envíe (igual que hoy). Para avisar y
despedirse, devolver en la respuesta del webhook `needsHuman: true` y `needsHumanReason` junto al texto.

**El modelo** (nodo «OpenRouter Chat Model», u OpenAI compatible): Base URL `{{apiUrl}}/api/v1/agent/llm` y como
API key el `turnPass`. Vantegrate reenvía `model`, `messages`, `tools` (solo de tipo `function`), `tool_choice`,
`parallel_tool_calls`, `temperature`, `top_p`, `max_tokens`, `max_completion_tokens`, las penalizaciones, `stop`,
`seed`, `response_format`, `reasoning`, `reasoning_effort` y `stream`; el resto se descarta. Pedido de hasta 1 MiB
y 120 s por llamada. Se rechazan (400) los modelos que buscan en la web (`:online`, `perplexity/…`, `…-search-…`, `…-deep-research`) y las
partes de tipo `file`: se cobran aparte.
Límites para que un flujo en bucle se frene solo: cada respuesta hasta 4096 tokens (`max_tokens` se baja o se
agrega), **15 llamadas por mensaje** y 60 por minuto en una conversación.

| Respuesta | Qué pasó |
| --- | --- |
| 401 | Permiso ausente, vencido o de otra empresa |
| 409 `CONVERSATION_NOT_WITH_ASSISTANT` | Una persona tomó la conversación |
| 429 `AI_APP_CAP_REACHED` / `TURN_CALL_LIMIT` / `RATE_LIMITED` | Tope de Sellium / más de 15 llamadas en el mensaje / demasiadas en la conversación |
| 402, 429, 502, 504, otros 4xx | Falla del proveedor, en el formato de error de OpenAI y sin su texto |

### El flujo común (`chat-assistant.json`)

Workflow **«Vantegrate · Asistente de los chats»**, probado con n8n **2.49.9**. No tiene ninguna empresa, dirección,
asistente ni persona fija. El flujo anterior no se modifica: queda como vuelta atrás.

- **Herramientas dentro del mismo flujo**, sin subflujos: la dirección y el permiso salen del Webhook y el modelo solo
  elige qué buscar o qué productos calcular. Un subflujo obligaba a pasarle el permiso (y lo guardaba en otra
  ejecución) y había que reconectarlo por id al importar.
- **El modelo**: nodo OpenAI Chat Model con una credencial cuyos dos campos son expresiones. n8n la resuelve en cada
  ejecución, así que dos empresas a la vez no se mezclan y no se guarda ninguna clave.
- **Errores del modelo**: n8n solo deja un texto genérico, así que el flujo le pregunta a Vantegrate con un pedido
  vacío (no llama a ningún modelo). Conversación tomada: termina sin contestar. 15 llamadas: pide una persona. Tope,
  proveedor caído u otro: responde 503, Vantegrate reintenta y al último intento pasa la charla a una persona.
- **Límites**: el agente da hasta 10 vueltas (de las 15 llamadas por mensaje); si las agota, pasa a una persona. Cada
  llamada al modelo espera 45 s y no se repite dentro del flujo, y la ejecución entera se corta a los 100 s con un 500:
  antes de los 120 s que espera Vantegrate, así el reintento no se cruza con el intento anterior.
- **Pedido y persona**: si al confirmar el modelo además pidió una persona o no estaba seguro, el pedido se crea, la
  charla pasa a una persona y el cliente lee las dos cosas.
- **Memoria**: tabla `vantegrate_chat_memory`, clave `tenant:conversationId` (`test:…` en las pruebas).

#### Instalación (en la interfaz de n8n; ningún valor se commitea)

1. En Vantegrate: `N8N_WEBHOOK_TOKEN` configurado (`ops/README.md`) y `N8N_TIMEOUT_MS=120000`. Con los 25 s de
   fábrica, un turno con varias llamadas al modelo se corta y se reintenta mientras el flujo sigue corriendo.
2. En cada empresa: Sellium → Asistente del chat, elegir la persona y publicar un asistente.
3. Importar `chat-assistant.json` (queda inactivo). **Escribir `ALLOWED_BASE_DOMAIN`** en las primeras líneas del
   nodo «00 · Mapear turno»: el dominio bajo el que viven las empresas, sin `https://` ni barra (si la empresa `acme`
   está en `https://acme.ejemplo.com`, se escribe `ejemplo.com`). Solo se aceptan direcciones
   `https://<una etiqueta>.<dominio>`, sin puerto, usuario ni ruta. Mientras no se escriba, todo pedido se rechaza:
   Vantegrate reintenta y la charla pasa a una persona. No commitear el valor, y revisarlo al volver a importar.
   Como no se guardan ejecuciones, el motivo («Falta configurar ALLOWED_BASE_DOMAIN») lo recibe el Error Workflow.
4. Elegir estas credenciales:

   | Nombre | Tipo | Nodos | Campos |
   | --- | --- | --- | --- |
   | Vantegrate chat (webhook) | Header Auth | Webhook | Name `Authorization`, Value `Bearer <N8N_WEBHOOK_TOKEN>` |
   | Vantegrate · modelo del turno | OpenAI | Modelo (Vantegrate) | los dos como **expresión** (abajo) |
   | Vantegrate chat (memoria) | Postgres | Postgres Chat Memory, Reservar pedido, Anotar pedido | la base de la memoria; el usuario tiene que poder crear tablas |

   - API Key: `{{ $('Webhook · Vantegrate').first().json.body.turnPass }}`
   - Base URL: `{{ $('Webhook · Vantegrate').first().json.body.apiUrl }}/api/v1/agent/llm`

   Si n8n prueba la conexión de esa credencial, puede fallar: fuera de una ejecución no hay turno.
5. En Settings del flujo, elegir el Error Workflow y comprobar que no guarde ejecuciones (así viene).
6. Activar, apuntar `N8N_WEBHOOK_URL` a `…/webhook/vantegrate-chat-assistant`, recrear la API y probar con
   «Probar en el flujo real». Para volver atrás, poner la dirección anterior.

#### Qué guarda

- **Ejecuciones**: ninguna, ni las fallidas (para depurar, activar «guardar fallidas» en Settings y volver a
  apagarlo: esas guardan el pedido entero). n8n igual escribe cada una y la marca borrada: el `turnPass` (vence a los
  10 minutos), la clave del webhook y el mensaje quedan en su base hasta la limpieza, por defecto cerca de 1 h 15 min
  (`EXECUTIONS_DATA_HARD_DELETE_BUFFER`, `EXECUTIONS_DATA_PRUNE_HARD_DELETE_INTERVAL`), y en las copias de esa base.
  No van a los registros de n8n.
- **Memoria** (`vantegrate_chat_memory`): mensajes, nombre y teléfono, sin vencimiento. La crea el nodo.
- **Pedidos por turno** (`vantegrate_turn_orders`, en la misma base): la crea «Reservar pedido». Guarda un hash de
  empresa, conversación y primer mensaje del turno, el id y número del pedido y la fecha; ningún dato personal. Lo de
  más de 7 días se borra al cargar el pedido siguiente.

#### Pedidos repetidos

`orders/from-agent` no tiene clave de idempotencia, por eso el flujo reserva el turno antes de crear. Un reintento
repite la confirmación; si llega mientras el primero sigue creando, no crea nada y pasa a una persona. Quedan: una
segunda confirmación escrita por el cliente es otro pedido (como antes); si la respuesta de la creación se pierde, se
pide una persona aunque el pedido pueda existir. Si la API llega a aceptar una clave de idempotencia, «Reservar
pedido», «Anotar pedido» y la tabla sobran.

#### La clave del webhook

`apiUrl`, `tenant` y `conversationId` se toman del pedido. `ALLOWED_BASE_DOMAIN` impide apuntar el flujo fuera de la
plataforma, pero quien tenga `N8N_WEBHOOK_TOKEN` puede mandar turnos: tratarla como secreto de producción.

#### Prueba

`scripts/n8n/chat-assistant-test.sh`: n8n y Postgres en Docker, la API de la rama sobre una base descartable y un
modelo simulado (nada sale de la máquina). Usa los puertos 4501 a 4505 y borra lo que crea; tarda unos 8 minutos.
En su copia temporal del flujo escribe el dominio `vg.test` y permite `http` en su puerto. Si ya hay una corrida (o
quedaron sus recursos `vg-t28-*`), termina sin tocarlos.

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
