# syntax=docker/dockerfile:1
FROM node:24.21.0-bookworm-slim AS frontend
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json playwright.config.ts vitest.config.ts ./
COPY web ./web
COPY tests ./tests
RUN npm run build

FROM rust:1.99.0-bookworm AS backend
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src ./src
COPY web/src/device-names.json ./web/src/device-names.json
COPY --from=frontend /build/web/dist ./web/dist
RUN cargo build --release --locked

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --user-group --uid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin mochi
COPY --from=backend /build/target/release/mochi /usr/local/bin/mochi
USER 10001:10001
ENV MOCHI_BIND=0.0.0.0:3000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl --fail --silent http://127.0.0.1:3000/healthz || exit 1
ENTRYPOINT ["/usr/local/bin/mochi"]
