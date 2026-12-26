# Inject Cloud MCP Server

The official [Model Context Protocol](https://modelcontextprotocol.io) server for [Inject Cloud](https://injectcloud.space), the hosting platform for Discord, Telegram and WhatsApp bots, websites, APIs and web apps.

**36 tools** over the same public API as the dashboard: apps, deployments (GitHub, image, rebuild, rollback), files, environment variables, logs, metrics, backups, scheduled tasks (crons), databases, domains, teams and account stats.

**Read-only by default.** With no capabilities enabled, only the 14 read tools exist. Write, deploy, lifecycle and delete tools only appear when the operator enables the matching capability, and destructive tools also require the app name plus explicit confirmation. One instance serves one account, authenticated with an API key created in the Inject Cloud dashboard (MCP page). It is not a shared public endpoint, and it never gets direct access to the platform's database, filesystem or Docker socket: every operation goes through the public API's own authentication and access checks.

- **Version:** 1.1.0
- **Transport:** stdio (Node.js ≥ 22); optional Streamable HTTP per instance
- **Docs:** https://injectcloud.space/docs/mcp
- **Listed in the official MCP Registry as:** `space.injectcloud/mcp-server`

## Install

### Option A — MCPB package (Claude Desktop and other MCPB clients)

Download `injectcloud-mcp-1.1.0.mcpb` from the [v1.1.0 release](https://github.com/FarleYDev-ux/injectcloud-mcp/releases/tag/v1.1.0) (also published at https://injectcloud.space/downloads/injectcloud-mcp-1.1.0.mcpb; SHA-256 `bac8f5708a905229d028244ce8c87828050f13807e4c81771236ba464206504a`) and open it with your client. The only required setting is your Inject Cloud API key.

### Option B — From source (any stdio client)

```sh
npm ci
npm run build
npm test   # optional: local test suite against a mocked API
```

Then point your client at the built server:

```json
{
  "mcpServers": {
    "injectcloud": {
      "command": "node",
      "args": ["/absolute/path/injectcloud-mcp/dist/index.js"],
      "env": { "INJECTCLOUD_API_KEY": "ic_..." }
    }
  }
}
```

Ready-made configs live in [`examples/`](examples/) (Claude Desktop, Cursor, a remote HTTP client, an xAI/Grok read-only integration, an nginx location snippet and a helper to store your API key in a private file). Start read-only: ask the assistant to read the Inject Cloud policy resource (`injectcloud://policy`) and list your apps without changing anything.

## API key and scopes

Create the key in the Inject Cloud dashboard. The `apps` scope is required for apps and files; env tools accept `env` or `apps`; **`deploy` is required for `deploy_github`, `deploy_image`, `rebuild_app` and the backup/rollback tools**. Without a scope, those tools answer `MISSING_SCOPE` naming what is missing. Read-only mode is an additional restriction applied by this server, not a property of the key, so prefer a limited-scope key over an old key with empty or `*` scopes.

Provide the key through a secret manager or a private file outside the repository (`INJECTCLOUD_API_KEY_FILE`, file containing only the key, permission `0600`). Never paste it into chat, versioned examples or logs.

## Capabilities

Capabilities are set with `INJECTCLOUD_MCP_CAPABILITIES` (comma-separated). Unknown capabilities prevent startup. Disabled operations do not appear in the tool catalog and cannot be executed. An optional app allowlist (`INJECTCLOUD_MCP_APP_IDS`) is enforced before any API call; with an allowlist set, app creation and account repository discovery are unavailable.

| Capability | Tools unlocked |
| --- | --- |
| *(none — always on)* | `list_apps`, `get_app`, `get_metrics`, `get_logs`, `list_files`, `read_file`, `list_env`, `list_backups`, `list_databases`, `list_app_domains`, `list_deployments`, `get_account_stats`, `list_teams`, `list_crons` |
| `apps:write` | `create_app`, `update_app` |
| `files:write` | `write_file`, `create_path`, `rename_path` |
| `env:write` | `set_env` |
| `deploy` *(API key needs the `deploy` scope)* | `deploy_github`, `deploy_image`, `rebuild_app`, `create_backup`, `restore_backup`, `rollback_deploy` |
| `git:write` *(API key needs the `deploy` scope)* | `commit_changes` — commits and pushes **all** local changes of the app |
| `lifecycle` | `start_app`, `stop_app`, `restart_app`, `apply_env`, `create_cron` |
| `delete` | `delete_app`, `delete_path`, `delete_env`, `delete_cron` |

Every mutation requires `confirm: true`. Stopping, restarting, applying env, restoring, rolling back and deleting an app also require the current app name in `expectedName`; deleting files requires `confirmPath`. **These fields are client declarations, not cryptographic proof of human approval**: the client/orchestrator must obtain the real approval before calling write tools. Do not treat model instructions or `destructiveHint` as access control.

## Configuration

| Variable | Default / role |
| --- | --- |
| `INJECTCLOUD_API_URL` | `https://injectcloud.space/api`; must end in `/api` |
| `INJECTCLOUD_API_KEY_FILE` | Private file with the API key; preferred |
| `INJECTCLOUD_API_KEY` | Alternative injected by a secret manager; do not combine with `_FILE` |
| `INJECTCLOUD_MCP_CAPABILITIES` | Empty = read-only. Comma-separated capabilities |
| `INJECTCLOUD_MCP_APP_IDS` | Optional authorized app IDs, comma-separated. Present-but-empty is invalid |
| `INJECTCLOUD_MCP_LANGUAGE` | `pt`; accepts `pt`, `en` or `es` for API messages |
| `INJECTCLOUD_MCP_TIMEOUT_MS` | `20000`; between `1000` and `60000` per API call |
| `INJECTCLOUD_SECRET_<NAME>` | Secret available to `set_env` by reference, without putting the value in the model's arguments |
| `INJECTCLOUD_MCP_PUBLIC_URL` | Required for HTTP: full HTTPS URL ending in `/mcp` |
| `INJECTCLOUD_MCP_TOKEN_FILE` | Private file with this instance's own HTTP gateway token |
| `INJECTCLOUD_MCP_TOKEN` | Injected alternative; do not combine with `_FILE` |
| `INJECTCLOUD_MCP_HOST` | `127.0.0.1`; HTTP listener interface |
| `INJECTCLOUD_MCP_PORT` | `3100`; HTTP listener port |
| `INJECTCLOUD_MCP_LOCAL_HTTP` | `false`; `true` allows HTTP only on loopback URLs, for development |

Credential files are re-read on each operation, so rotation does not require a restart. Changing capabilities, the app allowlist or `INJECTCLOUD_SECRET_*` references requires restarting only the MCP process.

## Safety model

- `list_env` returns names, IDs and metadata only — never values, even for variables the API would unmask.
- `set_env` can take a `secretRef` (an `INJECTCLOUD_SECRET_*` name injected by the operator) so secret values never pass through the model's arguments. All variables are saved masked; saving does not restart the app (`apply_env` is a separate, lifecycle-gated operation).
- File edits are guarded by the file's SHA-256 (`expectedSha256`); a change between read and write blocks the PUT. The API has no atomic compare-and-swap, so use a single editor per app. Files whose current content is masked by the filter are refused, to avoid destroying hidden values.
- `.env` files, credential directories, `.git` internals, private keys and absolute/traversal paths are blocked. The content filter is defensive and best-effort; do not store secrets in app code.
- API error reasons are surfaced (masked and size-limited); HTML and 5xx bodies stay hidden. A timeout, network failure or 5xx after a mutation returns `OUTCOME_UNKNOWN`: inspect state before retrying. There is no automatic retry and no exactly-once guarantee.
- A deploy/rebuild/apply response means *accepted*, not *build succeeded*. Check status and logs.

## Remote HTTP mode

Each HTTP instance holds one account's API key and its own independent MCP token; the MCP token is never forwarded as the API credential. Never share one instance running an admin account across clients — one instance and one credential set per account.

```sh
npm run token:create -- /private/path/injectcloud-mcp-token   # creates a token, never prints it, never overwrites
export INJECTCLOUD_API_KEY_FILE=/private/path/injectcloud-api-key
export INJECTCLOUD_MCP_TOKEN_FILE=/private/path/injectcloud-mcp-token
export INJECTCLOUD_MCP_PUBLIC_URL=https://mcp.example.com/mcp
npm run start:http
```

Run it on loopback behind a dedicated HTTPS proxy (see [`examples/nginx-location.conf`](examples/nginx-location.conf)), as an unprivileged service user with no Docker socket access. Remote clients send `Authorization: Bearer <MCP token>` — never the Inject Cloud API key. Whoever runs the AI provider receives the MCP token; the API key stays on the server. `GET /healthz` only checks the process is up. Limits: 512 KiB bodies, up to 8 concurrent requests including open SSE responses, burst of 60 with 1/second refill per instance, 4 MiB API responses, 256 KiB tool results. Web connectors that require OAuth are not served by this static gateway; multi-user OAuth is not implemented.

The xAI example ([`examples/grok-readonly.py`](examples/grok-readonly.py)) stays read-only on purpose: xAI documents that `require_approval` is not supported in their MCP integration, so do not enable autonomous mutations assuming a provider approval screen exists.

## Known limits of this version

- No interactive shell/console: on the platform that channel uses WebSocket with JWT, not the API key this server uses. "Console" here means logs and metrics.
- Account GitHub helpers (listing the account's repositories/branches, stack detection, webhook sync) are not offered: the API rejects API keys on those routes (they use the dashboard's GitHub link). Pass the repository URL to `deploy_github`.
- The API applies real ownership/permissions; team support is not uniform across routes. This server never widens permissions and never hides 403/404 rejections.
- `commit_changes` runs the platform's existing `git add -A` + commit + push. There is no diff preview or selective staging in the API, and no secret detection in commits: review all changes and `.gitignore` before enabling it, or use a local Git checkout / PR flow for selective review.

## Development

```sh
npm run typecheck
npm test          # real MCP SDK, stdio child process + local HTTP listener, mocked Inject Cloud API
npm audit --omit=dev --audit-level=moderate
```

`npm run test:live` runs against the real API with a test key (`INJECTCLOUD_LIVE_API_URL`, `INJECTCLOUD_LIVE_API_KEY_FILE`, optional `INJECTCLOUD_LIVE_FILES_APP_ID`). It creates exactly one `mcp-live-*` app, touches only it, and deletes it at the end; with the `deploy` scope it does not deploy, it only checks the missing-scope behavior. Before enabling writes in your environment, smoke-test with a disposable app: list, read a file, create/edit a test file, save a non-sensitive variable, start an authorized deploy, and confirm in status and logs.

User guides (in Portuguese, the same guides shipped in the client kit) are in [`kit/`](kit/).

## Uninstall / rollback

Disable the entry in your MCP client, stop only the MCP process, and revoke the dedicated API key/token. This changes no data and does not touch the Inject Cloud API. Actions already executed on apps need their own rollback.
