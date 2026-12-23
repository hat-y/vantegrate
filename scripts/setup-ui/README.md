# Control de reglas de Configuración

Mide pantallas de Configuración de la app levantada contra `design/setup-combinado/reglas.md`, a 1440×900, 1280×800 y 390×844. Solo mira el contenido de la página y las ventanas abiertas, no el encabezado ni el menú.

## Cómo correrlo

```bash
bash scripts/dev/vantios-demo.sh            # en otra terminal
node scripts/setup-ui/check-rules.mjs       # todas las rutas
node scripts/setup-ui/check-rules.mjs --screenshots /tmp/capturas /setup/sellium/modelo-ia
node --test scripts/setup-ui/check-rules.test.mjs
```

Usa Playwright de `apps/web/node_modules`.

| Variable | Por defecto |
| --- | --- |
| `SETUP_CHECK_URL` | `http://bravik.localhost:3000` (solo `localhost` o `*.localhost`) |
| `SETUP_CHECK_EMAIL` | `admin@bravik.example.test` |
| `SETUP_CHECK_PASSWORD` | la contraseña de la demo |

Salida: `0` se cumplen todas; `1` falla alguna; `2` no se pudo medir (URL no local, ruta desconocida, app caída o ingreso rechazado).

No guarda nada: fuera de las lecturas solo salen el ingreso y la renovación de la sesión; cualquier otro pedido se corta y se informa al final.

## Agregar pantallas

Sumar la ruta a `ROUTES` en `check-rules.mjs`. La base de la demo casi no tiene datos: si la pantalla se ve distinta cuando los hay, sumar ese estado a `STATES` en `states.mjs` (o a su archivo en `states/`), que cambia la respuesta solo dentro del navegador. `act(page)` entra a un detalle o abre una ventana antes de medir. La captura termina con el nombre del estado.

La pantalla marca:

- `data-setup-box` en cada caja blanca (sin ninguna, la pantalla falla);
- `data-setup-panel="navy"` en el bloque azul;
- `data-setup-row` en cada grupo cuyas cajas tienen que medir lo mismo.

Lo que no está marcado no se mide como bloque azul ni como fila. La última parte de la salida dice cuántas marcas encontró.

## Excepciones

- Texto oculto a la vista (solo para lectores de pantalla): no se mide.
- Controles deshabilitados: sin contraste mínimo (WCAG 1.4.3).
- Un enlace dentro de una oración: sin zona mínima de toque (WCAG 2.5.8).
- Lo que queda al costado dentro de una tabla ancha de `DataTable`, que se desplaza a propósito.
- Espacios de 2 px o menos (compensan bordes) y márgenes `auto`.
- Palabras con `-` o `/` pueden partirse ahí.
- Casillas y círculos nativos: sus colores los pinta el navegador.
- Fondos translúcidos: no se comparan con la paleta.

La paleta sale de las variables de color de los `.css` de `apps/web/src`, resueltas en el navegador.

## Lo que no mide

- Que el mismo número coincida entre pantallas: era una regla de los datos inventados del prototipo.
- El texto dentro de gráficos SVG.
- Que una tabla tenga buscador, filtros y cantidad: solo que sea `DataTable`.
- Ventanas que haya que abrir a mano: se miden si la pantalla carga con una abierta.
