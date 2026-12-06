# Deploying the Hospital Management System

The application is a Node/Express API (`server/`) with a Vue 3 client (`client/`)
that the API serves from `client/dist` when `NODE_ENV=production`. MySQL is the
only supported database.

## How this repository is deployed

`Dockerfile` builds a single Alpine image:

1. `client-build` — `npm ci` + `vite build` for the client.
2. `server-deps` — `npm ci --omit=dev` for the API (`better-sqlite3` is a
   test-only dependency and is not installed into the image).
3. runtime — `node:22-alpine` with `mariadb`, `mariadb-client` and `tzdata`,
   running as the non-root `node` user.

`server/docker/entrypoint.sh` starts the container:

- generates and persists `JWT_SECRET`, `BACKUP_ENCRYPTION_KEY`, `DB_PASSWORD`
  and `SMTP_PASS` in `/app/state/runtime.env` on first boot (so a restart does
  not invalidate sessions or break the database account),
- initialises the MariaDB data directory and starts `mariadbd` on port 3306,
- creates the application database and user,
- applies the schema with `node config/setup.js`,
- seeds demo data with `node config/seed.js` (skipped when data already exists),
- starts a local SMTP sink and finally `node index.js` on `$PORT`.

## Why MariaDB runs inside the container

The server refuses to start without MySQL. This deployment target has no managed
MySQL server, so the database runs in the same container. To use an external
managed MySQL instead, set `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` and
`DB_PASSWORD` in Settings → Environment variables; the entrypoint then skips its
local MariaDB entirely.

## Storage: this is a demo instance

The Free plan has no persistent disk. The MariaDB data directory lives in the
container's writable layer:

- data survives a restart of the same container,
- data is **discarded when the container is recreated** (a new deploy).

For real patient data, use an external managed MySQL and enable encrypted,
tested backups (`npm run db:backup`, `npm run db:backup -- --verify <file>`).

## Configuration

The production readiness gate (`config/productionReadiness.js`) and `index.js`
require the following to be valid before the server accepts traffic. The
entrypoint supplies working defaults so the demo boots without any owner input:

| Variable | Demo default | Notes |
| --- | --- | --- |
| `JWT_SECRET` | generated, persisted | must be ≥32 characters |
| `PUBLIC_URL` | `https://hms-demo.invalid` | **set the real HTTPS URL** — used to build mail links |
| `CORS_ORIGINS` | same as `PUBLIC_URL` | comma-separated HTTPS origins |
| `BACKUP_ENCRYPTION_KEY` | generated, persisted | ≥16 characters |
| `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` | local sink / `demo-mailbox` / generated | see below |
| `DB_HOST` | container hostname | must not be loopback in production |
| `DB_NAME` / `DB_USER` / `DB_PASSWORD` / `DB_PORT` | `hospital` / `hospital` / generated / `3306` | |
| `ALLOW_DEMO_SEED` | `true` | only valid for a disposable demo database |

`DB_PATH` (the old SQLite setting) must not be set.

### Email

The readiness gate requires SMTP so password resets are never silently dropped.
Without real credentials, `server/docker/mailSink.js` accepts the messages and
writes them to `server/mail-spool/*.eml` instead of delivering them. Reset links
are therefore **captured, not emailed**. Configure a real provider to deliver
them, and set `PUBLIC_URL` to the public domain so the links are usable.

## Demo accounts

`node config/seed.js` creates one account per role with the password
`password123`, e.g. `admin@hospital.com`, `doctor@hospital.com`,
`reception@hospital.com`, `nurse@hospital.com`, `pharmacist@hospital.com`,
`labtech@hospital.com`.

Seeded demo credentials are working logins for the deployed database. Treat the
deployment as a demo, not a production system, and change these passwords before
any real use.

## Running locally

```bash
# API
cd server
cp .env.example .env          # then set DB_* and JWT_SECRET
npm ci
npm run setup                 # create/refresh the MySQL schema
npm run seed                  # optional demo data
npm run dev

# Client (dev server proxies to the API)
cd client
npm ci
npm run dev
```

Tests need a live MySQL/MariaDB instance:

```bash
cd server
DB_HOST=127.0.0.1 DB_USER=... DB_PASSWORD=... DB_NAME=bootstrap NODE_ENV=test \
  npm test
```

## Known limitations of this deployment

- The database is not persistent (see above).
- `PUBLIC_URL` defaults to a placeholder until it is configured.
- Password-reset mail is captured locally, not delivered.
- A single container shares 1 GB RAM between MariaDB and Node; this is sized for
  a demo, not for production concurrency.
