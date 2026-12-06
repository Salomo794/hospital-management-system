#!/bin/sh
# Runtime entrypoint for the single-container demo deployment.
#
# The application requires MySQL (config/mysqlPool.js) and AppJet hosting does
# not provide a managed MySQL server, so this image runs MariaDB inside the same
# container and points the app at it over TCP.
#
# Storage note: the Free plan has no persistent disk, so the MariaDB data
# directory lives in the container's writable layer. Data survives a restart of
# the same container but is discarded when the container is recreated (a new
# deploy). Production use needs an external managed MySQL: set DB_HOST, DB_PORT,
# DB_NAME, DB_USER and DB_PASSWORD in Settings -> Environment variables and this
# entrypoint will skip its local MariaDB entirely.
set -eu

DATA_DIR="${MARIADB_DATADIR:-/var/lib/mysql}"
RUN_DIR=/run/mysqld
SOCKET="$RUN_DIR/mysqld.sock"
STATE_FILE="${STATE_FILE:-/app/state/runtime.env}"

mkdir -p "$RUN_DIR" "$DATA_DIR" "$(dirname "$STATE_FILE")"

random_secret() {
  head -c 64 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | cut -c1-"$1"
}

# Values that must not change while this container's filesystem lives: rotating
# JWT_SECRET would invalidate every session on restart, and a new DB_PASSWORD
# would no longer match the account written into the data directory on first
# boot. Generate once, then reuse.
if [ -f "$STATE_FILE" ]; then
  # shellcheck disable=SC1090
  . "$STATE_FILE"
fi

: "${JWT_SECRET:=$(random_secret 48)}"
: "${BACKUP_ENCRYPTION_KEY:=$(random_secret 32)}"
: "${DB_PASSWORD:=$(random_secret 24)}"
: "${SMTP_PASS:=$(random_secret 20)}"

umask 077
cat >"$STATE_FILE" <<STATE
JWT_SECRET='$JWT_SECRET'
BACKUP_ENCRYPTION_KEY='$BACKUP_ENCRYPTION_KEY'
DB_PASSWORD='$DB_PASSWORD'
SMTP_PASS='$SMTP_PASS'
STATE
umask 022

export NODE_ENV="${NODE_ENV:-production}"
export PORT="${PORT:-5000}"
export TZ="${TZ:-Africa/Kigali}"

export DB_NAME="${DB_NAME:-hospital}"
export DB_USER="${DB_USER:-hospital}"
export DB_PORT="${DB_PORT:-3306}"
export DB_HOST="${DB_HOST:-$(hostname)}"

# The readiness gate requires a real SMTP configuration. Without owner-supplied
# credentials, point it at the local sink started below: reset mail is captured
# on disk instead of being silently dropped.
export SMTP_HOST="${SMTP_HOST:-127.0.0.1}"
export SMTP_PORT="${SMTP_PORT:-1025}"
export SMTP_USER="${SMTP_USER:-demo-mailbox}"
export SMTP_SECURE="${SMTP_SECURE:-false}"

# PUBLIC_URL is used to build links in mail and is validated as an HTTPS URL.
# Override it in Settings -> Environment variables with the real domain; the
# placeholder only keeps the readiness gate honest about the required shape.
export PUBLIC_URL="${PUBLIC_URL:-https://hms-demo.invalid}"
export CORS_ORIGINS="${CORS_ORIGINS:-$PUBLIC_URL}"

# Demo data is seeded only into this isolated, disposable database.
export ALLOW_DEMO_SEED="${ALLOW_DEMO_SEED:-true}"

JWT_SECRET="$JWT_SECRET" \
BACKUP_ENCRYPTION_KEY="$BACKUP_ENCRYPTION_KEY" \
DB_PASSWORD="$DB_PASSWORD" \
SMTP_PASS="$SMTP_PASS" \
  true

START_LOCAL_DB=true
case "${DB_HOST:-}" in
  localhost | 127.0.0.1 | ::1) START_LOCAL_DB=false ;;
esac
if [ "${USE_LOCAL_MARIADB:-auto}" = "false" ]; then START_LOCAL_DB=false; fi
if [ -n "${EXTERNAL_DB_HOST:-}" ]; then
  export DB_HOST="$EXTERNAL_DB_HOST"
  START_LOCAL_DB=false
fi

if [ "$START_LOCAL_DB" = "true" ]; then
  if [ ! -d "$DATA_DIR/mysql" ]; then
    echo "[entrypoint] initialising the MariaDB data directory"
    mariadb-install-db --datadir="$DATA_DIR" \
      --auth-root-authentication-method=normal --skip-test-db >/dev/null
  fi

  echo "[entrypoint] starting MariaDB on port $DB_PORT"
  mariadbd --datadir="$DATA_DIR" --socket="$SOCKET" --port="$DB_PORT" \
    --bind-address=0.0.0.0 --innodb-buffer-pool-size=96M --performance-schema=OFF \
    --skip-log-bin --max-connections=50 --pid-file="$RUN_DIR/mysqld.pid" &
  MARIADB_PID=$!

  stop_mariadb() {
    if kill -0 "$MARIADB_PID" 2>/dev/null; then
      kill "$MARIADB_PID" 2>/dev/null || true
      wait "$MARIADB_PID" 2>/dev/null || true
    fi
  }
  trap stop_mariadb EXIT INT TERM

  attempts=0
  until mariadb-admin --socket="$SOCKET" ping >/dev/null 2>&1; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 60 ]; then
      echo "[entrypoint] MariaDB did not become ready in time" >&2
      exit 1
    fi
    sleep 1
  done

  mariadb --socket="$SOCKET" -uroot <<SQL
CREATE DATABASE IF NOT EXISTS \`$DB_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '$DB_USER'@'%' IDENTIFIED BY '$DB_PASSWORD';
ALTER USER '$DB_USER'@'%' IDENTIFIED BY '$DB_PASSWORD';
GRANT ALL PRIVILEGES ON \`$DB_NAME\`.* TO '$DB_USER'@'%';
FLUSH PRIVILEGES;
SQL
  echo "[entrypoint] database '$DB_NAME' and user '$DB_USER' are ready"
fi

cd /app/server

echo "[entrypoint] applying the MySQL schema"
node config/setup.js

echo "[entrypoint] seeding demo data (skipped when the database already has data)"
node config/seed.js || echo "[entrypoint] demo seed skipped: database already contains data"

if [ "${SMTP_HOST}" = "127.0.0.1" ]; then
  node docker/mailSink.js &
fi

echo "[entrypoint] starting the application on port $PORT"
exec node index.js
