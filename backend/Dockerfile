FROM rust:1.100.1-bookworm AS build
RUN apt-get update && apt-get install -y --no-install-recommends libssl-dev pkg-config && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY backend/ ./backend/
RUN cargo build --manifest-path backend/Cargo.toml --locked --release --bin webhook-inspector

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl libssl3 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /build/backend/target/release/webhook-inspector /usr/local/bin/webhook-inspector
COPY backend/migrations/ ./migrations/
ENV WEBHOOK_BIND_ADDR=0.0.0.0:3001
EXPOSE 3001
USER 10001:10001
ENTRYPOINT ["webhook-inspector"]
