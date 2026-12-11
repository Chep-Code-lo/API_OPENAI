# Migration and rollback

Existing ChatGPT accounts, keys, routing modes and .env continue unchanged. No
client fork or machine-wide Codex config modification is required. Native mode
is opt-in through a newly created API provider/account; old keys stay on App Server.

For the GPT-6.2 model discovery fix, use `CODEX_BIN_PATH=bundled`. This selects
the official repository-pinned Codex 0.166.0 instead of an older global binary.
Existing explicit paths and `CODEX_BIN_PATH=codex` still work, but the selected
binary must return the desired models for the signed-in account. Restart Gateway
and run Test Connection to refresh its cached list. Do not manually add fake
model entries. From the repository, `pnpm exec codex --version` checks the pinned
client without modifying your global Codex/VS Code installation.

## Use native mode

1. Sign into the Gateway console. Open **Native Providers** (`/providers`).
2. Supply an official upstream API key and approved API Base URL, normally
   `https://api.openai.com/v1`. ChatGPT subscription login is a separate auth
   method and is not automatically an API credential.
3. Optionally set a relative Codex catalog path only if upstream documents and
   provides a native catalog. Leave empty for the standard OpenAI API.
4. Open **API Keys**, select the new API account, create a Gateway key or grant it
   to an existing key. Keep existing live sessions on their original account.
5. Select a model available to that upstream account. **Load models** discovers
   native IDs without assuming their capabilities. Configure Codex:

```toml
model_provider = "nexus"
model = "<MODEL_YOU_HAVE_VERIFIED>"

[model_providers.nexus]
name = "Nexus Gateway"
base_url = "http://localhost:4000/v1"
wire_api = "responses"
env_key = "NEXUS_API_KEY"
requires_openai_auth = false
supports_websockets = false
# Optional, only for a provider exposing a verified native catalog:
# model_catalog_url = "https://your-domain/v1/codex/models"
```

```powershell
$env:NEXUS_API_KEY = '<GATEWAY_KEY>'
codex
# Restart VS Code from this environment if using the extension:
code .
```

After validating upstream WebSocket, set `supports_websockets = true` for that
provider. Keep HTTP for legacy App Server accounts. Configure web search only
after checking provider/model support; native requests pass tools through. Keep
the user's normal sandbox and approval policy.

MCP stays separate. Open `/mcp-management`, issue a suitably scoped token and
append the displayed MCP block to the existing config. It does not replace
`model_provider` and cannot return upstream credentials.

## Server configuration

New optional defaults:

```dotenv
NATIVE_ALLOWED_ORIGINS=https://api.openai.com
NATIVE_REQUEST_TIMEOUT_MS=300000
NATIVE_BODY_LIMIT_BYTES=32000000
```

The allowlist contains exact origins, not arbitrary user URLs. HTTPS is required
outside NODE_ENV=test. Provider credentials are entered in the console, not
stored in a committed config. Configure APP_URL/API_URL/CORS for the real HTTPS
domain before remote use. Nginx now relays `/v1/` WebSocket Upgrade, allows 32 MB
and disables SSE buffering; `/mcp` routes to API while `/mcp-management` is UI.
Root `pnpm build` now loads the root .env and passes its NEXT_PUBLIC_API_URL to
the frontend build, with NODE_ENV=production for build processes. This avoids
shipping localhost as the API endpoint when building a configured server.

## Safe upgrade

Use the isolated staging environment and regression commands in TEST_RESULTS.md.
Take a custom-format pg_dump and source/lock backup first. Wait for active turns,
jobs and provider connections to finish before restarting services. Windows
Prisma generation requires stopping processes holding its query-engine DLL.

Install the frozen lockfile, generate Prisma, deploy additive migrations, build
packages/API/web and restart. Migrations add NativeProvider/NativeSession, cascade
relations and optional catalog path; old schema fields and credentials remain.
Check `/ready`, console pages and authenticated provider/MCP smoke behavior.

## Rollback

Stop Gateway processes, restore the source/config/lock files from the pre-upgrade
backup, remove only new files listed in the promotion manifest, reinstall the
previous frozen lock and regenerate/build. Restart with the existing .env and
workspaces. The additive native tables can remain unused by old code.

For a full database rollback, stop writes and restore database.dump into a
separate database first. Verify it, then point the service at that restored DB.
A restore discards writes after the backup; do not automatically overwrite the
active DB. Do not remove existing account auth homes or rotate the encryption
master key during code rollback. Backups/manifests are stored under `backups/`.
