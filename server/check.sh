#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export CARGO_PROFILE_TEST_DEBUG=0 CARGO_PROFILE_DEV_DEBUG=0
options=(--locked --manifest-path src-tauri/Cargo.toml --no-default-features --features server)
cargo test "${options[@]}" --lib server::tests::
cargo build --locked --manifest-path src-tauri/headless/Cargo.toml
python3 -B tools/test_server.py "${CARGO_TARGET_DIR:-src-tauri/target}/debug/gateway-server"
