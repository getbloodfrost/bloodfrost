# Bloodfrost command line

Run `tools/bloodfrostctl.py` from the checkout with Python 3.10 or later. This optional client uses the Python standard library. The gateway runs independently. Use `--help` on any command to inspect its arguments.

## Select a gateway

Use the origin of your own gateway. The example assumes a listener on port 8081.

```sh
tools/bloodfrostctl.py context add dev http://127.0.0.1:8081
tools/bloodfrostctl.py context list
tools/bloodfrostctl.py context use dev
export BLOODFROST_URL=http://127.0.0.1:8081
tools/bloodfrostctl.py --context dev models list
```

The first context becomes active. `--context NAME` chooses another saved origin for one invocation. `context remove NAME` deletes the entry. Names and origins live in `$XDG_CONFIG_HOME/bloodfrost/contexts.json` or `~/.config/bloodfrost/contexts.json`. The client never saves passwords, sessions or virtual keys there.

**Set `BLOODFROST_URL` whenever you supply a password or virtual key through the environment.** It must match the selected origin, including any explicit port. This prevents a context switch from sending an existing environment credential to another gateway. With no selected context, this variable also works on its own. Clear old credentials before setting a different origin.

HTTPS uses the platform trust store with hostname verification. HTTP is allowed only on `127.0.0.1`, `[::1]` and `localhost`. Use an origin without credentials, path, query or fragment. Connections are direct and the client never follows redirects. The socket timeout is 120 seconds of inactivity.

## Dashboard

Set your account email. The client prompts privately for the password on each dashboard invocation, or reads `BLOODFROST_PASSWORD` injected by your secret manager. Each invocation signs in, performs its operation and attempts logout even if the operation fails. It never writes a session token to disk. A logout warning means the gateway could still hold an active session until expiry.

```sh
export BLOODFROST_EMAIL=operator@example.test
tools/bloodfrostctl.py customers list
tools/bloodfrostctl.py teams list
tools/bloodfrostctl.py providers
tools/bloodfrostctl.py logs -q limit=10
tools/bloodfrostctl.py analytics -q window=7d -q group_by=model
```

A **customer** is a root team with `parent_team_id` equal to zero. `customers list` shows the visible roots, including standalone teams. `teams list` includes visible child teams. Use the actual IDs printed by your gateway in place of the sample IDs.

```sh
printf '%s' '{"name":"Acme","allowed_models":["chat"]}' | tools/bloodfrostctl.py customers create
printf '%s' '{"name":"Sales","parent_team_id":7,"allowed_models":["chat"]}' | tools/bloodfrostctl.py teams create
printf '%s' '{"default_key_rpm_limit":20}' | tools/bloodfrostctl.py teams update 8
tools/bloodfrostctl.py keys list
```

| Command | Operation |
| --- | --- |
| `teams` or `customers` followed by `list`, `create`, `update ID`, `delete ID` | Read, create, patch or delete a team. Create and update read one JSON object from standard input. |
| `keys list`, `keys create`, `keys update ID`, `keys rotate ID`, `keys revoke ID` | Manage virtual keys. Use JSON such as `{"team_id":8,"name":"sales-chat"}` on standard input for creation. |
| `providers`, `providers health`, `providers models NAME` | List providers, run a health check or discover model IDs for one configured upstream. |
| `logs [ID]`, `analytics` | Inspect an individual log entry, filter logs or query analytics. Repeat `-q FIELD=VALUE` for additional filters. |

Key creation and rotation print the newly issued secret **once** in the JSON response. Capture that response privately and keep it out of shell tracing, CI logs and files. Mutations run immediately using the caller's existing gateway permissions.

## Inference

Have your secret manager supply `BLOODFROST_VIRTUAL_KEY` for authenticated inference. The client sends that key only for proxy commands. Leave it unset for a stateless gateway. Dashboard credentials are never used as inference credentials.

```sh
tools/bloodfrostctl.py models list
tools/bloodfrostctl.py quota
printf '%s' 'Hello' | tools/bloodfrostctl.py chat chat --stream
printf '%s' '{"model":"chat","messages":[{"role":"user","content":"Hello"}]}' |
  tools/bloodfrostctl.py infer /v1/chat/completions
```

`quota` requires a virtual key and returns [its current usage](limits.md#check-your-own-key) without opening a management session.

`chat MODEL` reads a single user prompt from standard input. `infer PATH` reads a JSON object for a `/v1/` endpoint. `--stream` sets the request's `stream` flag. Both commands write the gateway response bytes as they arrive, preserving SSE framing and binary bodies. Keep binary responses out of interactive terminals.

## Team prompts

`prompts list` shows visible prompts. Use `prompts get ID` to see the saved versions and the current `deployment_revision`. The following example assumes the new prompt was assigned ID 42. A deployment has its own revision counter, so an editor can append drafts without replacing the live version.

```sh
printf '%s' '{"team_id":8,"name":"Summary","content":"Summarize {{ticket}}."}' | tools/bloodfrostctl.py prompts create
tools/bloodfrostctl.py prompts get 42
tools/bloodfrostctl.py prompts deploy 42 1 --revision 0
printf '%s' '{"model":"chat","variables":{"ticket":"My order arrived twice."}}' |
  tools/bloodfrostctl.py prompts run 42 --stream
printf '%s' '{"base_version":1,"content":"Summarize and prioritize {{ticket}}."}' |
  tools/bloodfrostctl.py prompts append 42
tools/bloodfrostctl.py prompts deploy 42 2 --revision 1
tools/bloodfrostctl.py prompts stop 42 --revision 2
```

Only `prompts run` uses the team's virtual key. Other prompt commands use a management session. To roll back, deploy an earlier version with the current revision. `prompts delete ID` permanently removes an offline prompt and all saved versions. See [prompt deployment](prompts.md) for permissions and template limits.

## API discovery and requests

```sh
tools/bloodfrostctl.py api list
tools/bloodfrostctl.py api describe '/api/teams/{id}'
tools/bloodfrostctl.py api request GET /api/governance/usage
tools/bloodfrostctl.py api request GET /api/governance/logs -q limit=5
```

Discovery reads the checkout's [OpenAPI document](openapi.json) offline. Use literal template paths for discovery and concrete IDs for live requests. `api request` uses a dashboard session and accepts only simple same-origin `/api/` paths. Its authentication routes are limited to `/api/auth/me` and `/api/auth/status`. Pass non-secret filters separately with `-q`. POST, PATCH and PUT read a JSON object from standard input, including `{}` when the endpoint accepts an empty object. GET and DELETE omit the body. Responses are written directly to standard output. Failed calls return a nonzero exit code and report HTTP status without dumping credentials or server error bodies.

## Local verification

Run `python3 scripts/test_ctl.py --binary /path/to/bloodfrost` against a release build. The test starts an isolated gateway and a loopback mock upstream, verifies session cleanup and checks that the first SSE event arrives before the upstream finishes.
