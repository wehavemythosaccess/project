# syntax=docker/dockerfile:1.7
# One image for the sourcer service on the Verda VM: SpacetimeDB standalone, the module (published
# on every start) and the Python worker. TLS and the public path allowlist live in deploy/Caddyfile.
# Build context is sourcer-backend/:  docker build -f deploy/Dockerfile sourcer-backend
#
# Kept fast on purpose: SpacetimeDB comes from the 66 MB release tarball (pinned by checksum), not
# the 2.6 GB official image; dependency layers sit before source layers, so a code-only change
# rebuilds just the module bundle and the final COPY steps (CI caches layers in GitHub Actions).
ARG STDB_VERSION=v2.17.0
ARG STDB_SHA256=bd64808faf487aa0deeb7a667ae154ae8f370f09739aec8c922f40faf4ff4cc2

FROM debian:bookworm-slim AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 ca-certificates libstdc++6 tini \
 && rm -rf /var/lib/apt/lists/*

FROM base AS stdb
ARG STDB_VERSION
ARG STDB_SHA256
ADD --checksum=sha256:${STDB_SHA256} \
    https://github.com/clockworklabs/SpacetimeDB/releases/download/${STDB_VERSION}/spacetime-x86_64-unknown-linux-gnu.tar.gz \
    /tmp/spacetime.tar.gz
RUN mkdir -p /opt/spacetime && tar -xzf /tmp/spacetime.tar.gz -C /opt/spacetime && rm /tmp/spacetime.tar.gz

# Bundle the TypeScript module to dist/bundle.js with the CLI of the same version as the server.
FROM node:22-bookworm-slim AS module
COPY --from=stdb /opt/spacetime/spacetimedb-cli /usr/local/bin/spacetime
WORKDIR /module
COPY module/package.json module/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY module/ ./
RUN spacetime build && test -s dist/bundle.js

FROM base
COPY --from=stdb /opt/spacetime /opt/spacetime
RUN ln -s /opt/spacetime/spacetimedb-cli /usr/local/bin/spacetime
COPY deploy/entrypoint.sh /app/deploy/
COPY worker/sourcer /app/worker/sourcer
COPY demo /app/demo
COPY --from=module /module/dist/bundle.js /app/module/bundle.js
ARG GIT_SHA=unknown
ENV SOURCER_DATA_DIR=/data/sourcer \
    STDB_DB=sourcer \
    SOURCER_GIT_SHA=${GIT_SHA} \
    PYTHONUNBUFFERED=1
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--", "/app/deploy/entrypoint.sh"]
