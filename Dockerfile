# syntax=docker/dockerfile:1
#
# Hospital Management System — single-container deployment.
#
# The server requires MySQL (config/mysqlPool.js) and AppJet hosting provides no
# managed MySQL server, so MariaDB runs inside this image and the entrypoint
# points the application at it over TCP. See server/docker/entrypoint.sh for the
# storage caveat: without a persistent disk the data directory is ephemeral.

# ---- client build (Vue 3 + Vite) ----
FROM node:22-alpine AS client-build
WORKDIR /app/client
COPY client/package.json client/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY client/ ./
RUN npm run build

# ---- server production dependencies ----
# --omit=dev keeps better-sqlite3 (a test-only dependency) out of the image, so
# no native module has to be compiled for musl here.
FROM node:22-alpine AS server-deps
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# ---- runtime ----
FROM node:22-alpine

# The date keys this layer's build cache; AppJet keeps it current on deploy so
# the OS packages are upgraded rather than reused from an older layer.
RUN echo "os-refresh 2026-12-06" && apk upgrade --no-cache \
    && apk add --no-cache mariadb mariadb-client tzdata

ENV NODE_ENV=production \
    PORT=5000 \
    TZ=Africa/Kigali \
    MARIADB_DATADIR=/var/lib/mysql \
    DB_NAME=hospital \
    DB_USER=hospital \
    DB_PORT=3306 \
    SMTP_HOST=127.0.0.1 \
    SMTP_PORT=1025 \
    SMTP_SECURE=false \
    ALLOW_DEMO_SEED=true

WORKDIR /app
COPY server/ ./server/
COPY --from=server-deps /app/server/node_modules ./server/node_modules
COPY --from=client-build /app/client/dist ./client/dist

# config/backup.js shells out to mysqldump; Alpine's client package ships the
# mariadb-named binaries, so provide the name the code expects.
RUN ln -sf /usr/bin/mariadb-dump /usr/local/bin/mysqldump \
    && mkdir -p /run/mysqld /var/lib/mysql /app/state /app/server/mail-spool \
    && chmod +x /app/server/docker/entrypoint.sh \
    && chown -R node:node /run/mysqld /var/lib/mysql /app

USER node
EXPOSE 5000
CMD ["/app/server/docker/entrypoint.sh"]
