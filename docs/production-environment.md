# Production environment variables

This document is the authoritative checklist of environment variables required to run the Hospital Management System (HMS) in production (`NODE_ENV=production`). Values are never committed; store them in the deployment platform's secret store or `server/.env` (gitignored).

Source of truth for validation: `server/config/productionReadiness.js` (`productionReadinessErrors`) and `server/index.js` (JWT secret check). The server refuses to start if any required value is missing or invalid.

## Core

| Variable | Required | Constraints | Notes |
|---|---|---|---|
| `NODE_ENV` | yes | `production` | Enables production guards |
| `PORT` | no | integer | Defaults to 5000 |
| `JSON_LIMIT` | no | size string | Defaults to `1mb` |
| `REQUEST_TIMEOUT_MS` | no | integer ms | Defaults to 30000 |
| `TRUST_PROXY` | no | `true` | Set when behind a reverse proxy |

## Database

| Variable | Required | Constraints | Notes |
|---|---|---|---|
| `DATABASE_URL` | yes | `mysql://user:pass@host:port/dbname` | Production MySQL 8 database |
| `DATABASE_SSL` | yes | `true` | TLS mandatory in production |
| `DATABASE_SSL_CA` | conditional | path to CA PEM | Required if the server certificate is not from a public CA |
| `DATABASE_SSL` verify | — | `rejectUnauthorized: true` | Enforced in `server/config/database.js` |

## Security / sessions

| Variable | Required | Constraints | Notes |
|---|---|---|---|
| `JWT_SECRET` | yes | ≥ 32 random chars, unique per env | Signs every session; never reuse across environments |
| `JWT_EXPIRE` | no | e.g. `7d` | Defaults to `7d` |
| `CORS_ORIGINS` | yes | comma-separated HTTPS origins, no trailing slash | Exact browser origins |
| `PUBLIC_URL` | yes | absolute HTTPS URL, no trailing slash/query/hash | Base for password-reset links |

## Mail (password reset)

| Variable | Required | Constraints | Notes |
|---|---|---|---|
| `SMTP_HOST` | yes | hostname | |
| `SMTP_USER` | yes | string | |
| `SMTP_PASS` | yes | secret | |
| `MAIL_FROM` | no | email | Sender address |

## Backups

| Variable | Required | Constraints | Notes |
|---|---|---|---|
| `BACKUP_ENCRYPTION_KEY` | yes | ≥ 16 chars, non-placeholder, stored outside repo | Encrypts every backup archive |

## Clinical safety

| Variable | Required | Constraints | Notes |
|---|---|---|---|
| `CLINICAL_INTERACTIONS_APPROVED` | yes (or demo flag) | `true` after a qualified clinical lead reviews the imported dataset | Production refuses to start without this |
| `ALLOW_DEMO_INTERACTIONS` | no | `true` only for isolated demos with no real patients | Never set in production with real patients |

## Optional features

| Variable | Required | Constraints | Notes |
|---|---|---|---|
| `TIMEZONE` / `APP_TIMEZONE` | no | IANA tz | Hospital display timezone |
| `ALLOW_DEMO_SEED` | no | unset/false in production | Demo seeding refused in production by default |
| `PASSWORD_RESET_MAX_PER_EMAIL` | no | integer | Defaults to 3 |
| `PASSWORD_RESET_MAX_PER_IP` | no | integer | Defaults to 60 |
| `JSON_LIMIT`, `REQUEST_TIMEOUT_MS` | no | see Core | |

## Verification

Run the built-in validator before starting:

```sh
NODE_ENV=production node -e "const {productionReadinessErrors}=require('./server/config/productionReadiness'); console.log(productionReadinessErrors(process.env));"
```

An empty array means all required variables are present and valid. The server also enforces these at startup and will refuse to boot otherwise.

## Secret handling

- Never commit `.env` or secrets. `.gitignore` excludes them.
- Rotate `JWT_SECRET` and `BACKUP_ENCRYPTION_KEY` on any suspected compromise; rotating `JWT_SECRET` invalidates all sessions.
- Store secrets in the platform's secret manager, not in source control.