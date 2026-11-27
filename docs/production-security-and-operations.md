# Production Security and Operations

This document covers the remaining production-readiness requirements for HMS. Items marked **External dependency** require action by the deployment/clinical/compliance owner and cannot be completed by code changes alone.

## 1. MySQL production security

### Required managed MySQL configuration
- **Engine:** MySQL 8.x (managed service or operator-managed MySQL 8). 
- **TLS in transit:** Required. Set `DATABASE_SSL=true` in production; the app refuses to start without it (`server/config/database.js`).
- **Certificate validation:** The app sets `ssl.rejectUnauthorized=true`. If the DB certificate is not signed by a public CA, provide `DATABASE_SSL_CA=/path/to/ca.pem`.
- **Encryption at rest:** **External dependency.** Enable storage/disk encryption at the MySQL host/provider (managed service encryption or encrypted volume/InnoDB tablespace encryption for self-hosted). Verify with the provider and document evidence.
- **Backups:** Encrypted by the app when `BACKUP_ENCRYPTION_KEY` is set (AES-256-GCM). Offsite copies must be stored in access-controlled storage.

### Least-privilege database permissions
Create a dedicated MySQL user for the application (not `root`). Minimum privileges for normal operation:
- `SELECT, INSERT, UPDATE, DELETE` on the HMS database.
- `CREATE, ALTER, INDEX, REFERENCES` on the HMS database for schema setup/migrations (`npm run db:setup`).
- `CREATE TEMPORARY TABLES` if needed by migration/reporting workflows.
- Avoid `DROP DATABASE`, `GRANT`, `SUPER`, `FILE`, `PROCESS`, `SHUTDOWN`, and global admin privileges.

For backup operations, use a separate backup credential where possible with read/lock privileges required by the backup method. Do not reuse the app credential for administrative tasks.

### Secure credential management
- Store `DATABASE_URL`, `JWT_SECRET`, `BACKUP_ENCRYPTION_KEY`, SMTP credentials, and API keys in a secret manager or host secret store.
- Do not commit secrets to Git. `.env`, `deploy/docker.env`, and `deploy/caddy.env` are gitignored.
- Rotate credentials on compromise or staff change. Rotating `JWT_SECRET` invalidates all active sessions.
- **BACKUP_ENCRYPTION_KEY loss makes backups unreadable.** Store it in a password manager/secret vault separate from backups.

### Production connection settings
- `DATABASE_URL=mysql://user:password@host:3306/database` (URL-encode special password chars).
- `DATABASE_SSL=true` required in production.
- Pool settings are defined in `server/config/database.js` (`connectionLimit:10`, `connectTimeout:10000`, `enableKeepAlive:true`, UTC timezone). Tune `connectionLimit` based on managed MySQL limits and expected concurrency.
- Verify connectivity before go-live: `GET /api/health` should return 200 with `{"status":"OK"...}`.

## 2. HTTPS and deployment security

### TLS termination
- **External dependency.** Terminate TLS at a reverse proxy (Caddy recommended; `docker-compose.yml` + `deploy/Caddyfile` provided) or managed load balancer.
- The Node app serves HTTP on port 5000 behind the proxy. Do not expose port 5000 publicly.

### HTTPS redirects and HSTS
- Caddy config redirects HTTP to HTTPS and sets `Strict-Transport-Security`.
- Root `Caddyfile` includes `max-age=31536000; includeSubDomains; preload`; deploy Caddyfile includes HSTS. Confirm the deployed Caddyfile matches the intended policy before enabling preload.
- Verify after deployment: `curl -I https://<domain>` includes `Strict-Transport-Security`.

### CORS allowed origins
- Set `CORS_ORIGINS` to exact HTTPS origins (comma-separated), no trailing slash. Production readiness rejects invalid/non-HTTPS entries.
- For single-origin deployment, set `CORS_ORIGINS` to the same value as `PUBLIC_URL`.

### Trusted proxy
- Set `TRUST_PROXY=true` behind Caddy/Render/load balancer. Production mode already trusts one proxy hop in `server/index.js`.
- Ensure proxy hop count matches infrastructure; incorrect trust-proxy can misidentify client IPs for rate limiting/audit logs.

### Certificate renewal
- Caddy obtains and renews certificates automatically via ACME. Ensure ports 80/443 are reachable and DNS points to the host.
- For managed certificates, document renewal owner and expiry monitoring. **External dependency.**

### Secure cookies
- HMS currently uses Bearer JWT tokens in `Authorization` headers, not authentication cookies (`cors credentials:false`). Cookie-specific Secure/HttpOnly/SameSite flags are **not applicable** to current auth flow.
- If cookies are introduced in the future, they must be `Secure`, `HttpOnly`, `SameSite=Lax` or `Strict` as appropriate, and CSRF protections must be reviewed.

## 3. MFA enforcement

### Policy
- MFA is implemented (TOTP authenticator app) in `server/routes/auth.js`.
- **Enforced roles:** configured by `MFA_REQUIRED_ROLES` (recommended: `admin,doctor`; adjust per policy).
- Enforcement is applied centrally in `server/middleware/auth.js` for authenticated staff routes. Users in required roles who have not enrolled receive `403 { mfa_required: true }` and must enroll via `/api/auth/mfa/setup` and `/api/auth/mfa/verify`.
- MFA enrollment/management endpoints (`/api/auth/mfa/*`, `/api/auth/me`, `/api/auth/change-password`) remain accessible so users can enroll.

