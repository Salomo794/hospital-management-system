# Incident response

## Severity and roles

- **SEV1**: Patient data exposure, authentication bypass, or service down. Page on-call + security.
- **SEV2**: Degraded workflows (billing, pharmacy, lab) affecting care. On-call within 1 hour.
- **SEV3**: Non-critical defects. Next business day.

## Immediate actions (any SEV)

1. Do not destroy evidence. Preserve logs and the current database state.
2. Isolate: revoke compromised credentials, disable affected accounts, block offending IPs at the proxy.
3. Take a fresh encrypted backup before any mutation (`npm run db:backup -- --require --label "incident-<id>"`).
4. Notify the data protection officer / privacy officer if patient data may be involved.

## Secret compromise

- Rotate `JWT_SECRET` immediately — this invalidates all sessions (every token carries the `pwd` stamp; old tokens fail `authenticate`).
- Rotate `BACKUP_ENCRYPTION_KEY` and re-encrypt future backups; old archives remain readable only with the old key.
- Rotate database credentials and update `DATABASE_URL`.
- Audit `audit_log` for suspicious `auth.login.*`, `auth.password_reset.*`, `user.registered` events.

## Database recovery

- Follow `docs/backup-recovery.md`: pre-restore backup, decrypt, restore into the intended database only, verify `/api/health` and row counts, delete plaintext.
- If a migration failed, restore the pre-migration backup rather than hand-editing schema.

## Application recovery

- Restart the service; production fail-closed startup will refuse to boot if configuration is incomplete (do not bypass).
- If the drug-interaction dataset is missing/unapproved, the server refuses to start — load a licensed dataset (`npm run db:interactions`) and set `CLINICAL_INTERACTIONS_APPROVED=true`.
- Check structured JSON logs (stdout) for `request_id`-correlated errors.

## Post-incident

- Record root cause, timeline, and remediation in the audit log / incident record.
- Update runbooks and re-run the backup/restore drill if data was touched.
- Review rate-limit and MFA settings; do not weaken authentication to "fix" an incident.