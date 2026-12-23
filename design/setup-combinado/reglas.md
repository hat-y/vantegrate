# Reglas de Configuración

Las reglas medibles se comprueban con `node design/setup-combinado/check-rules.cjs`, que recorre todas las pantallas del prototipo a 1440, 1280 y 390 px y sale con 1 si alguna falla.

## Medibles

| Regla | Valor | Origen |
| --- | --- | --- |
| Tamaño / interlineado | 12/16, 14/20, 16/24, 20/28, 24/32, 30/36 | Escala propia. Separa títulos de texto ([NN/g, layer-cake](https://www.nngroup.com/articles/layer-cake-pattern-scanning/)); 1,5 en texto de lectura ([WCAG 1.4.8](https://www.w3.org/WAI/WCAG22/Understanding/visual-presentation.html)) |
| Grosor | 400 texto, 600 títulos, 700 números y título de página | Convención |
| Largo de renglón | hasta 65ch; falla con más de 75 | [Baymard](https://baymard.com/research-articles/line-length-readability): 50–75; WCAG 1.4.8: 80 como máximo |
| Contraste del texto | 4,5:1 o más | [WCAG 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) |
| Zona de toque | 44 px en celular, 24 px en computadora | [WCAG 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum) pide 24; 44 es de `DESIGN.md` §3 |
| Espacios | múltiplos de 4 px | Convención |
| Títulos | un h1 por pantalla, sin saltar niveles | Accesibilidad |
| Bloque azul | uno por pantalla como máximo | Decisión de diseño |
| Tablas | siempre `SetupList` + `DataTable`: buscador y filtros con nombre adentro, cantidad abajo | `DESIGN.md` §5 |
| Ventanas | título, descripción y cierre; enteras en pantalla; en celular, los formularios largos ocupan todo | `Modal` y lección 9 de `AGENTS.md` |
| Margen interno de las cajas | 20 px; 16 en celular. El bloque azul, 28 y 20 | Convención: todo arranca en la misma línea |
| Títulos de sección | alineados con el título de la página | Convención |
| Interruptores y opciones | siempre dibujados y dentro de su fila; elegir uno de varios muestra su círculo | Convención |
| Colores | solo los de `design/system.md` | Sistema de diseño |
| Pantalla | ningún botón fuera, ninguna palabra partida, ningún texto de ayuda cortado | Convención |
| Números | el mismo dato vale lo mismo en todas las pantallas (15 totales cruzados) | Convención |
| Cajas de una misma fila | misma altura | Decisión de diseño |

## De criterio

- **Menú** vertical a la izquierda, 248 px (`DESIGN.md` §3). La gente mira la mitad izquierda el 80 % del tiempo ([NN/g](https://www.nngroup.com/articles/horizontal-attention-leans-left/)) y una lista vertical se recorre mejor ([NN/g](https://www.nngroup.com/articles/vertical-nav/)).
- **Orden**: identidad, lo pendiente (arriba a la izquierda), lo reciente, el resto.
- **Dos distribuciones para ajustes**: una columna de secciones (título a la izquierda, caja a la derecha), y con una columna derecha solo si muestra el efecto de esos ajustes.
- **Primero la decisión, después el dato** que ayuda a tomarla.
- **Sin relleno**: no se explica lo que la pantalla ya muestra, ni se repite un dato en la misma vista.
- **Una caja, un tema** ([NN/g, región común](https://www.nngroup.com/articles/common-region/)).
- **Gráficos**: barras rectas, nunca anillos ni relojes: el largo se compara mejor que el ángulo ([Cleveland y McGill, 1984](https://www.tandfonline.com/doi/abs/10.1080/01621459.1984.10478080); [NN/g](https://www.nngroup.com/articles/dashboards-preattentive/)). Siempre con escala.

## Resumen y Consumo no se repiten

- **Resumen de VantiOS**: ¿se usa y responde bien? Personas, conversaciones, malas respuestas, errores.
- **Consumo y topes**: ¿cuánto cuesta y hasta dónde? Gasto contra presupuesto, proyección, costo por conversación, límites.

## Métricas y disponibilidad

| Métrica | Estándar | Dato hoy |
| --- | --- | --- |
| Gasto contra presupuesto, proyección | [FinOps, presupuesto](https://www.finops.org/framework/capabilities/budgeting/) | Existe; la proyección se calcula en la web |
| Costo por conversación | [FinOps, costo unitario](https://www.finops.org/framework/capabilities/unit-economics/) | Falta contar conversaciones |
| Leídos sin tocar | «Touchless», [cuentas a pagar](https://www.quadient.com/en-us/blog/ap-automation-benchmark-2026) | Existe |
| Esperan a una persona, tiempo de lectura, canal, por día | Operativas | Existen |
| Primera respuesta, resolución | [Zendesk](https://www.zendesk.com/blog/customer-service-metrics-matter/) | Se pueden calcular; falta el backend |
| Resueltos sin una persona | Operativa de bots; sin fuente verificada | Se puede calcular; falta el backend |
| Chats abiertos | Operativa | Existe |
| Chats sin carpeta, por día, por canal | Operativas | Se pueden calcular; falta el backend |
| Personas que usan VantiOS | Adopción | Existe |
| Marcadas como malas | Calidad | Se puede calcular; falta el backend |
| Respuestas con error | Calidad | Falta confirmar si se registra |
| Último ingreso | — | Se puede calcular; falta el backend |
| Último uso de una credencial | — | No se registra |
| Dispositivo, lugar y última actividad de cada sesión | — | No se guardan: hace falta una migración |
| Cambiar mi propio correo | Contraseña actual, enlace al nuevo y aviso al actual ([Slack](https://slack.com/help/articles/207262907-Change-your-email-address), [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html), [Salesforce](https://help.salesforce.com/s/articleView?id=000387986&language=en_US&type=1)) | Existe para administradores; falta la ruta propia |
| Foto de perfil, cargo, teléfono | — | No existen: columna, subida y permisos nuevos |
| Entraste hace poco | — | Solo en el navegador de cada persona |

## Componentes

Números: `MetricCard`. Barras horizontales: `BarList` de Arconte. Barras por día: `UsageChart` de VantiOS, que ya dibuja la proyección y el ritmo del tope. Los dos últimos se mueven a `core/components/ui/` y se comparten. ECharts queda solo para los reportes que arma la IA.

## Lo que esto no prueba

Las reglas evitan errores conocidos; no demuestran que esta pantalla le sirva a nuestros usuarios. Eso se prueba con 5 personas ([NN/g](https://www.nngroup.com/articles/why-you-only-need-to-test-with-5-users/)) sobre el prototipo, sin ayuda:

1. Encontrá qué documentos esperan a una persona.
2. Decí si este mes se va a pasar del presupuesto.
3. Hacé que Arconte use otro modelo.
4. Encontrá qué casilla dejó de recibir correos.
5. Fijate qué puede ver Juan.

Se anota si llega, el primer clic y el tiempo. Se cambia el diseño si en una tarea fallan 2 o más de las 5 personas.
