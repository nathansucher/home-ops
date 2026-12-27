# Stage 1: Build React frontend
FROM node:26-alpine AS client-builder
WORKDIR /app/client

COPY client/package.json client/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

COPY client/ ./
RUN npm run build

# Stage 2: Prepare cargo-chef recipe
FROM rust:1.100-bookworm AS chef
RUN cargo install cargo-chef --version 0.1.78 --locked
WORKDIR /app/server

FROM chef AS planner
COPY server/ ./
RUN cargo chef prepare --recipe-path recipe.json

# Stage 3: Build Rust backend with cached dependency layer
FROM chef AS builder
COPY --from=planner /app/server/recipe.json recipe.json
RUN cargo chef cook --release --recipe-path recipe.json

COPY server/ ./
RUN cargo build --release --locked --bin home-breaker-panel

# Stage 4: Minimal non-root runtime image
FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 1000 --create-home --shell /usr/sbin/nologin appuser \
    && mkdir -p /data/uploads /app/static \
    && chown -R appuser:appuser /data

COPY --from=builder /app/server/target/release/home-breaker-panel /usr/local/bin/home-ops
RUN ln -s /usr/local/bin/home-ops /usr/local/bin/home-breaker-panel
COPY --from=client-builder /app/client/dist /app/static

ENV HOST=0.0.0.0 \
    PORT=8080 \
    DATA_DIR=/data \
    STATIC_DIR=/app/static \
    COOKIE_SECURE=auto

EXPOSE 8080
VOLUME ["/data"]

USER appuser

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["/usr/local/bin/home-ops", "--healthcheck"]

ENTRYPOINT ["/usr/local/bin/home-ops"]
