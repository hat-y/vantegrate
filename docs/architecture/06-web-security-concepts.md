# 06. Seguridad web desde primeros principios

Qué protege cada control, por qué existe y dónde está en el código. Las reglas exactas viven en
[04](04-auth-permissions-mcp.md) (origen, sesión, permisos) y en [`ops/README.md`](../../ops/README.md)
(límites y sus valores).

Todo sale de cuatro hechos:

| Hecho | Ataque | Defensa |
| --- | --- | --- |
| El servidor no ve personas, ve pedidos | Pedido falsificado (CSRF) | Control de origen |
| El navegador obedece a cualquier página | Código inyectado (XSS), página disfrazada (clickjacking) | CSP y encabezados |
| Los recursos se acaban | Abuso y denegación de servicio | Límites y costo acotado |
| Casi todo el código que corre es ajeno | Librería vulnerable | Versiones fijas y chequeo diario |

## 1. Identidad no es intención

El navegador suele adjuntar la sesión solo. Tenerla prueba **quién** sos, no que **quisiste** hacer algo: otra
página abierta puede mandar un pedido en tu nombre.

- **Control:** un cambio que el navegador dice que viene de otro sitio se rechaza con 403. Una página no puede
  falsificar ese dato (`Sec-Fetch-Site`, `Origin`).
- **También el ingreso.** Se puede atacar al revés: meterte en la cuenta del atacante para que cargues ahí tus
  datos. Por eso el control no depende de que haya una sesión.
- **La dirección de otra empresa también es otro sitio**, aunque comparta el dominio.
- **Quedan afuera** el chat público, que vive en otras páginas, y los webhooks, que traen su propia firma.
  Ninguno lee la sesión.
- **Código:** `apps/web/src/core/security/origin.ts`, `backend/crates/vantegrate-core-api/src/origin_guard.rs`.
  Van los dos porque Caddy manda parte de los pedidos directo a la API.

## 2. Un texto puede volverse código

Para el navegador, un comentario y un programa llegan por el mismo lugar. Si un texto malicioso se cuela como
código, corre con los permisos de quien mira la página.

- **CSP (qué puede correr):** cada página lleva una clave de un solo uso y solo corren los programas que la
  tienen. Es la segunda barrera, por si falla la primera.
- **Está en modo aviso:** registra lo que bloquearía (`csp-violation`) y no corta nada. Pasa a bloqueo después
  de revisar los avisos de uso real.
- **Clickjacking:** otros sitios no pueden mostrar la app adentro de la suya para que toques un botón sin verlo.
- **La excepción: el chat web de cada empresa** (`/chat-web/<clave del canal>`). Es la única página que otro
  sitio puede mostrar adentro: su `frame-ancestors` se arma en cada pedido con los sitios que la empresa
  autorizó (solo `https`), no lleva `X-Frame-Options`, su CSP sí bloquea, no lee ni deja cookies, y una clave
  que no abre nada responde una página vacía que nadie puede enmarcar. Para que aparezca, la CSP del sitio del
  cliente tiene que permitir la dirección de la empresa en `script-src` y `frame-src`. El código de la página
  del cliente solo habla con el chat para decir «abierto», «cerrado» y si es un celular.
  La web le pide el canal a la API una vez por carga y reutiliza la respuesta 10 segundos (por empresa y
  canal): **un sitio que se quita de la lista puede seguir mostrando el chat hasta 10 segundos**, o hasta un
  minuto mientras la API no responda o esté limitando. Un canal desconocido o cerrado nunca se guarda.
  Código: `apps/web/public/chat-web.js`, `core/security/chatWeb.ts`, `core/modules/web-chat/loadChannel.ts`,
  `middleware.ts`.
- **HSTS:** en producción el navegador usa siempre la conexión cifrada.
- **Código:** `apps/web/src/core/security/{csp,headers,cspReport}.ts`.

## 3. Pedir es barato, responder es caro

Si mandar un pedido no cuesta nada y procesarlo cuesta mucho, alguien puede tirar el sistema o hacernos gastar.

- **Límites por persona o por visitante**, según qué se protege: ingreso, webhooks, VantiOS y las llamadas al
  modelo del asistente (por conversación).
- **Un pedido con firma válida no se rechaza ni espera por los falsos de otros.** Si no, el límite sería el arma
  del atacante.
- **El trabajo depende del tamaño real de lo recibido**, no de lo que el archivo dice tener. Una foto puede
  declarar miles de datos que no trae.
- **Código:** `backend/crates/vantegrate-core-api/src/{abuse_limit,photo_clean}.rs`.

## 4. ¿A quién le creo cuando habla por otro?

Los límites por visitante necesitan la dirección real de cada uno, pero la API recibe los pedidos a través de
Caddy y de la web. `TRUSTED_PROXIES` responde una sola pregunta: **¿a quién le creo cuando dice «este pedido es
de otra persona»?** No es una lista de quién puede escribir.

| Quién | ¿Va en `TRUSTED_PROXIES`? | Cómo se lo reconoce |
| --- | --- | --- |
| Caddy y la web | Sí: pasan pedidos de otras personas | Por la red interna |
| Un balanceador o CDN delante de la app | Sí, y hay que ajustar Caddy | Por su dirección |
| n8n, un ERP u otro sistema que escribe | No: habla en nombre propio | Por su clave |
| Un sistema al que le escribimos nosotros | No | Su clave va en Credenciales externas |

Agregar de más debilita: quien está en la lista puede decir que viene de cualquier dirección y esquivar los
límites.

## 5. Código ajeno: confiar, pero verificar

- **Versiones exactas** en compilaciones y acciones de CI: lo que se prueba es lo que se publica.
- **Chequeo diario** de vulnerabilidades conocidas. No es un check obligatorio, para que un aviso nuevo no frene
  un PR que no tiene nada que ver.
- **Código:** `.github/workflows/security-advisories.yml`, `scripts/security/`.

## La idea que une todo

**Defensa en capas:** cada barrera supone que la anterior puede fallar. Por eso el origen se mira en la web y en
la API, y la CSP existe aunque el código ya escape los textos.

## Antes de agregar algo nuevo

- **¿Una ruta que cambia datos?** Ya queda cubierta por el control de origen. Pedir una excepción exige que no
  lea la sesión y que tenga su propia firma o clave.
- **¿Un programa, una fuente o una imagen de otro dominio?** Hay que sumarlo a la CSP o aparecerá en los avisos.
- **¿Un encabezado más estricto en una ruta?** Se declara en `headers.ts`: los globales pisan el de la ruta.
- **¿Una acción cara o que gasta dinero?** Lleva límite, y se cuenta antes de gastar.
- **¿Un sistema externo?** Clave propia, nunca una dirección de confianza.
