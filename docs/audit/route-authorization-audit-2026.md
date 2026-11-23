# HMS Route Authorization and Data-Integrity Audit

**Repository:** `Salomo794/hospital-management-system`
**Branch:** `audit/hms-completion`
**Scope:** Static review of all backend routes, controllers, middleware, and database operations. No production data accessed; no tests executed in this environment.

## Method

- Enumerated every route registration across `server/routes/*.js` (20 route modules).
- Verified each route declares `authenticate` (or an intentional public endpoint: `auth/login`, `auth/register` gated by admin, `auth/forgot-password`, `auth/reset-password`, `portal/login`, `portal/checkin` with PIN).
- Checked role authorization via `authorize(...)` and ownership checks.
- Reviewed SQL construction for string interpolation of user input.
- Reviewed transaction usage, rate limiting, and audit logging.

## Findings

### Authentication and authorization
- All protected routes declare `authenticate`. Public endpoints are limited to login, password reset, portal login, and PIN-gated check-in.
- Role checks are present on every module via `authorize(...)` with module-specific role sets (CLINICAL_ROLES, BILLING_ROLES, CLAIM_ROLES, LAB_ROLES, PHARMACY_ROLES, PROCUREMENT_ROLES, ADMISSION_ROLES, EMR_ROLES).
- Sensitive administrator mutations (`users` update/delete, `audit` read) additionally require `requireMfa()`.
- `users/:id` GET enforces ownership (`req.user.role !== 'admin' && req.user.id !== id`).
- Notifications are scoped to `req.user.id`.
- Portal endpoints use `authenticatePortal` with session-version revocation.

### Patient data access
- Patient list/detail/history and EMR, billing, claims, laboratory, admissions routes apply `readPatientData` / `readPatientDataInBulk` rate limiting.
- Mutations apply `writePatientData`.
- `patients` responses strip `portal_pin` and `portal_session_version` via `withoutPortalPin`.
- Portal check-in returns no patient identifiers (HMS-008 mitigation).

### SQL injection
- No user input is interpolated into SQL identifiers or structure. All dynamic `WHERE`/`SET` clauses are built from whitelisted field names or `?` placeholders with bound parameters.

### Transactions and data integrity
- Pharmacy dispensing, procurement receipts, admissions, check-ins, billing payments/refunds use `pool.runTransaction` / `withTransaction`.
- Idempotency keys (`request_id` / `X-Request-ID`) are enforced for dispensing and portal payments.
- Generated columns and unique indexes protect against duplicate active appointments/admissions/check-ins and duplicate transaction references.

### Audit logging
- `recordAudit` is invoked on patient, user, billing, payment, refund, pharmacy, procurement, staff-account, auth, and portal events. Reads of patient charts/records are logged as access events.
- Credentials are redacted; portal actors use `actor_type`/`actor_label`.

### Sensitive data exposure
- Password hashes and portal PIN hashes are never returned; `bcrypt.compare` is used for verification.
- Health endpoint returns a generic 503 (HMS-001).
- Interaction provenance reports source/version/coverage without patient data.

## Confirmed issues

None critical. The codebase consistently applies authentication, authorization, parameterized queries, rate limiting, transactions, and audit logging.

## Residual risks / recommendations

1. **Cross-tenant / department isolation**: the system is single-tenant per deployment; no per-department data scoping is enforced. If multi-tenant use is intended, add tenant/department filters.
2. **MFA is opt-in** for most roles; only admin mutations require it. Consider enforcing MFA for doctors handling PHI.
3. **Authorization-boundary integration tests**: add explicit tests asserting that non-admin roles receive 403 on admin-only endpoints and cannot read other patients' records. Existing suites cover functional flows but not all boundary cases.
4. **Portal PIN brute-force**: PIN guesses are rate-limited per patient and address; ensure limits are reviewed for production traffic.
5. **Interaction data approval** (issue #6) is an operator attestation, not clinical validation.
6. **Database-at-rest encryption, TLS termination, approved Rwanda payment provider, licensed drug-interaction dataset, and tested backup restore** remain open deployment items (HMS-003, HMS-004, HMS-007).

## Conclusion

No confirmed security vulnerability requiring a code change was identified in this static pass. The route layer is consistently guarded. Recommended follow-up is adding authorization-boundary tests and the deployment items above.