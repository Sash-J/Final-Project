#!/usr/bin/env bash
# Restore a backup made by db_backup.sh into a target database.
#
# Usage:  bash db_restore.sh <backup.sql.gz> <target_database>
#
# Uses the same option file as db_backup.sh (VD_BACKUP_CNF, default ~/.vd_backup.cnf).
# The dump contains DROP TABLE IF EXISTS statements, so every table in the
# target database that also exists in the backup is REPLACED. You must type the
# target database name to confirm. Restore into a scratch database first
# (see README.md, "Restore drill") whenever possible.

set -euo pipefail

FILE="${1:-}"
TARGET="${2:-}"
CNF="${VD_BACKUP_CNF:-$HOME/.vd_backup.cnf}"

die() { echo "ERROR: $*" >&2; exit 1; }

[ -n "$FILE" ] && [ -n "$TARGET" ] || die "Usage: bash db_restore.sh <backup.sql.gz> <target_database>"
[ -f "$FILE" ] || die "Backup file not found: $FILE"
[[ "$TARGET" =~ ^[A-Za-z0-9_]+$ ]] || die "Invalid database name: $TARGET"
[ -f "$CNF" ] || die "Option file not found: $CNF"
command -v mysql >/dev/null || die "mysql client not found in PATH."

echo "Checking backup integrity..."
gzip -t "$FILE" || die "Backup archive is corrupt."
zcat "$FILE" | tail -n 1 | grep -q '^-- Dump completed' || die "Backup is incomplete (no completion footer)."

# Connecting with the database selected fails if it is missing or not granted
# (information_schema alone would silently report 0 tables).
mysql --defaults-extra-file="$CNF" -N -e "SELECT 1" "$TARGET" >/dev/null \
  || die "Cannot connect, or no access to database $TARGET. Create it and grant the backup user access first."
TABLES=$(mysql --defaults-extra-file="$CNF" -N -e \
  "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$TARGET';" | tr -d '\r')

echo
echo "  Backup:  $FILE"
echo "  Target:  $TARGET (currently $TABLES tables)"
echo "  Tables in the backup will be DROPPED and RECREATED in $TARGET."
echo
read -r -p "Type the target database name to continue: " CONFIRM
[ "$CONFIRM" = "$TARGET" ] || die "Confirmation did not match. Nothing was changed."

echo "Restoring..."
zcat "$FILE" | mysql --defaults-extra-file="$CNF" --default-character-set=utf8mb4 "$TARGET"

echo "Restore finished. Row counts:"
mysql --defaults-extra-file="$CNF" -e \
  "SELECT table_name, table_rows FROM information_schema.tables WHERE table_schema='$TARGET' ORDER BY table_name;"
echo "(table_rows is an estimate for InnoDB; use SELECT COUNT(*) on key tables to verify.)"
