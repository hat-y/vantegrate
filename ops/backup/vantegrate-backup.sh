#!/usr/bin/env bash
# Daily copy of the production database: one file per run on this host (14 days) and one per day of
# the month in the S3 bucket (31 copies, each overwritten a month later, so nothing is deleted there).
# Any failure exits non-zero and mails BACKUP_ALERT_TO, or the SMTP account itself without it. Restoring: docs/runbooks/backups.md.
set -euo pipefail
umask 077

VARS="${BACKUP_VARS:-/opt/vantegrate-core/vars.env}"
DIR="${BACKUP_DIR:-/var/backups/vantegrate}"
CONTAINER="${BACKUP_CONTAINER:-vantegrate-core-postgres-1}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"

# Read as data: the file is never executed. Docker Compose drops the quotes around a value, so this does too.
var() { sed -n "s/^$1=//p" "$VARS" | tail -n 1 | sed -E "s/^'(.*)'\$/\1/; s/^\"(.*)\"\$/\1/"; }
# A value inside a quoted string of a curl config, so no secret is ever an argument (visible in `ps`).
quoted() { printf '%s' "$1" | sed 's/[\\"]/\\&/g'; }

finish() {
  local status=$? user from to
  [[ $status -ne 0 ]] || return 0
  set +e
  rm -f "${file:-}.part"
  echo "backup FAILED (exit $status)" >&2
  user="$(var SMTP_USERNAME)"
  if [[ -n "$user" ]]; then
    to="${BACKUP_ALERT_TO:-$user}"
    from="$(var SMTP_FROM | sed 's/.*<\(.*\)>.*/\1/')"
    printf 'From: %s\nTo: %s\nSubject: Falló la copia de la base de Vantegrate\nContent-Type: text/plain; charset=utf-8\n\nLa copia diaria falló en %s. Ver: journalctl -u vantegrate-backup\n' \
      "${from:-$user}" "$to" "$(hostname)" |
      curl -sS --max-time 30 --ssl-reqd --url "smtp://$(host="$(var SMTP_HOST)"; echo "${host:-smtp.gmail.com}"):587" \
        --mail-from "${from:-$user}" --mail-rcpt "$to" --upload-file - \
        --config <(printf 'user = "%s:%s"\n' "$(quoted "$user")" "$(quoted "$(var SMTP_PASSWORD)")") ||
      echo "the failure mail could not be sent either" >&2
  fi
  exit "$status"
}
trap finish EXIT

db="$(var POSTGRES_DB)"
install -d -m 0700 "$DIR"
file="$DIR/vantegrate-$(date -u +%Y%m%dT%H%M%SZ).dump"
docker exec "$CONTAINER" pg_dump -U postgres -d "${db:-vantegrate}" -Fc > "$file.part"
# A cut dump has no readable table of contents.
docker exec -i "$CONTAINER" pg_restore --list < "$file.part" | grep 'TABLE DATA public tenants' > /dev/null
mv "$file.part" "$file"
size="$(wc -c < "$file" | tr -d ' ')"
echo "copy: $file ($size bytes)"

url="$(var STORAGE_S3_ENDPOINT)/$(var STORAGE_S3_BUCKET)/backups/db/day-$(date -u +%d).dump"
s3() {
  curl -sS --fail --max-time 600 --aws-sigv4 "aws:amz:$(var STORAGE_S3_REGION):s3" \
    --config <(printf 'user = "%s:%s"\n' "$(quoted "$(var STORAGE_S3_ACCESS_KEY_ID)")" \
      "$(quoted "$(var STORAGE_S3_SECRET_ACCESS_KEY)")") "$@"
}
s3 -H "x-amz-content-sha256: $(sha256sum "$file" | cut -d' ' -f1)" --upload-file "$file" "$url"
stored="$(s3 --head "$url" | tr -d '\r' | awk 'tolower($1) == "content-length:" { print $2 }')"
[[ "$stored" == "$size" ]]
echo "copy in the bucket: day-$(date -u +%d).dump ($stored bytes)"

# Only after today's copy is safe in both places.
find "$DIR" -maxdepth 1 -name 'vantegrate-*.dump' -mtime "+$KEEP_DAYS" -print -delete
