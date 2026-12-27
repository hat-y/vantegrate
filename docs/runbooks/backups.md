# Copias de la base de producción

Una copia por día, a las 03:30 de Buenos Aires, con `ops/backup/vantegrate-backup.sh`:

| Dónde | Cuántas | Nombre |
| --- | --- | --- |
| Servidor, `/var/backups/vantegrate` (solo root) | 14 días | `vantegrate-<fecha UTC>.dump` |
| Bucket de S3, `backups/db/` | Una por día del mes, se pisa al mes siguiente | `day-<día UTC>.dump` |

Si algo falla, no borra ninguna copia vieja y manda un correo a `BACKUP_ALERT_TO`, o a la propia cuenta de `SMTP_USERNAME` si no está. Si el servidor entero está caído, no hay aviso.

**La copia no incluye** los archivos subidos (ya viven en el bucket) ni las claves de `vars.env`. Sin `CHANNEL_SECRETS_KEY`, las credenciales guardadas en la base no se pueden descifrar: `vars.env` se guarda aparte, en el gestor de claves.

**Límite conocido:** la copia del bucket usa las mismas credenciales que la app. Protege de perder el servidor, no de que alguien robe esas credenciales.

## Instalar o actualizar

Con los tres archivos de `ops/backup/` en el servidor:

```sh
sudo install -D -m 0755 -o root -g root vantegrate-backup.sh /opt/vantegrate-core/backup/vantegrate-backup.sh
sudo install -m 0644 -o root -g root vantegrate-backup.service vantegrate-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start vantegrate-backup.service     # una corrida de prueba
sudo journalctl -u vantegrate-backup -n 20 --no-pager
sudo systemctl enable --now vantegrate-backup.timer
systemctl list-timers vantegrate-backup.timer
```

Para elegir a quién le avisa (vale desde la próxima corrida, sin reiniciar nada):

```sh
echo 'BACKUP_ALERT_TO=persona@empresa.com' | sudo tee /etc/default/vantegrate-backup
```

Para apagarla: `sudo systemctl disable --now vantegrate-backup.timer`.

## Probar que una copia sirve

En un contenedor sin red que se borra al terminar. No toca producción.

```sh
sudo -i
F=$(ls -t /var/backups/vantegrate/vantegrate-*.dump | head -1)
docker run -d --name restore-test --network none -e POSTGRES_HOST_AUTH_METHOD=trust pgvector/pgvector:pg17
sleep 10
docker exec restore-test psql -U postgres -c 'CREATE ROLE vantegrate_migrator' -c 'CREATE ROLE vantegrate_app'
docker exec restore-test createdb -U postgres vantegrate
docker exec -i restore-test pg_restore -U postgres -d vantegrate --exit-on-error < "$F"
docker exec restore-test psql -U postgres -d vantegrate -c 'SELECT slug FROM tenants'
docker rm -f restore-test
```

## Restaurar en producción

Se pierde todo lo cargado después de la copia. Antes, sacar una copia del estado actual.

```sh
sudo -i
cd /opt/vantegrate-core
C="docker compose --env-file vars.env -f docker-compose.prod.yml"
$C stop core-api web
$C exec -T postgres psql -U postgres -c 'ALTER DATABASE vantegrate RENAME TO vantegrate_antes'
$C exec -T postgres psql -U postgres -c 'CREATE DATABASE vantegrate OWNER vantegrate_migrator'
$C exec -T postgres pg_restore -U postgres -d vantegrate --exit-on-error < /var/backups/vantegrate/<copia>.dump
$C exec -T postgres psql -U postgres -d vantegrate -f - < db/harden_database.sql
$C up -d core-api web
```

La base anterior queda como `vantegrate_antes`: se borra a mano cuando la restaurada esté confirmada. Si la copia es de una versión anterior, correr `$C --profile tools run --rm migrate` antes de levantar `core-api`.
