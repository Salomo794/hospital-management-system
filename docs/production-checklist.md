# Production go-live checklist

Check each item before deploying. Do not merge PR #38 or modify `main` until complete.

## Environment and secrets
- [ ] `NODE_ENV=production`
- [ ] `DATABASE_URL` points to production MySQL 8
- [ ] `DATABASE_SSL=true` (+ `DATABASE_SSL_CA` if non-public CA)
- [ ] `JWT_SECRET` ≥ 32 random chars, unique to this environment
- [ ] `PUBLIC_URL` is the production HTTPS URL (no trailing slash)
- [ ] `CORS_ORIGINS` lists the production HTTPS origin(s)
- [ ] `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` configured and tested
- [ ] `BACKUP_ENCRYPTION_KEY` ≥ 16 chars, stored in a secret manager (not the repo)
- [ ] `CLINICAL_INTERACTIONS_APPROVED=true` after licensed dataset review (or `ALLOW_DEMO_INTERACTIONS=true` for isolated demo only)
- [ ] `ALLOW_DEMO_SEED` unset/false

## Database
- [ ] Fresh database created; `npm run db:setup` succeeds
- [ ] First administrator created via `npm run admin:create` (password via `ADMIN_PASSWORD` or prompt)
- [ ] MFA enabled for the administrator before use
- [ ] Licensed drug-interaction dataset imported (`npm run db:interactions -- --file <csv>`)
- [ ] Backup/restore drill executed against a separate test DB with synthetic data

## TLS / HTTPS / proxy
- [ ] Reverse proxy terminates TLS; `TRUST_PROXY=true` if applicable
- [ ] `DATABASE_SSL` handshake verified against production MySQL host

## Operations
- [ ] Stdout wired to log aggregation
- [ ] Backup cron scheduled (`npm run db:backup`)
- [ ] Restore drill documented and tested
- [ ] Incident-response contacts and runbook reviewed

## Verification
- [ ] `NODE_ENV=production node server/index.js` starts cleanly (fail-closed checks pass)
- [ ] `/api/health` returns OK
- [ ] Synthetic smoke tests pass (login, patient, appointment, billing, pharmacy, lab)
- [ ] No demo credentials or demo seed data in production database

## Smoke-test checklist (synthetic data only)
1. Sign in as administrator; enable MFA; sign in again with MFA.
2. Create a patient (synthetic), book an appointment, complete a visit.
3. Create a bill, record a payment, issue a partial refund; verify audit log.
4. Add a medicine, create a prescription, dispense it; verify stock decrement.
5. Order and complete a lab test; verify result recording.
6. Export bills CSV; verify formula-injection protection.
7. Verify a non-admin role cannot access admin-only endpoints (403).
8. Verify session revocation: change password, confirm old token returns 401.
9. Confirm `/api/health` and structured logs emit request IDs.

## Verdict
Keep as **READY WITH CONDITIONS** until all external requirements (licensed clinical dataset, production TLS, env population, log aggregation) are independently verified. Do not deploy until complete.