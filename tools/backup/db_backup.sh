#!/usr/bin/env bash
# Nightly MySQL/MariaDB backup for the Vision Division database (cPanel cron).
#
# Usage:  bash db_backup.sh [--check-only]
#
# Credentials are read from an option file (default ~/.vd_backup.cnf, chmod 600)
# so the password never appears on the command line or in `ps` output:
#
#   [client]
#   host=localhost
#   user=DB_USER
#   password=DB_PASSWORD
#
# Environment overrides:
#   VD_BACKUP_DB          database name (required)
#   VD_BACKUP_CNF         option file path          (default ~/.vd_backup.cnf)
#   VD_BACKUP_DIR         output directory          (default ~/db_backups; keep it outside public_html)
#   VD_BACKUP_KEEP_DAYS   delete backups older than (default 14)
#
# Exit code is non-zero on any failure so cron's MAILTO reports it.

set -euo pipefail
umask 077

DB="${VD_BACKUP_DB:-}"
CNF="${VD_BACKUP_CNF:-$HOME/.vd_backup.cnf}"
DIR="${VD_BACKUP_DIR:-$HOME/db_backups}"
KEEP_DAYS="${VD_BACKUP_KEEP_DAYS:-14}"

log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
die() { log "ERROR: $*" >&2; exit 1; }

[ -n "$DB" ] || die "VD_BACKUP_DB is not set."
[[ "$DB" =~ ^[A-Za-z0-9_]+$ ]] || die "Invalid database name: $DB"
[[ "$KEEP_DAYS" =~ ^[0-9]+$ ]] || die "VD_BACKUP_KEEP_DAYS must be a number."
[ -f "$CNF" ] || die "Option file not found: $CNF"
if [ -n "$(find "$CNF" -perm /077 2>/dev/null)" ]; then
  die "$CNF is readable by other users; run: chmod 600 $CNF"
fi
command -v mysqldump >/dev/null || die "mysqldump not found in PATH."

if [ "${1:-}" = "--check-only" ]; then
  mysql --defaults-extra-file="$CNF" -N -e "SELECT 1" "$DB" >/dev/null || die "Cannot access database $DB."
  n=$(mysql --defaults-extra-file="$CNF" -N -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$DB';" | tr -d '\r')
  log "Connection OK: $DB has $n tables."
  exit 0
fi

mkdir -p "$DIR"
chmod 700 "$DIR"

STAMP="$(date '+%Y%m%d_%H%M%S')"
OUT="$DIR/${DB}_${STAMP}.sql.gz"
TMP="$OUT.partial"
trap 'rm -f "$TMP"' EXIT

log "Backing up $DB -> $OUT"
# --single-transaction: consistent InnoDB snapshot without locking the live app.
# --no-tablespaces: avoids needing the PROCESS privilege on shared hosting.
mysqldump --defaults-extra-file="$CNF" \
  --single-transaction --quick --routines --triggers --no-tablespaces \
  --hex-blob --default-character-set=utf8mb4 \
  "$DB" | gzip -6 > "$TMP"

# Verify: archive is intact and the dump finished (mysqldump writes this footer last).
gzip -t "$TMP" || die "gzip integrity check failed."
zcat "$TMP" | tail -n 1 | grep -q '^-- Dump completed' || die "Dump is incomplete (no completion footer)."

mv "$TMP" "$OUT"
trap - EXIT
log "OK: $(du -h "$OUT" | cut -f1) written."

# Retention: only touch files this script created.
find "$DIR" -maxdepth 1 -type f -name "${DB}_*.sql.gz" -mtime "+$KEEP_DAYS" -print -delete \
  | sed 's/^/Removed old backup: /'

log "Backups kept: $(find "$DIR" -maxdepth 1 -type f -name "${DB}_*.sql.gz" | wc -l)"