### Enrollment and recovery
- Enrollment: sign in, call/complete `/api/auth/mfa/setup`, scan QR/secret in authenticator app, verify with `/api/auth/mfa/verify`.
- Disable: `/api/auth/mfa/disable` requires current password and valid MFA code.
- Recovery: **Operational process required.** Define an admin recovery procedure for lost authenticator devices (identity verification, temporary role/MFA reset by authorized admin, audit logging). Do not bypass MFA silently.

### Tests
- `server/test/require-mfa.test.js` verifies required-role blocking, MFA-enabled access, setup accessibility, and enforcement on sensitive routes.

## 4. Clinical interaction safety

### Licensed dataset requirement
- Production refuses to start with demo interaction data unless `ALLOW_DEMO_INTERACTIONS=true` (isolated demo only, no real patients).
- Production also requires `CLINICAL_INTERACTIONS_APPROVED=true` after a qualified clinical lead reviews the imported reference, unless demo mode is explicitly allowed.
- **External dependency.** Obtain a licensed/authorized clinical drug-interaction dataset. Do not use demo data for real clinical decisions.

### Import procedure
- Load dataset: `npm run db:interactions -- --file <file.csv> --name "<source>" --version <version>`.
- Expected CSV columns: `medicine_a,medicine_b,severity,description,clinical_management`.
- Rows naming medicines not in the catalogue are reported, not silently dropped.
- Import is transactional; reference is marked authoritative only after successful completion.

### Provenance and versioning
- `safety_reference` and interaction provenance are exposed by `server/utils/safetyProvenance.js` and `/api/pharmacy/interactions/provenance`.
- Startup logs a prominent warning when demo/non-authoritative data is active.

### Clinical validation
- Do not claim clinical validation from env vars or code checks. Qualified clinical review and dataset licensing/authorization are required before enabling authoritative clinical decision support.

## 5. Monitoring and operational readiness

### Application monitoring
- **External dependency.** Monitor `/api/health` (expects 200). Alert on repeated 503/failures, high latency, 5xx rates, process restarts.
- Collect structured JSON logs in production (`server/middleware/structuredLogger.js` emits one JSON line per request to stdout).
- Track CPU/memory/disk, Node process uptime, and container restarts.

### Database monitoring
- **External dependency.** Monitor MySQL availability, replication (if used), connections, slow queries, storage, backup job success, and TLS cert expiry.

### Error alerting
- **External dependency.** Forward logs to an aggregator (CloudWatch/ELK/Datadog/Splunk/etc.) and alert on error spikes, auth failures, backup failures, and health-check failures.

### Log retention and redaction
- Request logger does not log bodies/query strings/response bodies. It logs metadata including user email/id/role and patient id/MRN when present.
- **Action required:** define retention period, access controls, and whether patient MRN/user email must be minimized/redacted per local policy. Restrict log access to authorized operators.

### Incident response
- **External dependency.** Define on-call owner, severity levels, communication plan, containment steps, forensic log preservation, and post-incident review.
- For suspected data breach, follow applicable legal/regulatory requirements.

### Backup recovery / rollback
- Backup command: `npm run db:backup -- --label <label> --require`.
- Verify: `npm run db:backup -- --verify <file>`.
- Decrypt for restore: `npm run db:backup -- --decrypt <file> --output <path>` (protect plaintext output; remove after use).
- Restore into intended MySQL database using MySQL client after taking a fresh pre-restore backup.
- Deployment rollback: keep previous container/image release, rollback app first, restore DB only when schema/data incompatibility requires it and after impact assessment.

### RTO / RPO
- **External dependency.** Define and approve targets with operations/clinical leadership.
- Suggested starting point (confirm with stakeholders): RPO ? 24 hours with nightly backups, or lower with more frequent backups/binlog strategy; RTO based on restore drill timing and infrastructure.
- Measure actual restore time during production-like drill and update RTO.

## 6. Backup and recovery

### Encryption key management
- Set `BACKUP_ENCRYPTION_KEY` to a strong secret (>=16 chars; generate with `openssl rand -base64 32`).
- Store in secret manager and offline password vault. Do not store next to backup files.
- Losing the key means backups cannot be decrypted.

### Offsite backup storage
- **External dependency.** Copy encrypted backups off the host (object storage/SFTP/managed backup). Restrict access by IAM and encryption at rest.
- Test access controls periodically.

### Restoration procedure
1. Take a fresh pre-restore backup.
2. Verify backup integrity: `npm run db:backup -- --verify <file>`.
3. Decrypt to a protected temporary path if encrypted.
4. Restore into target MySQL database using MySQL client in a controlled maintenance window.
5. Run smoke tests (login, patient lookup, billing, appointments).
6. Securely delete plaintext decrypted SQL.

### Production-like restoration test plan
- Use a staging/isolated MySQL instance with production-like size/config.
- Restore latest encrypted backup.
- Record: backup size, decrypt time, restore time, verification result, row/table counts, application smoke test result, data-loss window (RPO), and issues.
- **Do not claim pass until executed.**

## 7. Verification checklist

Run before release:
- `npm run lint`
- `npm run build`
- `npm test` (server)
- `npm run test:client`
- `npm run audit`
- CI workflow green on Node 22.x and 24.x, Docker build.

External verification before real-patient go-live:
- TLS cert/redirect/HSTS verified.
- Managed MySQL TLS + at-rest encryption + least-privilege verified.
- Licensed drug-interaction dataset loaded and clinically reviewed.
- MFA enforced and recovery process documented.
- Offsite backup and restore drill completed.
- Monitoring/alerting/on-call active.