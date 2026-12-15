# DarkGen Studio MCP

Compare models and quote a render before you spend. Connect Codex, Claude Code, GitHub Copilot or Cursor to [DarkGen Studio](https://darkgen.ai/?utm_source=github&utm_medium=mcp&utm_campaign=studio_mcp&utm_content=client_intro) through the Model Context Protocol (MCP). DarkGen supports image generation and editing, video, music, speech and 3D assets.

**Registry name** · [`io.github.agent-n41/studio-mcp`](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.agent-n41%2Fstudio-mcp/versions/latest)

**Hosted endpoint** · `https://api.darkgen.ai/mcp`

If a client cannot find “DarkGen” by title, search for the registry name above or use the hosted endpoint with the [HTTP setup](#connect-over-streamable-http).

## First session

**Explore without a key.** [Browse image models](https://darkgen.ai/models?utm_source=github&utm_medium=mcp&utm_campaign=studio_mcp&utm_content=client_models) or [filter the public catalog in Python](https://github.com/agent-n41/dark-ai-examples/blob/main/find-models.ipynb). To request a quote from Studio, follow the steps below.

1. Create a key with only the `read` scope in [Studio keys](https://darkgen.ai/studio/keys). Keep the raw value in the private `DARKGEN_API_KEY` environment variable on the host running your client. Leave off the `Bearer` prefix.
2. Choose **one** connection below. Merge the entry into your existing settings and reload the client.
3. Try this prompt.

> List three image models, cheapest first. Show me the model IDs. Get a USD quote for one image using the first model. Stop there and do not render.

Expect a model list and an estimate. A quote does not create an asset. Rendering uses the hosted service and may incur charges.

## Connect over Streamable HTTP

The examples use the smaller `core` tool profile. Remove `?profile=core` for the full catalog. Scopes on your key determine permissions in either profile.

### Codex

Merge this table into [Codex](https://developers.openai.com/codex/mcp/) at `~/.codex/config.toml`.

```toml
[mcp_servers.darkgen]
url = "https://api.darkgen.ai/mcp?profile=core"
bearer_token_env_var = "DARKGEN_API_KEY"
```

### Claude Code

Use a project [Claude Code](https://code.claude.com/docs/en/mcp) `.mcp.json` in a trusted workspace.

```json
{
  "mcpServers": {
    "darkgen": {
      "type": "http",
      "url": "https://api.darkgen.ai/mcp?profile=core",
      "headers": {
        "Authorization": "Bearer ${DARKGEN_API_KEY}"
      }
    }
  }
}
```

### GitHub Copilot in VS Code

Use [native Copilot settings](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) in `~/.copilot/mcp-config.json` or the corresponding file under `COPILOT_HOME`. This example limits the client to model lookup and pricing.

```json
{
  "mcpServers": {
    "darkgen": {
      "type": "http",
      "url": "https://api.darkgen.ai/mcp?profile=core",
      "headers": {
        "Authorization": "Bearer ${DARKGEN_API_KEY}"
      },
      "tools": [
        "models_list",
        "pricing_quote"
      ]
    }
  }
}
```

### Cursor

Merge this into [Cursor](https://cursor.com/docs/context/mcp) at `.cursor/mcp.json`. Keep the `env:` prefix in the header reference.

```json
{
  "mcpServers": {
    "darkgen": {
      "url": "https://api.darkgen.ai/mcp?profile=core",
      "headers": {
        "Authorization": "Bearer ${env:DARKGEN_API_KEY}"
      }
    }
  }
}
```

## Connect over stdio

For a client that starts local commands, the MIT-licensed `darkgen-mcp` bridge forwards JSON-RPC requests to `https://api.darkgen.ai/mcp`. It uses Node.js with no third-party runtime dependencies. Try Node.js 24 and run `node bin/darkgen-mcp.mjs --version` from the extracted client directory.

Replace the path below with the absolute path to the script. Supply `DARKGEN_API_KEY` through the child process environment. Some desktop apps require an explicit private environment setting.

```json
{
  "mcpServers": {
    "darkgen": {
      "command": "node",
      "args": [
        "/absolute/path/to/bin/darkgen-mcp.mjs",
        "--profile",
        "core"
      ]
    }
  }
}
```

## Try two read-only requests

These are the parameters for MCP `tools/call`. Start with a low-cost model search.

```json
{
  "name": "models_list",
  "arguments": {
    "category": "image",
    "sort": "cheapest",
    "limit": 3
  }
}
```

Quote a single image with the default model. To quote a specific model, add the returned ID as `modelId` inside `arguments`.

```json
{
  "name": "pricing_quote",
  "arguments": {
    "operation": "image",
    "count": 1
  }
}
```

## Before rendering

- Review the chosen model, quantity, resolution, destination and quoted price. Confirm what files and prompts may be sent to DarkGen.
- Authorize spending explicitly. Use a separate key with the minimum required scopes and a spending limit. Refresh the quote after changes.
- If a paid request times out, check the job and balance before retrying. Where supported, reuse the same `action_id` and unchanged payload for that retry. Use a fresh ID for a new job.

## Check a session locally

Run `node tests/session-expiry.mjs` from a checkout of this repository. It starts a temporary server on your computer and uses synthetic data. No DarkGen key is needed. After an expired session, the current bridge retries `models_list` and `pricing_quote` once. The test also checks that a plain render request is never replayed on expiry.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Missing key or HTTP 401 | Confirm the client process sees the variable. Use the raw key. Restart after changing its environment. |
| Session expired | Reconnect your client. If a render was interrupted, check its job status before starting another. |
| Missing tool | Check the key's scopes and the selected profile, then reload the tools. |
| Duplicate tools | Keep a single connection for DarkGen in each client. |
| Local command fails | Verify Node.js is available to the client and the script path is absolute. Run `node bin/darkgen-mcp.mjs --help` in the extracted directory. |

Never paste a key into chat, a URL, a command line or a committed file. The bridge sends the key to its configured endpoint. Review any `DARKGEN_MCP_URL` override before starting it.

[Studio documentation](https://darkgen.ai/docs?utm_source=github&utm_medium=mcp&utm_campaign=studio_mcp&utm_content=client_docs) · [Manage keys](https://darkgen.ai/studio/keys)
