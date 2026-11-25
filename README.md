# Hospital Management System

A full-stack Hospital Management System with a Vue 3 client and a Node.js/Express API backed by MySQL.

## Features

- JWT authentication and role-based access for administrators, doctors, nurses, receptionists, pharmacists, and lab technicians
- Self-service password reset by emailed single-use link, with session revocation on every password change
- Patient registration, access cards, portal PIN provisioning, demographics, and medical history
- Doctor profiles, weekly schedules, appointment availability, and booking
- Electronic medical records, prescriptions, medication safety checks, and lab orders/results
- Pharmacy inventory, partial dispensing, expiry/low-stock alerts, and interaction screening
- Procurement: suppliers, purchase orders with draft/submit/approve/receive workflow, partial deliveries, and reorder suggestions priced from cost price
- Billing, validated partial payments, summaries, and financial reports
- Medical insurance: insurers, insurer/patient bill split, claims lifecycle, and an insurer ageing report (see [docs/insurance.md](docs/insurance.md))
- Admission and bed management with occupancy protection
- Notifications, operational dashboards, smart forecasts, and an assistant with role-checked hospital lookups plus optional general AI
- Patient portal and kiosk APIs, including appointment, result, prescription, bill, and check-in access (kiosk check-in requires the patient's portal PIN or a signed-in portal session)

## Technology

| Layer | Technology |
| --- | --- |
| Client | Vue 3, Vue Router, Pinia, Axios, Vite, Chart.js |
| API | Node.js 22+, Express, JWT, bcryptjs |
| Database | MySQL 8+ via `mysql2` |
| Tests | Node test runner and Supertest |

## Setup

Run all commands from the repository root.

### 1. Install dependencies

```bash
npm run install:all
```

For a reproducible CI-style installation, use `npm ci` in the root, `client`, and `server` directories.

### 2. Configure the API

```bash
cp server/.env.example server/.env
```

Generate a unique JWT secret before starting the API. Do not use the placeholder in a deployed environment.

Important optional settings:

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `5000` | API port |
| `JWT_SECRET` | none | Required random secret of at least 32 characters |
| `JWT_EXPIRE` | `7d` | Staff-session lifetime |
| `PORTAL_JWT_EXPIRE` | `24h` | Patient-portal session lifetime |
| `CORS_ORIGINS` | local dev origins | Comma-separated production client origins |
| `DATABASE_URL` | none | Required MySQL connection string, for example `mysql://user:pass@host:3306/hospital` |
| `TEST_DATABASE_URL` | none | Optional dedicated MySQL database for isolated test runs |
| `APP_TIMEZONE` | `Africa/Kigali` | IANA zone the hospital operates in; see [Timezones](#timezones) |
| `ALLOW_SIMULATED_PAYMENTS` | `false` | Deprecated for production; patient payments are recorded at the cashier only |
| `AI_PROVIDER_ENABLED` | `false` | Explicit opt-in before general messages are sent to the configured AI provider |
| `AI_BASE_URL` | `https://api.openai.com/v1` | AI provider base URL; the assistant calls `<base>/chat/completions` |
| `AI_API_KEY` | none | API key for the AI provider; the OpenAI key starts with `sk-` |
| `AI_MODEL` | `gpt-4o-mini` | AI model name for the provider |
| `AI_TIMEOUT_MS` | `60000` | Maximum wait for an AI response |
| `PUBLIC_URL` | `http://localhost:3000` | Public client address used to build password reset links |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` | none / `587` / `false` | Outbound mail server; `SMTP_USER` and `SMTP_PASS` are also required |
| `SMTP_FROM` | derived from `SMTP_HOST` | Optional `From` address for reset email |
| `PASSWORD_RESET_MINUTES` | `30` | Lifetime of a reset link |
| `PASSWORD_RESET_MAX_PER_EMAIL` | `3` | Reset requests per address per 15 minutes |
| `PASSWORD_RESET_MAX_PER_IP` | `60` | Reset requests per IP per hour |

To use a non-default API port during client development, create `client/.env.local`:

```dotenv
VITE_API_PROXY_TARGET=http://localhost:5001
```

The assistant's hospital lookups continue to run through the app's authenticated, role-checked database queries. To enable conversational responses, set `AI_PROVIDER_ENABLED=true` in `server/.env` and configure the provider (`AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`). The assistant uses the configured provider's chat-completions API and keeps recent general-chat messages for follow-ups. Hospital database results are excluded from chat history and are never sent to the model. Do not enter patient identifiers or clinical details. General AI responses are not for clinical decisions.

### 3. Initialize the database

```bash
npm run db:setup
npm run db:seed
```

`db:setup` is idempotent and applies the MySQL schema. `db:seed` is for isolated demo environments and refuses to run in production unless `ALLOW_DEMO_SEED=true` is explicitly set. It prints generated patient portal PINs once.

### 4. Run in development

```bash
npm run dev
```

- Client: <http://localhost:3000>
- API: <http://localhost:5000>
- Readiness: <http://localhost:5000/api/health>

## Demo staff accounts

All generated demo staff accounts use password `password123`:

| Role | Email |
| --- | --- |
| Admin | `admin@hospital.com` |
| Doctor | `doctor@hospital.com` |
| Nurse | `nurse@hospital.com` |
| Receptionist | `receptionist@hospital.com` |
| Pharmacist | `pharmacist@hospital.com` |
| Lab technician | `labtech@hospital.com` |

Never run demo seeding against a real patient database.

## Password reset

Staff can recover a forgotten password from the `Forgot password?` link on the sign-in screen, and signed-in staff can change their password from the account menu.

The flow is deliberately quiet about who exists:

1. `POST /api/auth/forgot-password` always returns the same message, whether the address is unknown, inactive, or genuinely reset.
2. A live account gets a link containing 32 random bytes. Only the SHA-256 of that token is stored, so a leaked backup yields nothing usable.
3. The link is single-use and expires after `PASSWORD_RESET_MINUTES`. Requesting a new one retires any outstanding link for the account.
4. `POST /api/auth/reset-password` applies the shared password policy, stamps `password_changed_at`, and retires every other link.

Resetting a password ends all of that account's existing sessions, including the attacker's, because tokens carry the password stamp and `authenticate` rejects any token with an older one.

Rate limits protect the endpoint from mail bombing and from address enumeration: `PASSWORD_RESET_MAX_PER_EMAIL` is the tight limit that matters, while the per-IP limit is looser on purpose because a hospital's staff share one egress address.

Email delivery has three states rather than one:

| State | Behaviour |
| --- | --- |
| `SMTP_HOST` and `SMTP_USER` set | The message is delivered |
| No SMTP, outside production | The message is written to the server console, so the flow can be exercised locally |
| No SMTP, in production | `POST /api/auth/forgot-password` returns HTTP 503 |

Refusing in production is the point. Silently not sending would leave a user waiting for an email that was never going to arrive.

## Commands

| Command | Description |
| --- | --- |
| `npm run install:all` | Install root, API, and client dependencies |
| `npm run dev` | Run API and Vite development servers |
| `npm run server` | Run only the API |
| `npm run client` | Run only the client |
| `npm run db:setup` | Create/apply database schema and indexes |
| `npm run db:seed` | Load demo fixtures |
| `npm run admin:create` | Create the first administrator on a fresh (production) database |
| `npm run db:backup` | Take a verified backup of the database |
| `npm run db:backup:schedule` | Run the daily backup service (retention, restore test, failure alerts) |
| `npm run db:restore-test` | Restore the newest backup into a scratch database and compare row counts |
| `npm run db:interactions` | Load a real drug-interaction dataset |
| `npm run build` | Build the production client |
| `npm run lint` | Lint the client |
| `npm test` | Run API integration tests on an isolated database |
| `npm run test:client` | Run client unit tests |
| `npm run test:all` | Run both suites |
| `npm run check` | Lint, build the client, and run both test suites |

## Before this handles real patient data

The application is in good shape. The deployment is not, and that difference matters more than any feature still missing. These are the outstanding items, in the order they should be dealt with.

**Production startup guard.** When `NODE_ENV=production`, the API now refuses to start unless the public URL uses HTTPS, every `CORS_ORIGINS` entry is an exact HTTPS origin (no path or trailing slash), SMTP host/user/password are configured, the backup encryption key is non-placeholder and at least 16 characters, and `DATABASE_URL` is set to a valid MySQL connection. This is a configuration check, not a replacement for a real TLS deployment or a verified restore test.

Before deploying, set these in your hosting provider's secret/environment settings (not in Git):
```dotenv
NODE_ENV=production
PUBLIC_URL=https://hms.example.org
CORS_ORIGINS=https://hms.example.org,https://portal.example.org
DATABASE_URL=mysql://hms_user:strong_password@prod-db.internal:3306/hospital
SMTP_HOST=your-smtp-host
SMTP_USER=your-smtp-user
SMTP_PASS=your-smtp-password
BACKUP_ENCRYPTION_KEY=use-a-long-unique-secret-from-your-secret-manager
```
Replace the example URLs, values and credentials with real deployment values. Do not commit `server/.env`, and never copy the example secret into production. Run the GitHub Actions checks before merging the readiness pull request; tests/build have not yet been confirmed as passing.

**1. Terminate TLS in front of the application.** There is no HTTPS anywhere in the server; the only `https` in the codebase is the Paystack API URL. Every record, login and session token currently crosses the network in clear text. Put a reverse proxy in front — Caddy is the shortest path, since it obtains and renews certificates itself — and set `PUBLIC_URL` to the `https://` origin so reset links point at it.

**2. Load a real drug-interaction dataset.** This is the one item that can physically hurt someone rather than merely expose data. The bundled list is 16 well-known pairs across 20 demo medicines; a maintained reference covers thousands of medicines and tens of thousands of pairs. Until one is loaded the screening check will report most real interactions as absent, and silence from a check is read as safety.

Because that failure is quiet, it is made loud in three places: the server prints a `DRUG-INTERACTION DATA IS NOT CLINICAL` block on every start, every safety evaluation carries `provenance` in its response, and `GET /api/pharmacy/interactions/provenance` reports the source, version and catalogue coverage. Load a dataset with:

```bash
npm run db:interactions -- --file data/interactions.csv --name "BNF Interaction Data" --version 2026.03
```

The CSV needs `medicine_a,medicine_b,severity,description,clinical_management`. Rows naming a medicine that is not in the catalogue are reported rather than dropped, because a dataset that silently matched nothing would look loaded without being so. The import is transactional and marks the reference authoritative only once it completes.

**3. Configure SMTP.** Without it, password resets are refused in production — the right behaviour, but it does mean the feature is unavailable. The message body carries a single-use reset link, so it is withheld from the logs unless `MAIL_LOG_TOKENS=true`, and never in production.

**4. Enable backup encryption and move one copy offsite.** `BACKUP_ENCRYPTION_KEY` encrypts every backup with AES-256-GCM, which is what makes a copy safe to move to a share or an object store. `server/backups` sits beside the database, so a disk failure currently takes both. Point `--dir` at a network location, or copy from there. Store the key away from the repository: a backup that cannot be opened is not a backup.

**5. Turn on multi-factor authentication for staff.** Authenticator-app (TOTP) sign-in is implemented: any account can enable it from the profile menu, and the sign-in then asks for a code (`/api/auth/mfa/setup`, `/verify`, `/disable`, `/login/mfa`). It is opt-in per account and is not yet mandatory for any role, so an administrator who has not enabled it still sits behind a password alone. Make enabling it part of onboarding for administrators and doctors until enforcement is added.

**6. Provide database encryption at rest.** Backups are encrypted by the application; the live MySQL database is not. Encryption at rest has to come from the MySQL host: a managed service with storage encryption enabled, or InnoDB tablespace encryption / an encrypted volume on a self-hosted server. Confirm it is on and test a restore before real patient data goes in.

## Tests

The API integration tests run against a dedicated MySQL test database, so they never touch development data. Current coverage:

| File | Focus |
| --- | --- |
| `server/test/api.test.js` | Scheduling, lab results, billing, portal payments, medication safety, AI and dashboard scoping |
| `server/test/audit-refunds.test.js` | Audit-log filtering and role boundaries, payment refunds |
| `server/test/procurement.test.js` | Purchase-order workflow, separation of duties, partial receipts, stock-ledger consistency |
| `server/test/database.test.js` | MySQL connection, datetime normalization, and schema constraints |
| `server/test/time.test.js` | Hospital-timezone and daylight-saving handling |
| `server/test/backup.test.js` | MySQL backup contents and manifest verification |
| `server/test/backup-crypto.test.js` | Backup encryption, wrong-key rejection, tamper and truncation detection |
| `server/test/backup-retention.test.js` | Daily/weekly retention policy |
| `server/test/backup-scheduler.test.js` | Backup schedule, catch-up, restore-test timing and failure handling |
| `server/test/backup-alerts.test.js` | Failure alerts by log and email |
| `server/test/sql-statements.test.js` | SQL dump splitting used by the restore test |
| `server/test/restore-test.test.js` | Restore into a scratch database, row-count checks, cleanup |
| `server/test/rate-limit.test.js` | Patient-data throttling, per-person budgets, and that clinical work stays under them |
| `server/test/safety-provenance.test.js` | Interaction-data provenance, CSV import, and refusal of a bad dataset |
| `server/test/password-reset.test.js` | Reset requests, enumeration resistance, token lifetime, session revocation, mail failure |
| `server/test/password-policy.test.js` | Shared password rules and client/server policy parity |
| `server/test/billing-export.test.js` | Bill CSV export: role limits, filters, spreadsheet-formula protection, audit row |

The client suite runs under Vitest in jsdom. It concentrates on the pure logic that a broken component would hide rather than on snapshot-heavy rendering:

| File | Focus |
| --- | --- |
| `client/tests/datetime.spec.js` | UTC instants rendered in the hospital timezone; calendar dates never shifted; daylight saving |
| `client/tests/password-policy.spec.js` | Live password feedback, the strength meter, and the rules the form applies |
| `client/tests/helpers.spec.js` | The shared formatting helpers, including the wall-clock formatting used for appointment slots |

| Command | Description |
| --- | --- |
| `npm run audit` | Audit production dependencies in all packages |

## API groups

All endpoints are under `/api`:

- `/auth`, `/users`
- `/patients`, `/doctors`, `/appointments`
- `/emr`, `/prescriptions`
- `/pharmacy`, `/procurement`, `/laboratory`
- `/billing` (including `GET /billing/export.csv`, which accepts the same `status`, `patient_id`, `from_date` and `to_date` filters as the list, is capped at 10,000 rows, and is audited), `/reports`, `/audit`
- `/insurers` (admin-managed list, readable by clinical staff), `/claims` (admin and receptionist: list, summary, ageing report, CSV/PDF export, insurer payment installments, shortfall resolution); `/billing/coverage/:patientId` and `/billing/preview` support the bill form
- `/notifications`, `/admissions`
- `/audit` for the admin-only activity trail
- `/ai`, `/smart`
- `/portal` for patient self-service and kiosk operations
- `/portal` in the client for the patient portal SPA

The API returns JSON for successful requests, validation failures, unknown routes, malformed JSON, and unexpected server errors.

### Payment methods

`server/config/paymentMethods.js` is the single source of truth for the accepted payment methods. Add or remove an entry in its `PAYMENT_METHODS` array and the API validators, the `payments` table `CHECK` constraint, and the billing dropdowns all follow, because the client reads the list from `GET /api/billing/payment-methods` instead of hardcoding it.

The configured methods are cash, card, credit card, mobile wallet, mobile money, UPI/QR, online, bank transfer, cheque/demand draft, insurance, and other.

The payment-method and status `CHECK` constraints are created from the shared configuration when the schema is initialized. MySQL does not alter an existing table's checks through `CREATE TABLE IF NOT EXISTS`; changing these values on an already initialized database requires a schema migration.

### Payments at the cashier

Online and provider-driven mobile-money collection are intentionally out of scope for production patient billing. This project keeps the cashier workflow: staff record payments by method (cash, card, mobile money, bank transfer, insurance, other) with a transaction reference, partial payment, refunds, receipts, payment history, audit logging, and insurer claim settlements. Historical rows remain readable even when they were recorded before the current policy was applied.

The patient portal therefore does not offer self-service online payment. Patients are shown the outstanding amount and told to pay in person at the cashier, where the record is entered by a staff member under the normal billing workflow.

HMS-004 is closed as out of scope: patient payments are recorded at the cashier, not collected over the web.

### Language and currency

**Language.** The header has a language picker (English, Français, Kinyarwanda). The choice is stored in the browser and applied immediately. Strings live in `client/src/i18n/messages.js`; English is the source of truth and `tests/i18n.spec.js` fails if French or Kinyarwanda lose a key or a `{placeholder}`. To translate another screen, add its keys to all three tables and call `t('key')` in the component, as `Dashboard.vue` does. Dates use the browser's data for the chosen language and fall back to English where the browser has none for Kinyarwanda.

**Currency.** Amounts are written by `client/src/utils/currency.js`. The default is USD, which is what the screens always showed. For a Rwandan deployment set these when building the client (for example in `client/.env.local` or the hosting build settings):

```dotenv
VITE_CURRENCY=RWF
VITE_CURRENCY_LOCALE=en-US
```

RWF is written without decimals. The setting only changes how numbers are displayed; it does not convert stored amounts. Confirm what currency your existing billing records were entered in before switching an installation that already holds data.

### Passwords

Staff accounts sit in front of protected health information, so a weak password is the cheapest way in. `server/utils/passwordPolicy.js` is the single source of truth and is applied when a password is *set* — registration and the change-password endpoint — never on sign-in, so tightening it cannot lock out an account that already exists.

The rules are built around length and blocking the passwords that actually get guessed, rather than symbol counts that only push people towards `Password1!`:

- At least 8 characters, and at most 200. bcrypt silently ignores anything past 72 bytes, so without an upper bound two different passwords could open the same account. The floor is deliberately low so it never blocks someone from being created or signed in; the rules below are what carry the weight.
- Known-leaked passwords are refused as substrings, so `password123`, `password1234` and `password123!` are all caught rather than only the exact string.
- Length alone is not enough: repeated characters and ascending or descending runs are refused, so `aaaaaaaaaaaa` and `123456789012` do not pass.
- The password may not contain the person's own name or email, nor words tied to this system.

The create-user form and the change-password dialog in the header menu both apply `client/src/utils/passwordPolicy.js` so a problem is explained while it is being typed. That module mirrors the server rules, and a parity test runs a corpus through both implementations and requires identical answers, so the two cannot drift apart silently.

Demo seeding still writes `password123` for the fixture accounts, because those are development credentials and the README says as much. The policy would refuse that password for a real account.

### Phone numbers

Every field that holds a phone number — a staff account, the self-service profile, a patient, and a patient's emergency contact — accepts digits only, between 4 and 20 of them. One rule lives in `server/utils/phone.js` and is applied through `middleware/validation.js`; `client/src/utils/phone.js` mirrors it so a form can explain the problem while it is being typed, with a numeric keypad offered on a phone.

The reason is not tidiness. Allowing `+250 788 123 456` next to `0788123456` means the same person is stored as two rows that never match, and a search or an SMS integration has to guess which spelling the caller meant. A blank field is still valid everywhere, and is stored as `NULL` rather than an empty string so that clearing a number and looking one up behave the same way.

### Staff names

A staff member can correct their own display name from **Update my name** in the header menu, without needing an administrator. `PUT /api/auth/me` only accepts `first_name`, `last_name` and `phone`.

`role`, `is_active` and `email` are deliberately excluded. A self-service endpoint that honoured a role would be a privilege escalation, and the email address is the login identifier, so changing it deserves the same care as a password change. Those stay with an administrator through `PUT /api/users/:id`, which is admin-only. Anything sent in those fields is ignored rather than refused, so a client bug cannot accidentally rewrite them. Changes are recorded in the audit trail with the before and after values.

### Timezones

Timestamps are stored in UTC and sent to the client as `YYYY-MM-DD HH:MM:SS`, with no offset marker. Two rules follow from that, and breaking either one silently corrupts data rather than raising an error:

- **An instant is read as UTC.** The client parses these through `client/src/utils/datetime.js` and renders them in the hospital's timezone, so two staff members never disagree about when a lab result landed. Reading them as local time — which is what a bare timestamp string means to a date library — shows every timestamp hours early and rolls the date over at the wrong moment.
- **A bare date is never converted.** `2026-01-16` is a calendar day, not an instant. A date of birth or an appointment date must stay on the day it names, so those values bypass the timezone entirely.

Anything that means "today" to staff — the day's takings, the check-in queue, this month's revenue, overdue stock — is resolved against `APP_TIMEZONE` rather than UTC, so the window is computed as a pair of real instants and is correct across daylight-saving changes instead of assuming every day is 24 hours. Change the zone with `APP_TIMEZONE` in `server/.env`; an unrecognised value falls back to the default with a warning rather than failing.

### Backups

`npm run db:backup` writes a verified, consistent logical dump of the MySQL database into `server/backups` and keeps a rolling window. It exports the schema and data in a transaction-safe format, so the backup can be restored without a half-written database file.

Each backup is checksummed and verified against its manifest before the command reports success. Retained backups are ignored by Git.

| Command | Description |
| --- | --- |
| `npm run db:backup` | Take a verified MySQL backup and rotate old ones |
| `npm run db:backup -- --label nightly` | Record why the backup was taken |
| `npm run db:backup -- --keep 30` | Retain 30 instead of the default 14 |
| `npm run db:backup -- --keep-daily 14 --keep-weekly 8` | Keep daily and weekly restore points instead (also `BACKUP_KEEP_DAILY` / `BACKUP_KEEP_WEEKLY`) |
| `npm run db:backup:schedule` | Run the scheduler: a backup every day, retention, a weekly restore test, failure alerts |
| `npm run db:restore-test` | Restore the newest backup into a scratch database and compare every row count |
| `npm run db:backup -- --list` | List retained backups |
| `npm run db:backup -- --verify <file>` | Verify a MySQL backup and its manifest |
| `npm run db:backup -- --decrypt <file> --output <path>` | Decrypt a verified backup for restore |

An untested backup is not a backup. The **scheduled backup service** (`npm run db:backup:schedule`, the `backup` service in `docker-compose.yml`) takes a backup every day, keeps 14 daily and 8 weekly restore points, proves each week that the newest backup restores, and emails `BACKUP_ALERT_EMAIL` if anything fails. See [docs/backups.md](docs/backups.md) for setup, the settings, the MySQL privilege the restore test needs, restoring for real, and what it cannot do.

`start-hms.cmd` takes a verified backup **before** it applies schema migrations, and refuses to migrate if that backup fails. A bad migration is the one situation you genuinely need a rollback for, and it should not depend on somebody having remembered to make one. Set `BACKUP_ON_LAUNCH=false` to skip it. On a first run there is no database yet, which is reported and passed over rather than treated as a failure.

A backup that runs only on restart is not enough for a server left up for weeks, so schedule it as well. On Windows, run this once from an elevated prompt to add a nightly task:

```bat
schtasks /create /tn "MediCare HMS backup" /sc daily /st 02:30 ^
  /tr "\"C:\Program Files\nodejs\node.exe\" \"C:\path\to\hospital-management-system\server\config\mysqlBackup.js\" --label nightly --require" /f
```

`--require` makes a missing database a failure, so a typo in the path is noticed in the morning rather than silently skipped. The command exits non-zero on any real failure, which is what makes it usable from a scheduler or a monitoring check.

### Refunds and the audit trail

Payments are append-only, so a mistake at the desk can be reversed without destroying the money trail. `POST /api/billing/payments/:paymentId/refund` records a refund as its own row and requires a reason of at least three characters; the original payment is kept and flagged with the amount already refunded. Omitting the amount refunds everything still refundable, and a payment that has not settled — an unapproved mobile money charge, say — has nothing to refund.

A bill's `paid_amount` and `payment_status` are derived from the ledger rather than incremented, so a bill cannot drift away from the money actually recorded against it. Revenue figures in the billing summary, the dashboard, and the financial reports are all net of refunds.

`audit_log` records who did what, and who looked at what. `server/utils/audit.js` is the only writer, and the route handlers call `recordAudit()` for bill and payment changes, refunds, patient records, portal PIN resets, pharmacy dispensing, procurement, staff account changes, and both successful and failed sign-ins.

It logs **reads** as well as writes. Opening a patient chart, a clinical history, a medical record, or a lab order is an access event, because "who was looking at this patient's data" is the question an access log exists to answer, and a trail that only captured changes cannot answer it. Read entries deliberately store only the identity of the record — never its contents — so the log does not become a second copy of the patient data.

Read it at `GET /api/audit`, which is admin-only, or from **Admin → Audit Log** in the client.

Two details are deliberate. Credentials never reach the log: password, portal PIN, and access code fields are redacted, and a portal PIN reset is recorded without the new value. And because patient ids share a namespace with user ids, a portal actor is written with `actor_type` and `actor_label` while `user_id` stays null, so a patient session can never be mistaken for a staff account. Auditing is best-effort by design — a failure is logged and swallowed rather than being allowed to fail a clinical or financial request.

### Idempotent financial and inventory mutations

Pharmacy dispensing and patient-portal bill payments require a stable `request_id` in the JSON body (or an `X-Request-ID` header). Retrying the same request with the same key returns the original result without applying the mutation twice; reusing a key with different parameters returns HTTP 409.

### Purchase order lifecycle

```
draft ──submit──▶ submitted ──approve──▶ approved ──receive──▶ partially_received ──receive──▶ received
  └──────────────── cancel ────────────────┴──────────────┴──────────┴──────┘
```

Procurement is restricted to administrators and pharmacists. Two rules are enforced server-side rather than in the client:

- **Separation of duties.** A pharmacist may raise and receive orders, but only an administrator may approve one, and nobody may approve an order they raised themselves. Submitting notifies every other active administrator.
- **Receipts cannot invent stock.** A receipt is validated in full before anything is written, cannot exceed what is still outstanding on a line, and updates `medicines.stock_quantity` and writes an `inventory_transactions` row in the same transaction. A delivery may also update the batch number and expiry date it arrives with. A partially received order cannot be cancelled, because the goods are already real stock.

Order totals are always recalculated from their line items, never accepted from the request. Every state change is written to the audit log.

## Production

Build and start through the included Windows launcher:

```bat
set NODE_ENV=production
start-hms.cmd
```

The launcher rebuilds the client every time, applies database setup, and then starts Express in production mode. It refuses to start when dependencies are missing or the runtime is older than Node.js 22.

For non-Windows production starts:

```bash
npm run build
NODE_ENV=production npm run server
```

Use HTTPS, a strong `JWT_SECRET`, an explicit `CORS_ORIGINS` allowlist, encrypted database backups, and a process supervisor. MySQL credentials and `.env` files are intentionally excluded from Git.

A production database starts empty and demo seeding is refused, so create the first administrator once with `npm run admin:create` (it prompts for a password; it never takes one on the command line). Production also requires MySQL over TLS (`DATABASE_SSL=true`).

For step-by-step instructions covering Render, a self-hosted Docker Compose stack with automatic HTTPS (`docker-compose.yml`), and Vercel + Render, plus the go-live checklist and troubleshooting, see [docs/deployment.md](docs/deployment.md).

## Known limitations

- Drug-interaction screening ships with a small demonstration dataset. Production refuses to start with it unless `ALLOW_DEMO_INTERACTIONS=true` is set. A licensed, maintained dataset must be loaded with `npm run db:interactions` and clinically reviewed before use.
- Multi-factor authentication exists but is opt-in; it is not enforced for admin or doctor accounts. Account lockout is rate-limiter based only.
- Only the sidebar, page header and dashboard are translated into French and Kinyarwanda (see [Language and currency](#language-and-currency)); every other screen is still English, as is text sent by the API. The Kinyarwanda strings need review by a native speaker before go-live.
- Rwanda mobile money: Paystack does not offer MTN MoMo or Airtel Money in Rwanda and no Mukuru adapter exists. The mock provider is development-only. Real sandbox testing is required before claiming support.
- AI/assistant outputs are labelled `unverified` and are generated from local data only; they are not clinically validated.
- Client tests cover helpers, translations and the dashboard component; the other views and end-to-end browser tests are not yet covered.
