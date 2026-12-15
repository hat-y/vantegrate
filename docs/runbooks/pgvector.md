# pgvector (imagen de Postgres y extensión `vector`)

La búsqueda de conocimiento de VantiOS (`kb.search`, migración `0063`) usa la extensión `vector` de
Postgres. La imagen pasa de `postgres:17` a `pgvector/pgvector:pg17` en desarrollo
(`docker-compose.yml`), CI (`.github/workflows/backend.yml`) y producción
(`ops/compose/docker-compose.prod.yml`, `POSTGRES_IMAGE`).

## Qué cambia y qué no

- Es `postgres:17` más los archivos de la extensión: **mismo mayor (17), mismo `PGDATA`**
  (`/var/lib/postgresql/data`). Cambiar la imagen es **un reinicio**: el volumen existente arranca tal
  cual, sin `pg_upgrade`, `pg_dump` ni reinicializar. Los datos y los roles quedan.
- La extensión **no es de confianza**: el rol `vantegrate_migrator` (sin superusuario) no puede crearla.
  La crea un superusuario con `backend/db/harden_database.sql` (`CREATE EXTENSION IF NOT EXISTS vector
  WITH SCHEMA public`, idempotente; `bootstrap.sql` lo incluye). La migración `0063` solo la verifica y,
  si falta, falla con el motivo («pgvector is not installed…» o «the extension "vector" is not created…»).
- Una base nueva (volumen vacío) ya trae la extensión: el initdb corre `bootstrap.sql`.
- Sin `CHAT_OPENROUTER_KEY` (o con OpenRouter caído) nada se rompe: los fragmentos quedan sin vector, se
  buscan por texto y `migrate` termina bien con un aviso.

## Desarrollo

```sh
export PATH="$HOME/.orbstack/bin:$PATH"
docker compose up -d --wait postgres     # recrea el contenedor si todavía corre postgres:17; el volumen queda
```

`scripts/contracts/run-rust.sh` lo hace solo si el Postgres de compose no tiene la extensión. Las bases
descartables de los runners la crean con `harden_database.sql`. Una base de desarrollo vieja (por ejemplo
`vantegrate`) la recibe corriendo, como superusuario:
`psql -d vantegrate -f backend/db/harden_database.sql`.

## Producción (VM, `/opt/vantegrate-core`)

`vars.env` de un host existente fija `POSTGRES_IMAGE=postgres:17`, así que **cambiar el valor por defecto del
compose no alcanza**. En orden, antes de mergear el PR (el CD corre `migrate` antes de cambiar `core-api` y
`migrate` fallaría sin la extensión):

```sh
cd /opt/vantegrate-core
C="sudo docker compose --env-file /opt/vantegrate-core/vars.env -f /opt/vantegrate-core/docker-compose.prod.yml"
# 1. Copia de seguridad lógica (por las dudas; el cambio de imagen no toca los datos).
$C exec -T postgres pg_dump -U postgres -d vantegrate -Fc > ~/vantegrate-pre-pgvector.dump
# 2. Imagen nueva en vars.env.
sudo sed -i 's|^POSTGRES_IMAGE=.*|POSTGRES_IMAGE=pgvector/pgvector:pg17|' vars.env
# 3. Recrear solo postgres (reinicio de unos segundos: la API puede devolver errores en ese lapso).
$C pull postgres
$C up -d postgres
$C ps postgres                       # healthy
# 4. Crear la extensión como superusuario (la migración no puede).
$C exec -T postgres psql -U postgres -d vantegrate -v ON_ERROR_STOP=1 -c 'CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public'
```

**Verificación:**

```sh
$C exec -T postgres psql -U postgres -d vantegrate -Atc "select extname, extversion from pg_extension where extname = 'vector'"
$C exec -T postgres psql -U postgres -d vantegrate -Atc "select version()"      # PostgreSQL 17.x
```

Después mergear: el CD corre `migrate` (aplica `0063`, sincroniza el conocimiento y embebe los fragmentos
globales si hay `CHAT_OPENROUTER_KEY`, `VANTIOS_EMBEDDING_MODEL` opcional) y cambia `core-api`. Comprobar en
la salida de `migrate`: `knowledge embeddings (N embedded, model …)` y, en una segunda corrida
(`$C --profile tools run --rm migrate`), `(0 embedded`. Si dice `warning: knowledge embeddings …` la búsqueda
sigue funcionando por texto; arreglar la clave o la red y repetir `migrate`.

## Vuelta atrás

- **Solo volver a la imagen vieja no alcanza** una vez aplicada `0063`: `postgres:17` arranca el mismo
  volumen, pero la base contiene objetos de la extensión (el tipo `vector`, la columna `embedding`, el índice
  HNSW). El servidor sin `vector.so` no puede leer esos objetos (consultas a la tabla, `pg_dump` y restauraciones
  fallan). Para volver a `postgres:17` hay que **quitar antes los objetos de la extensión**, con la imagen
  pgvector todavía en marcha:

  ```sql
  DROP INDEX IF EXISTS vantios_knowledge_embedding_idx;
  ALTER TABLE vantios_knowledge_chunks
      DROP CONSTRAINT IF EXISTS vantios_knowledge_embedding_pair,
      DROP COLUMN IF EXISTS embedding, DROP COLUMN IF EXISTS embedding_model;
  DROP EXTENSION IF EXISTS vector;
  ```

  y recién entonces cambiar `POSTGRES_IMAGE=postgres:17` en `vars.env` y `up -d postgres`.
- Las migraciones son hacia adelante: la fila `0063` queda en `_sqlx_migrations`. Una imagen de `core-api`
  anterior a `0063` **sí sirve** (`serve` no corre migraciones y el código viejo ignora las columnas
  nuevas), pero su comando `migrate` se negaría («migration 60 was previously applied but is missing»).
  Volver el código del backend no obliga a volver Postgres; volver Postgres sí obliga al `DROP` de arriba.
- Los embeddings guardados se pierden con `DROP COLUMN`; se regeneran con `migrate` al volver a subir.
