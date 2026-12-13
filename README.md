# LLM Gateway Desktop

A local desktop gateway for managing multiple LLM API providers behind one stable endpoint. It accepts OpenAI Chat Completions, OpenAI Responses, and Anthropic Messages requests, then routes and translates them to a configured upstream provider.

> **Project status:** early alpha. The source includes automated validation and cross-platform packaging workflows, but real-provider compatibility still needs broader testing. Do not rely on it as the only path to a production API.

## Personal server on Linux

The desktop app remains the default build. A separate headless service uses the same routing and translation engine, with a private Web console, per-app keys, quotas and an optional HTTPS API.

From the repository root on a Linux Docker host, run `docker compose up -d --build --wait`. By default all three listeners bind to loopback and the public API is disabled. See the [server setup and access guide](docs/SERVER.md) for ARM64 images, SSH access, HTTPS, key rotation and backups.

## Desktop features

- Local endpoint, defaulting to `http://127.0.0.1:10888`
- Desktop configuration UI and system tray
- Local API-key authentication
- Multiple upstream providers, custom User-Agent, and custom headers
- Upstream model discovery with cached model selection in route editing
- Per-model upstream formats and aliases shared across providers
- Priority, round-robin, weighted round-robin, and least-outstanding routing
- Session affinity, rate-limit cooldowns, circuit breaking, and ordered failover
- Per-provider concurrency limits and bounded queues
- Automatic model capability resolution, per-field sources, conflict checks, and optional advanced overrides
- Direct/upstream and gateway test console with streaming text, reasoning, and usage
- Optional request/response body recording for diagnostics (disabled by default)
- OpenAI Chat Completions compatible endpoint
- OpenAI Responses compatible endpoint
- Anthropic Messages compatible endpoint
- JSON and SSE streaming translation
- Standard tool-call and tool-result conversion
- SQLite-backed local configuration
- Revision-checked configuration saves with rollback on failed publication
- Build version and commit identity in the desktop and gateway status
- Windows, Linux, and macOS packaging with GitHub Actions

### Inspect model capabilities

Open **模型能力** on the desktop or the private web console. Expand an alias to compare context size, output limits, inputs and reasoning levels. The summary matches the capabilities advertised by `/v1/models` for enabled routes. Limits use the smallest known value across all eligible routes and lists use the intersection. A missing declaration on any eligible route suppresses that field. A conflict with no shared option is shown separately from missing information.

The gateway checks the bundled catalog and cached upstream declarations automatically. **刷新上游** reads the saved provider’s model list on demand. It does not run an inference request. If a provider only returns IDs, unrecognized capabilities remain unknown. Desktop edits and refreshed data are drafts until saved. The web console applies changes immediately.

Use **高级设置** to correct a canonical model across providers. Blank fields inherit automatic values. Upstream limits can still lower a manual limit, and an upstream reasoning enum takes precedence over the catalog spelling. Legacy per-route overrides take priority and can be cleared separately. If providers cannot support the same inputs or reasoning levels, consider separate aliases.

## Supported endpoints

```text
GET  /health
GET  /v1/gateway/status
GET  /v1/models
POST /v1/chat/completions
POST /v1/responses
POST /v1/responses/compact
POST /v1/messages
```

The three client formats can be routed to OpenAI Chat, OpenAI Responses, or Anthropic Messages upstreams. Protocols are not perfectly equivalent, so provider-specific fields can be ignored, downgraded, or rejected by the upstream.

## Quick start

1. On **运行概览**, select **添加供应商**. Enter the base URL and upstream API key. Enter the first model ID or fetch the provider's model list and choose one. Select its upstream protocol and give it a local alias such as `best-code`.
2. Confirm the draft. Use **模型路由** to add more models, including multiple selections from the provider cache. Reuse an alias across providers for failover. Priority routing follows provider order for new sessions.
3. Review the listening address and local access key in **网关设置**. Choose **保存并启动** on the overview. If already running, **保存配置** applies the changes. The outbound proxy has its own **应用** button.
4. In **客户端接入**, choose Chat, Responses or Messages and an alias. Copy the base URL and local key separately. The connection panel uses saved settings and the active listener, even while the editor has unsaved changes.

The Bash and PowerShell examples under **请求示例** read the local key from
`LLM_GATEWAY_API_KEY` when authentication is enabled. The examples never embed
the actual key. A wildcard listener uses the corresponding loopback address for
local clients, either `127.0.0.1` or `[::1]`.

The overview calculates success rate from completed requests. A failed upstream
attempt can still lead to a successful request. Open **请求日志** and select a
row to review the final outcome alongside the ordered attempts.

OpenAI-compatible client settings:

```text
Base URL: http://127.0.0.1:10888/v1
API Key:  local key shown in Gateway Settings
Model:    your local model alias
```

