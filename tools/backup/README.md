# Database backups and restore plan

The production API runs on one cPanel host with a single MySQL/MariaDB database and
no replica or failover. **Backups are the recovery plan**: if the database is lost,
corrupted, or damaged by a bad migration or deploy, we restore the latest good dump.

| Target | Value |
|---|---|
| Recovery point (max data loss) | **24 hours** (nightly dump). Take a manual dump before every migration or deploy. |
| Recovery time (restore duration) | **< 1 hour** for the current database size, using `db_restore.sh`. |
| Retention on the server | 14 days (`VD_BACKUP_KEEP_DAYS`). |
| Off-server copy | At least weekly (see below). A backup that exists only on the same host does not survive the loss of that host. |

| File | Purpose |
|---|---|
| `db_backup.sh` | Consistent `mysqldump` (no table locks), gzip, integrity check, 14-day retention. Run by cron. |
| `db_restore.sh` | Verifies a backup, asks you to type the target DB name, then restores it. |

## One-time setup on cPanel

Do these in **cPanel → Terminal** (or SSH). Never commit real credentials.

1. Copy both scripts to `~/backup-scripts/` (outside `public_html`).
2. Create the credentials file. Use the same DB user the app uses, or a separate
   read-only user that has `SELECT, SHOW VIEW, TRIGGER, LOCK TABLES` (better):
   ```bash
   cat > ~/.vd_backup.cnf <<'EOF'
   [client]
   host=localhost
   user=YOUR_DB_USER
   password=YOUR_DB_PASSWORD
   EOF
   chmod 600 ~/.vd_backup.cnf
   ```
3. Test the connection, then take a first backup:
   ```bash
   VD_BACKUP_DB=YOUR_DB_NAME bash ~/backup-scripts/db_backup.sh --check-only
   VD_BACKUP_DB=YOUR_DB_NAME bash ~/backup-scripts/db_backup.sh
   ls -lh ~/db_backups
   ```
4. **cPanel → Cron Jobs**: set the cron email, then add a nightly job at a quiet hour
   (02:30 server time shown):
   ```
   30 2 * * * VD_BACKUP_DB=YOUR_DB_NAME /bin/bash $HOME/backup-scripts/db_backup.sh >> $HOME/db_backups/backup.log 2>&1 || echo "DB backup FAILED, see ~/db_backups/backup.log"
   ```
   Successful runs only write to the log. A failure prints the `echo` line, and
   cron emails it to you.

## Off-server copies

Pick at least one and do it **weekly**:
- Download the newest `~/db_backups/*.sql.gz` with cPanel File Manager and store it
  in the team's private cloud drive. These files contain all client, finance and
  user data (password hashes included), so keep them private.
- Or enable the hosting provider's own cPanel backups (JetBackup / Backup Wizard),
  and confirm that they include databases and are kept off-server.

## Before every migration or deploy

```bash
VD_BACKUP_DB=YOUR_DB_NAME bash ~/backup-scripts/db_backup.sh
```
Write down the file name so you know exactly what to roll back to.

## Restoring production (incident)

1. Stop writes: put the site in maintenance mode or stop the app in
   **cPanel → Setup Python App** so users don't write into a half-restored database.
2. Take a dump of the **current** (broken) state first. It may hold data newer
   than the backup that you can recover later:
   ```bash
   VD_BACKUP_DB=YOUR_DB_NAME bash ~/backup-scripts/db_backup.sh
   ```
3. Choose the newest good backup (`ls -lt ~/db_backups`) and restore it:
   ```bash
   bash ~/backup-scripts/db_restore.sh ~/db_backups/YOUR_DB_NAME_YYYYMMDD_HHMMSS.sql.gz YOUR_DB_NAME
   ```
4. Restart the app, then check: log in, open a project, the budget and the finance
   overview, and confirm the latest payments and entries you expect are there.
5. Tell users which window of data (between the backup time and the incident) may
   need to be re-entered.

## Restore drill (quarterly)

A backup has not been proven until it has been restored. Every quarter, restore the
latest backup into a **scratch** database and check it:

- **On cPanel**: create an empty database such as `YOUR_PREFIX_restore_test` in
  **MySQL Databases** and grant the backup user access, then:
  ```bash
  bash ~/backup-scripts/db_restore.sh ~/db_backups/<latest>.sql.gz YOUR_PREFIX_restore_test
  ```
- **Or locally** (Git Bash with the local MariaDB/MySQL client on PATH and a local
  `~/.vd_backup.cnf` that points to the local server):
  ```bash
  mysql --defaults-extra-file=~/.vd_backup.cnf -e "CREATE DATABASE vd_restore_test"
  bash tools/backup/db_restore.sh /path/to/<latest>.sql.gz vd_restore_test
  ```

Pass criteria: the restore completes without errors; the row counts for `users`,
`projects`, payments and finance ledger tables match production (roughly); and the
app starts against the restored DB with `DB_NAME=vd_restore_test` in `backend/.env`.
Record the date, the backup file and the time the restore took. Then drop the
scratch database.
