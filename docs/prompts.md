# Team prompt library

In stateful mode, save reusable prompt text with its complete revision history. The library stores text exactly as entered, including spaces, line breaks and placeholders. Use **Try variables** in the Playground to preview substitutions locally. Blank preview fields preserve their braces. Loading a preview copies the text into the message editor without sending it or modifying the saved version. Applications can run a published version with variables through a separate endpoint.

## Access and storage

Team members can read their team's prompts. Team admins can create prompts, append revisions, manage deployments and delete prompts for that team. Global admins can do the same for every team. Parent teams do not inherit visibility. Removing a member revokes access on their next request.

Use a management session. Virtual keys can invoke a published version from their own team. They cannot browse the library or read drafts. Browser mutations follow the same origin and CSRF checks as other console changes. Responses containing prompt text use `Cache-Control: no-store`.

All versions persist in gateway state alongside teams and keys, including when zero-log mode is enabled. Saving to the library is an explicit action and does not depend on inference logging. Protect state files, databases and their backups accordingly. Audit events use `prompt.create`, `prompt.version`, `prompt.deploy` and `prompt.delete` with identifiers and version numbers. They omit the prompt name and text. Deleting a prompt removes every version from active state. A team with stored prompts cannot be deleted until its prompts are removed.

## API

### List visible prompts

`GET /api/prompt-repo/prompts` returns the complete history of every prompt the caller can read. Versions are ordered from oldest to newest. Timestamps are Unix seconds.

```json
{
  "prompts": [
    {
      "id": 42,
      "team_id": 7,
      "name": "Support summary",
      "deployed_version": 0,
      "deployment_revision": 0,
      "versions": [
        {"version": 1, "content": "Summarize {{ticket}}.", "created_at": 1767225600}
      ]
    }
  ]
}
```

Use `GET /api/prompt-repo/prompts/42` for one visible prompt and `GET /api/prompt-repo/prompts/42/versions` for its versions array inside a `versions` object.

### Create a prompt

`POST /api/prompt-repo/prompts` accepts a team ID, name and initial text.

```json
{"team_id": 7, "name": "Support summary", "content": "Summarize {{ticket}}."}
```

The response is HTTP 201 with the complete prompt object, starting at version 1. Names are trimmed, single-line and unique per team ignoring ASCII case. A duplicate returns HTTP 409 with `prompt_exists`.

### Append a revision

`POST /api/prompt-repo/prompts/42/versions` requires the latest version number that the editor saw.

```json
{"base_version": 1, "content": "Summarize {{ticket}} and list open questions."}
```

The response is HTTP 201 with the updated prompt and all versions. A stale base returns HTTP 409 with `version_conflict`. Reload and compare the latest text with the local draft before retrying. To restore an earlier revision, append a copy of that revision using the current base version.

### Publish, roll back and stop

In Playground, open **Prompt library**, select the version and confirm **Deploy version**. Every active virtual key for that team can now run this version within its usual model grants and limits. Treat the prompt as visible to those callers and the configured upstream. Keep secrets out of the text. Saving a later draft leaves the live version in place. Select an earlier version to roll back. Choose **Stop deployment** before deleting a prompt.

To publish by API, send `PUT /api/prompt-repo/prompts/42/deployment` with the current `deployment_revision` as `base_revision` and the desired version. The first deployment uses this body.

```json
{"base_revision": 0, "version": 1}
```

The response includes the updated prompt. Each change increments `deployment_revision`. A stale revision yields HTTP 409. Set `version` to zero with the latest revision to stop serving the prompt. Active requests may finish.

### Invoke a deployment

With the example above, a team virtual key can call `POST /v1/prompts/42/chat/completions` using this JSON.

```json
{"model":"chat","variables":{"ticket":"The order arrived twice."},"max_tokens":150}
```

The gateway sends one user message containing the rendered text. The model is a public gateway name. Additional `messages` and unknown fields are rejected. Normal Chat Completions routing, streaming, accounting and provider behavior apply to the rendered request. The input body limit is 256 KiB. Inference logs record the Chat Completions path.

| Optional field | Accepted input |
| --- | --- |
| `temperature`, `top_p` | Numbers |
| `max_tokens` or `max_completion_tokens` | One unsigned integer limit. Both fields together return HTTP 400. |
| `stream` | Boolean |
| `reasoning_effort`, `user` | Strings |
| `response_format` | JSON object |
| `stop` | One string or an array of one to four strings |

The selected model and provider determine which generation options and values are supported. Both token limit fields count toward admission estimates. Use an opaque identifier for `user` because the provider can receive that value.

Use up to 32 distinct `{{name}}` variables. Names contain 1–64 ASCII letters, digits or underscores. Supply exactly those names as string properties in `variables`. An unclosed opening delimiter or invalid variable name blocks publication. Substitution runs once, so a value containing braces stays literal. The rendered message must be nonblank and fit in 64 KiB of UTF-8. Invalid input returns HTTP 400. Unknown, unpublished and other teams' deployments return HTTP 404. The endpoint requires native virtual-key admission. Plugin-authenticated identities cannot replace the key.

### Delete a prompt

`DELETE /api/prompt-repo/prompts/42` returns HTTP 409 while a version is live. Otherwise it removes the entire prompt and returns HTTP 200 with `{"ok":true}`. Prompt IDs outside the caller's visible teams return HTTP 404. Read-only members receive HTTP 403 when editing visible prompts.

## Limits

| Resource | Limit |
| --- | ---: |
| Trimmed name | 128 UTF-8 bytes |
| Nonblank text per version | 65,536 UTF-8 bytes |
| Versions per prompt | 64 |
| Prompts per team | 64 |
| Prompts per gateway | 256 |
| Total text per team across all versions | 1 MiB |
| Total text per gateway across all versions | 4 MiB |

Invalid text or names return HTTP 400. Exceeding a history or library cap returns HTTP 409 with `version_limit` or `prompt_capacity`. Existing history stays intact.
