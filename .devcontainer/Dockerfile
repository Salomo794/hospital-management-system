FROM mcr.microsoft.com/devcontainers/javascript-node:22

# MySQL client for convenience/debugging
RUN apt-get update \
    && apt-get install -y --no-install-recommends default-mysql-client openssh-server \
    && rm -rf /var/lib/apt/lists/*
