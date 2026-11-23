# HMS Backlog Audit and Deployment Readiness Report

Repository: Salomo794/hospital-management-system
Branch: audit/hms-completion
Date: 2026-11-23

## 1. Completed (verified in code)

- MySQL-only database architecture; SQLite runtime code and better-sqlite3 removed.
- MySQL connection pooling, schema, additive migrations, indexes.
- JWT authentication with password-stamp session invalidation; portal session-version revocation.
- Role-based authorization across all 20 route modules.
- MFA (TOTP + recovery codes) for staff; required on sensitive admin mutations.
- Rate limiting (read/bulk/write) for patient data.
- Audit logging (reads + writes) with credential redaction.
- Password reset flow with enumeration resistance.
- Payment methods exclude mobile money (legacy-only).
- Health endpoint returns generic 503.
- Drug-interaction production gate (CLINICAL_INTERACTIONS_APPROVED / ALLOW_DEMO_INTERACTIONS).
- Backend syntax check (recursive server/scripts/check-syntax.js + CI step).
- Test DB loopback guard (validateTestDatabaseUrl).
- Portal check-in requires PIN.
- Backup creation, verification, encryption, restore support.
- Insurance module (insurers, claims, split billing).
- Authorization-boundary integration tests (~55 cases).
- Production readiness checks (HTTPS, CORS, SMTP, backup key, DB URL).

## 2. Remaining (open issues / backlog)

- #6 Drug-interaction demo gate: implemented; clinical dataset + review still required.
- #27 Backend syntax checks: implemented.
- #28 Test DB remote guard: implemented.
- #5 Health endpoint: implemented.
- #7 MFA: implemented (opt-in; enforcement recommended).
- #13 Standard project files: present.
- #14-#26 Dependabot bumps: not merged; breaking, need test runs.
- #36 Docs cleanup: open.
- HMS-003 DB-at-rest encryption: deployment decision, open.
- HMS-004 Rwanda mobile-money provider: no approved provider, open.
- HMS-007 TLS at deployment boundary: must verify live.
- Tested backup restore: not performed.
- Licensed drug-interaction dataset: not loaded.
- Authorization-boundary tests: created, not executed (no MySQL locally).
- Cross-tenant/department scoping: not implemented.
- MFA not mandatory for all PHI-handling roles.

## 3. Critical bugs

- CI hang at "Initialize and seed database": Both main and audit/hms-completion runs stall for 2+ hours at npm run db:setup / npm run db:seed. Root cause not identified (no local MySQL). Blocks all automated test validation. Suspected: MySQL 8.4 service readiness or connection/auth-plugin issue.

## 4. Security risks

- MFA opt-in for most roles.
- Portal PIN brute-force limits need production review.
- Interaction-data approval is an operator attestation, not clinical validation.
- No per-department data scoping.
- Dependabot-reported advisories pending.

## 5. Deployment blockers

1. CI hang (db:setup/db:seed).
2. No local/CI-verified test run of new authorization tests.
3. DB-at-rest encryption not verified (HMS-003).
4. TLS termination not verified (HMS-007).
5. No approved Rwanda payment provider (HMS-004).
6. No licensed drug-interaction dataset loaded.
7. No tested backup restore.
8. First admin bootstrap not exercised in production.
9. Node version: repo targets >=22; CI tests 22.x and 24.x.

## 6. Recommended next development iteration

1. Unblock CI: investigate db:setup/db:seed hang (try MySQL 8.0 image, add connection timeout logging, run step-by-step).
2. Validate tests: run full backend + frontend + lint + build + audit in CI; fix genuine failures.
3. Dependency upgrades: merge Dependabot PRs one at a time with CI green.
4. Enforce MFA for doctor/admin roles; add authorization-boundary tests to CI.
5. Deployment verification: TLS, DB-at-rest, backup restore drill, first-admin bootstrap, interaction dataset load + clinical review.

## 7. Honest status

This HMS is feature-rich and well-structured with strong security foundations, but it is NOT yet production-ready due to the CI hang blocker, unverified test execution, and outstanding deployment verification items. Do not deploy to handle real patient data until the blockers above are resolved.