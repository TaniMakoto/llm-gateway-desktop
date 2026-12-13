FROM rust:slim-bookworm AS deps
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential pkg-config libssl-dev cmake clang libclang-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY crates/gateway-core/Cargo.toml crates/gateway-core/Cargo.toml
COPY src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/
COPY src-tauri/headless/Cargo.toml src-tauri/headless/
# Pre-build locked dependencies, including native libraries, independently of the UI.
RUN mkdir -p src-tauri/src crates/gateway-core/src && touch crates/gateway-core/src/lib.rs \
    && touch src-tauri/src/lib.rs src-tauri/src/main.rs && mkdir -p src-tauri/headless/src \
    && echo 'fn main() {}' > src-tauri/headless/src/main.rs \
    && cargo build --locked --manifest-path src-tauri/headless/Cargo.toml --profile service \
    && cargo clean --manifest-path src-tauri/Cargo.toml --profile service -p gateway-core -p llm-gateway-desktop -p gateway-server

FROM deps AS builder
COPY crates/gateway-core/src crates/gateway-core/src
COPY src-tauri/build.rs src-tauri/
COPY src-tauri/src src-tauri/src
COPY src-tauri/headless/src src-tauri/headless/src
COPY server/web server/web
COPY src/assets/gateway.svg src/assets/gateway.svg
ARG GITHUB_SHA=local
RUN GITHUB_SHA=$GITHUB_SHA cargo build --locked --manifest-path src-tauri/headless/Cargo.toml --profile service

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 curl \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 -o 10001 -g 10001 /data
COPY --from=builder /build/src-tauri/target/service/gateway-server /usr/local/bin/
COPY LICENSE /usr/share/doc/gateway-server/LICENSE
ENV GATEWAY_DATA_DIR=/data HOME=/data
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/gateway-server"]
