# Backups

A hospital database is only as safe as its newest backup that has been **proven to restore**. This guide covers the scheduled backup service, how long backups are kept, how restores are tested, and what only you can do.

## What runs

`server/config/backupScheduler.js` (npm: `db:backup:schedule`) is a small long-running process. Every day at `BACKUP_SCHEDULE_UTC` (default 02:30 UTC) it:

1. takes a consistent, **encrypted** logical backup and verifies it (checksum, size, decryption, manifest);
2. removes old backups according to the retention policy below;
3. on Sundays (or daily, or never: your choice) **restores the new backup into a scratch database** and compares every table and row count with the manifest, then drops the scratch database;
4. writes `scheduler-status.json` next to the backups (last backup, last restore test, and the error if one failed);
5. on any failure, logs a line starting `[backup-scheduler] ALERT:` and emails `BACKUP_ALERT_EMAIL`.

If the server was off at the scheduled time, the scheduler takes a backup as soon as it starts when the newest one is more than 26 hours old, so a restart never silently skips a day. In production it refuses to run without a real `BACKUP_ENCRYPTION_KEY`.

## Retention

By default the scheduler keeps **14 daily + 8 weekly** restore points:

- the newest backup of each of the last 14 days that have one, and
- the newest backup of each of the last 8 weeks (weeks start on Monday, UTC).

That is two weeks of day-by-day recovery and about two months of weekly recovery. When several backups exist for one day (a manual backup, say), only the newest of that day is kept. A file whose name carries no timestamp is never deleted, and the backup that was just written is never deleted.

Change it with `BACKUP_KEEP_DAILY` and `BACKUP_KEEP_WEEKLY`. `npm run db:backup` uses the same two variables when they are set, so manual and scheduled backups in one folder follow one policy. Without them, `npm run db:backup` keeps its original behaviour: the newest `--keep` backups (default 14).

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `BACKUP_ENCRYPTION_KEY` | none | Required in production. Losing it makes every backup unreadable. |
| `BACKUP_SCHEDULE_UTC` | `02:30` | Time of day to run, 24-hour UTC. |
| `BACKUP_KEEP_DAILY` | `14` | Days of one-per-day restore points (at least 1). |
| `BACKUP_KEEP_WEEKLY` | `8` | Weeks of one-per-week restore points (0 to turn off). |
| `BACKUP_RESTORE_TEST` | `weekly` | `daily`, `weekly` (Sundays, UTC) or `off`. |
| `BACKUP_ALERT_EMAIL` | none | Comma-separated addresses to email on failure. Uses your `SMTP_*` settings. |
| `BACKUP_DIR` | `server/backups/mysql` | Where backups live. |

## Setup

### Docker (the supported deployment)

`docker-compose.yml` already contains a `backup` service that shares the `hms_backups` volume with the app:

```bash
# in deploy/docker.env set BACKUP_ENCRYPTION_KEY and BACKUP_ALERT_EMAIL
docker compose up -d --build
docker compose logs backup          # "Started. Daily at 02:30 UTC, keeping 14 daily + 8 weekly ..."
docker compose exec backup cat server/backups/mysql/scheduler-status.json
```

### A plain server

Run the scheduler under your process manager (systemd, pm2), or call it from cron, which runs one cycle and exits non-zero on failure:

```cron
30 2 * * * cd /srv/hms && node server/config/backupScheduler.js --once
```

A minimal systemd unit:

```ini
[Service]
WorkingDirectory=/srv/hms
EnvironmentFile=/srv/hms/server/.env
ExecStart=/usr/bin/node server/config/backupScheduler.js
Restart=on-failure
```

### Windows

`start-hms.cmd` already takes a backup before applying migrations. For a nightly one, run the scheduler as a service, or keep the `schtasks` task from the README and add `BACKUP_KEEP_DAILY=14` and `BACKUP_KEEP_WEEKLY=8` to `server/.env` so it follows the same policy.

Run **one** scheduler per backup folder.

## Allowing the restore test

The restore test creates and drops a database named `hms_restore_test_<random>` on the same MySQL server. The application's MySQL user normally cannot do that, so grant it for those names only (note the escaped underscores; they are part of MySQL's pattern syntax):

```sql
GRANT ALL PRIVILEGES ON `hms\_restore\_test\_%`.* TO 'hms_user'@'%';
```

It never writes to your live database. If your MySQL provider does not allow this grant, set `BACKUP_RESTORE_TEST=off` and run the test somewhere you can: `npm run db:restore-test -- --file <backup>` against a throwaway MySQL 8 server. Do not skip restore testing altogether.

A restore test costs as much temporary disk space and time as the database itself. Schedule it for a quiet hour.

## Running it by hand

```bash
npm run db:backup:schedule -- --once      # one full cycle: backup, retention, restore test if due
npm run db:backup -- --label before-upgrade --require
npm run db:backup -- --list
npm run db:backup -- --verify <file>      # checksum and decryption only
npm run db:restore-test                   # restore the newest backup into a scratch database
npm run db:restore-test -- --file <file>
```

## Restoring for real

1. Stop the application so nothing writes during the restore.
2. Decrypt: `node server/config/mysqlBackup.js --decrypt <file>.sql.enc --output restore.sql`
3. Load into an empty database: `mysql -h <host> -u <user> -p <database> < restore.sql`
4. Delete `restore.sql` (it is plaintext patient data) and start the application.

Practise this on a scratch server before you need it.

## Copy backups off the machine

A backup on the same disk as the database does not survive that disk. The backups are encrypted, so a copy is safe to move to another machine or an object store. Copy the contents of the `hms_backups` volume (or `BACKUP_DIR`) regularly, for example with `rsync` or `rclone`, and check from the other side that the newest file arrived. Store `BACKUP_ENCRYPTION_KEY` somewhere other than the backup location.

## What this does not do

- **It cannot make the live database encrypted at rest.** Backups are encrypted by the application; the database server's disk must be encrypted by your host.
- **It does not copy backups off the machine** or monitor that the copy arrived.
- **Alerts need working email.** If SMTP is wrong, the failure is still logged (`Could not email the failure alert`) but nobody is emailed. Confirm your SMTP settings work by requesting a real password-reset email, and check the startup log for the `BACKUP_ALERT_EMAIL is not set` warning.
- **A failure of the scheduler process itself** (the container stopped, the server is off) cannot send an alert. Check `scheduler-status.json` or the newest file in the backup folder from time to time, or watch it from your monitoring.
- **The restore test compares tables and row counts**, not every value. It proves the dump is complete and loadable, which is the failure that matters.
