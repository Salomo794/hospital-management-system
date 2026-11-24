# Backup and recovery

See also `docs/deployment.md` for deployment context. This document covers backup creation, verification, encryption, and restoration.

## Backup creation

```sh
npm run db:backup
```

- Creates a consistent InnoDB snapshot (REPEATABLE READ) of the configured MySQL database.
- Writes an encrypted archive when `BACKUP_ENCRYPTION_KEY` is set (required in production); plaintext otherwise.
- Stores a JSON manifest alongside the archive with SHA-256, size, row counts, and encryption state.
- Retains the most recent 14 archives by default (`--keep <n>`).
- Options: `--dir`, `--label`, `--require` (fail if no tables), `--list`, `--verify <file>`, `--decrypt <file> --output <path>`.

## Verification

```sh
npm run db:backup -- --verify /path/to/archive.sql.enc
```

Checks manifest/file name match, encryption state, size, SHA-256, and SQL dump integrity (header + completeness). For encrypted archives, `BACKUP_ENCRYPTION_KEY` must be configured.

## Decryption (for restore)

```sh
npm run db:backup -- --decrypt archive.sql.enc --output restored.sql
```

Writes a mode-0600 plaintext SQL file. Protect or delete it immediately after restore.

## Restore procedure

1. Take a fresh pre-restore backup of the target database (`npm run db:backup -- --require`).
2. Decrypt the chosen archive (see above).
3. Load into the **intended** database only, using the MySQL client:
   ```sh
   mysql -u <user> -p <database> < restored.sql
   ```
4. Verify row counts and application health (`/api/health`).
5. Delete the plaintext `restored.sql`.

**Never** restore into a database without a pre-restore backup. **Never** restore production data into a non-production database.

## Encryption key management

- `BACKUP_ENCRYPTION_KEY` is required in production (≥ 16 chars, non-placeholder).
- Store the key in a separate secret manager from the backups themselves.
- Loss of the key makes all encrypted backups unrecoverable — document key recovery in your runbook.
- Rotate by re-encrypting: create a new backup with the new key; old archives remain readable only with the old key until retired.

## Drill requirement

A backup/restore drill must be executed against a separate test database using synthetic data before go-live, and repeated periodically. The local drill performed during audit produced an encrypted archive, verified it, decrypted it, and restored it with matching row counts (7 users, 10 patients).