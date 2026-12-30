# MCP prompts and resources

Send JSON-RPC requests to `POST /mcp`. The gateway advertises tools, prompts and resources during `initialize`. Use a virtual key as the bearer token in stateful mode.

## Configure access

Add servers to the gateway configuration. Each server needs a unique effective prefix, which defaults to its name.

```json
{
  "state_dir": "./state",
  "mcp_servers": [
    {"name": "manuals", "addr": "127.0.0.1:9101", "prefix": "docs", "path": "/mcp"},
    {"name": "billing", "addr": "127.0.0.1:9102", "allowed_teams": ["name:finance"]}
  ]
}
```

In stateful mode the server's team allowlist applies to both discovery and individual calls. If the team's allowed models include MCP grants, only matching servers are available. A virtual key with a nonempty model allowlist also needs a matching grant. Use `mcp:manuals` or `mcp:docs` for the first server, or `mcp:*` for all servers the team can use.

In this example a finance key restricted to `mcp:manuals` can only discover the manuals server. Even with a valid billing URI, that key receives HTTP 403 before an upstream call. Stateless deployments expose all configured servers without these access checks.

## Discover and use entries

```json
{"jsonrpc":"2.0","id":1,"method":"prompts/list","params":{}}
{"jsonrpc":"2.0","id":2,"method":"prompts/get","params":{"name":"docs__summarize","arguments":{"topic":"setup"}}}
{"jsonrpc":"2.0","id":3,"method":"resources/list","params":{}}
{"jsonrpc":"2.0","id":4,"method":"resources/read","params":{"uri":"bloodfrost://mcp/ZG9jcw/ZG9jczovL2d1aWRl"}}
```

Send each line as a separate request. Reuse the exact name or URI from the list response.

- Prompt names use `prefix__name`. Percent signs and underscores in the prefix are escaped so the separator stays unambiguous. Prompt argument values must be strings.
- Resource URIs use `bloodfrost://mcp/<prefix>/<uri>` with each component encoded in unpadded base64url. The example maps to `docs://guide` on the `docs` server. Only the configured MCP endpoint receives the read request. The gateway wraps URIs in the returned `contents` too, preserving text, blobs and metadata.
- Tool names and calls retain their existing `prefix__name` format.

You can also pass a URI from a tool result or prompt message directly to `resources/read`. The gateway wraps `resource_link.uri` and embedded `resource.uri` values in MCP content blocks, including links to resources absent from discovery. Every read checks the caller's access to the originating server. Plain text, metadata and tool-specific `structuredContent` are left untouched.

The gateway follows upstream list cursors and returns one combined list. It skips servers that fail or lack a method. Discovery is limited to 16 pages per server, 4 MiB of combined upstream responses and 4 MiB of rewritten entries. Exceeding these aggregate or page limits returns JSON-RPC error `-32603`. Each downstream request counts once towards the key's request budget. Governance logs record the method and number of upstream attempts.

This endpoint does not support resource subscriptions, templates or list change notifications. Use `resources/list` and `prompts/list` again to refresh discovery.

## Check the release binary

```sh
python3 scripts/test_mcp_catalog.py --binary /tmp/bloodfrost
```

The check uses two loopback MCP endpoints, two teams and a restricted key. It also exercises duplicate names, cursor limits, error forwarding and the tools API.
