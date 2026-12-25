# Arconte

Arconte recibe comprobantes de proveedores, los lee, deja revisar lo que no cierra, y exporta los que ya están aprobados.

La app tiene tres pestañas: **Estadísticas**, **Mesa de entrada** y **Consola**. La Consola es la misma que la de Sellium: las facturas que llegan por el chat se ven ahí. Quien no tiene la licencia de chat no ve esa pestaña.

## Quién entra

Hace falta la licencia `arconte` del tenant y el permission set **Operador de Arconte**. Ese set deja ver la app y las pestañas, leer, corregir, borrar, aprobar, exportar y anular. No deja cambiar la configuración.

Anular tiene su propio permiso, **Anular documentos**, que se da en Conjuntos de permisos junto a aprobar y exportar. Los conjuntos que podían eliminar documentos lo reciben, y donde un conjunto de silenciado quitaba ese permiso también quita el de anular.

La Consola, además, pide el permiso de lectura del chat (`tool.chat-console-read:execute`), que el set ya trae, y la licencia `sellium-chat`.

Quien administra la configuración entra a **Configuración → Arconte**. Ahí se ven los valores y se guardan. Quien no administra esa área los ve en solo lectura.

## Mesa de entrada

Ahí están los comprobantes del período. Se puede filtrar por origen (subida, WhatsApp, correo), por estado y por texto. El período, el origen, la búsqueda y el estado quedan en la dirección: recargar la página los conserva. Si la dirección no trae un período, se usa el que tiene configurado el tenant.

Para cargar un archivo, se arrastra o se elige. Cargar no cambia la búsqueda, los filtros, el orden ni la página. Cada archivo avisa si se aceptó o por qué se rechazó (tipo, tamaño o archivo vacío). Los aceptados figuran en **Procesando** hasta que la lectura termina.

Estados:

| Estado | Qué significa |
|---|---|
| Procesando | Arconte está leyendo el archivo |
| Revisión | Hay algo para mirar antes de aprobar |
| Validado | La lectura cerró sin errores que bloqueen |
| Aprobado | Una persona lo aprobó |
| Exportado | Salió en un archivo de exportación |
| Error | La lectura no pudo terminar. El motivo está en el renglón. Se puede releer |
| Anulado | Estaba exportado y se anuló. Queda guardado, con quién, cuándo y por qué, y no suma en ningún total |

Si un documento sigue en **Procesando** más de lo que admite el servidor, dice **La lectura no terminó** y ofrece **Releer**, en la mesa y en la revisión.

**Con alertas** marca diferencias con el historial del proveedor (precio, monto, vencimiento). Una alerta no frena la aprobación.

Exportar baja un archivo con los comprobantes aprobados que se eligieron, o con todos los que están listos si no se eligió ninguno. Después quedan como exportados.

Ordenar por una columna va de menor a mayor, después al revés y después vuelve al orden de llegada. El total se ordena como número con el signo que se muestra, el estado según el recorrido del documento, el proveedor por orden alfabético en español y los vacíos quedan al final. La tecla «/» lleva al buscador.

El total de una nota de crédito se muestra en negativo y resta en todos los totales. El valor guardado y el archivo exportado no cambian. Un documento sin moneda no se toma como pesos: se muestra y se suma aparte, como **Sin moneda**.

## Revisión

Se abre desde la mesa. Muestra el archivo, lo leído y los controles. La cabecera trae el código, las acciones, cinco datos (Proveedor, Comprobante, Total, Emisión y Confianza promedio) y la ruta de estados; un documento anulado muestra un solo tramo rojo.

**Por resolver** separa errores, advertencias y controles que ya pasaron. Con un error no se puede aprobar. Una advertencia sí deja aprobar.

En las facturas, notas de crédito y notas de débito la moneda es obligatoria. Cuando todos los renglones traen alícuota e importe y suman el neto (con o sin el no gravado), también se controla el IVA: si el IVA leído no coincide con el de las alícuotas, es un error. No se controla si todas las alícuotas son 0 y se leyó IVA, ni en una factura B o C con IVA 0.

Se puede corregir un dato, guardar, releer o borrar. Releer solo está disponible en Revisión, Validado, Error o con una lectura que no terminó.

Un documento exportado no se elimina ni se relee: se anula con **Anular documento**, con un motivo de 1 a 500 caracteres. El anulado es definitivo: no se edita, relee, aprueba, exporta ni elimina, y no hace que otro quede como duplicado. En el sistema contable hay que anularlo aparte.

Guardar y aprobar se confirman cuando el servidor responde. Si el servidor rechaza el cambio, el mensaje queda en la pantalla y el comprobante no cambia de estado. Detalles y Renglones quedan en la dirección, así que recargar abre la misma pestaña.

## Estadísticas

**Actividad** muestra lo que llegó en el período: cantidad, estados, canales y proveedores. Si el período no tiene documentos, la pantalla lo dice. Si el pedido falla, ofrece reintentar. No completa los números con un ejemplo. El período, la vista y el rango de fechas de precios quedan en la dirección.

**Precios de compra** lista los renglones con precio de los comprobantes aprobados o exportados de ese período. Sin renglones, dice que todavía no hay precios.

## Configuración

| Página | Qué cambia |
|---|---|
| Canales de ingreso | Si entran archivos por WhatsApp y por correo. La subida manual queda siempre activa |
| Código fiscal | Si se cruza el QR de ARCA con lo leído |
| Lectura y aprobación | Umbral de confianza, tiempo de espera, relectura, aprobación automática y duplicados |
| Alertas | Porcentajes y plazos con los que se avisa, sin frenar el documento |
| Preguntas | Interruptor reservado. No hay un cuadro de preguntas en la pantalla |
| Pantallas y exportación | Período inicial de Estadísticas, formato de exportación y minutos de carga manual |

La lectura usa una configuración interna que no se muestra. No hace falta elegirla ni ver su nombre para operar.
