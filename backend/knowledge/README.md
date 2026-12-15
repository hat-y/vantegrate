# Base de conocimiento de VantiOS

`vantegrate/*.md` es el conocimiento GLOBAL de Vantegrate (igual para todos los clientes). Se
embebe en el binario con `include_str!` desde la lista `DOCUMENTS` de
`backend/crates/vantegrate-core-api/src/vantios/knowledge.rs` y el comando `migrate` lo sincroniza
a la tabla `vantios_knowledge_chunks` con la conexión del dueño (`MIGRATION_DATABASE_URL`).

Para agregar un documento: crear el `.md` acá y sumarlo a `DOCUMENTS`. Para cambiarlo, editar el
archivo; el próximo `migrate` actualiza las filas y borra las que ya no están.

## Formato de cada archivo

```
# Título del documento
Fuente: https://vantegrate.com/...

Texto de introducción (opcional).

## Sección
Texto de la sección.
```

- La primera línea no vacía es `# Título`; después va una línea `Fuente: <URL o nombre de página>`
  (se muestra como cita). Ambas son obligatorias. Para un documento que no sale de una página web,
  la fuente es el nombre de la página o del sistema (por ejemplo `Fuente: VantegrateOS`).
- Cada `## Sección` es un chunk (con el título del documento y el nombre de la sección). Una
  sección larga se parte por párrafos en chunks de hasta 1500 caracteres. El texto antes de la
  primera sección es un chunk sin sección.
- Una sola idea por sección y con las palabras que usaría el cliente al preguntar: la búsqueda es
  de texto completo en español.