Anthropic-compatible client settings:

```text
Base URL: http://127.0.0.1:10888
API Key:  local key shown in Gateway Settings
Model:    your local model alias
```

### OpenAI Chat example

```bash
curl http://127.0.0.1:10888/v1/chat/completions \
  -H "Authorization: Bearer local-sk-REPLACE_ME" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "best-code",
    "messages": [{"role": "user", "content": "hello"}],
    "stream": false
  }'
```

### Anthropic Messages example

```bash
curl http://127.0.0.1:10888/v1/messages \
  -H "x-api-key: local-sk-REPLACE_ME" \
  -H "anthropic-version: 2023-06-01" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "best-code",
    "max_tokens": 256,
    "messages": [{"role": "user", "content": "hello"}],
    "stream": false
  }'
```

## Data and security

Configuration and upstream credentials are stored locally under:

```text
~/.llm-gateway-desktop/
├── llm-gateway.db
├── settings.json
├── backups/
└── logs/
```

Provider compatibility settings are ordinary public HTTP options: a custom User-Agent, custom request headers, and an optional exact model-list URL. The project does not inject proprietary client tokens, device identifiers, private prompts, or other material intended to bypass an upstream access-control policy.

The listener defaults to loopback only. Keep it on `127.0.0.1` unless remote access is intentionally secured. Prompt bodies are not intended to be logged by default, but logs and database backups should still be treated as sensitive. See [SECURITY.md](SECURITY.md).

## Local development

Requirements:

- Node.js from `.node-version`
- pnpm 10
- Rust toolchain from `rust-toolchain.toml`
- Tauri 2 platform prerequisites

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test:renderer
pnpm tauri dev
```

Run the Python mock through an in-memory Rust gateway with ephemeral loopback
ports, including Chat tool calls in JSON and SSE:

```bash
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib --features test-hooks python_mock_smoke_over_real_gateway -- --nocapture
```

To configure the desktop manually, start just the mock upstream:

```bash
python tools/mock_upstream.py
```

The desktop-independent completion rules can be tested with
`cargo test --locked --manifest-path crates/gateway-core/Cargo.toml`.
See the [refactoring plan](docs/REFACTOR_PLAN.md) and
[validation status](docs/DEVELOPMENT_STATUS.md) for the current scope.

After configuring a route to the mock server, run:

```bash
python tools/smoke_test.py \
  --base-url http://127.0.0.1:10888 \
  --api-key local-sk-REPLACE_ME \
  --model best-code
```

## Building and releasing

The workflow at `.github/workflows/build-release.yml` validates the source and builds:

- Windows x64: NSIS and MSI
- Linux x64: AppImage and Debian package
- macOS Apple Silicon: app and DMG
- macOS Intel: app and DMG

A manual workflow run uploads build artifacts. Pushing a tag such as `v0.1.0` also creates a draft GitHub Release. See [docs/GITHUB_ACTIONS_BUILD.md](docs/GITHUB_ACTIONS_BUILD.md). A complete public-repository checklist is in [docs/PUBLISH_GITHUB.md](docs/PUBLISH_GITHUB.md). Provider compatibility and model discovery are documented in [docs/UPSTREAM_COMPATIBILITY.md](docs/UPSTREAM_COMPATIBILITY.md).

## Project structure

The current architecture and implementation status were reviewed on 2026-09-20. See [Architecture](docs/ARCHITECTURE.md), [Development status](docs/DEVELOPMENT_STATUS.md), the [CPA/sub2api kernel comparison](docs/KERNEL_COMPARISON.md), and [remaining feature gaps](docs/FEATURE_GAPS.md). The product targets a local single-user gateway; multi-user administration and commercial billing are outside its scope.

- `src/` — React desktop interface
- `src-tauri/src/gateway.rs` — gateway configuration and route materialization
- `src-tauri/src/gateway_chat.rs` — OpenAI Chat compatibility bridge
- `src-tauri/src/gateway_runtime.rs` — standalone listener lifecycle, separate from CLI configuration takeover
- `src-tauri/src/gateway/protocol_tests.rs` — real-HTTP protocol matrix and failover regression tests
- `src-tauri/src/proxy/` — protocol translation, streaming, forwarding, and failover
- `tools/` — mock upstream and smoke tests

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before submitting large changes.

## License

MIT. Third-party source attribution, copyright notices and permission text are consolidated in [LICENSE](LICENSE).
## Windows portable package

Release builds include a Windows x64 portable ZIP in addition to NSIS and MSI installers.
Extract the entire folder and run `LLM Gateway Desktop.exe`. The included
`portable.flag` enables portable mode, so application-owned data is written to
`data/` beside the executable. Keep the folder writable and do not run the EXE
directly from inside the ZIP archive.

Removing `portable.flag` makes the same executable use the normal per-user data
directory on its next launch.
