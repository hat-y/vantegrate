# Cómo revisar un PR en Vantegrate

CI ya corre formato, lint, tipos, tests unitarios, tests web y los contratos contra Postgres (`check` y `backend`). No los repitas en la revisión: si están en verde, eso ya está probado.

## Qué cuenta como falla

Bloquea el merge, con archivo y línea como evidencia:

1. **Fuga entre clientes.** Una consulta sin `TenantContext`, una tabla sin RLS forzado, una función `SECURITY DEFINER` sin `search_path` fijo, o un cliente que se deduce de un dato que el atacante controla (Host, remitente, cuerpo).
2. **Permiso salteado.** Una capacidad nueva sin su grant `tool.<clave>:execute`, una ruta que no lo exige, o una lista de habilitación paralela a Conjuntos de permisos.
3. **Secreto expuesto.** Una credencial en texto plano en código, logs, errores, respuestas o prompts de LLM, o fuera de Credenciales externas.
4. **Algo que no se deshace.** Una migración que reescribe o borra datos sin respaldo, una migración ya aplicada que se renumera o edita, o un cambio que despliega o escribe en producción sin aprobación.
5. **Contrato roto.** Un DTO escrito a mano en el frontend, un cambio incompatible en la API `/api/v1/` o en el formato de errores RFC 9457, o un cambio en código compartido que altera comportamiento que nadie pidió.
6. **Test debilitado.** Una aserción borrada, relajada o salteada para que el check pase, o un test que solo prueba un mock.

Si no estás seguro de si algo es una falla, decilo como pregunta con su archivo y línea; no lo presentes como bloqueo.

## Cómo escribir cada hallazgo

- `ruta/al/archivo.rs:123`: qué pasa, en qué caso, y qué esperabas.
- Sin evidencia de archivo y línea, no es un hallazgo.
- Lo que ya estaba mal antes del PR va aparte, como seguimiento, no como bloqueo.

## Detalles menores

Como máximo cinco, marcados como «menor», y nunca bloquean.
