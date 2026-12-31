# Discover upstream models

Open **Providers → Discover models** as a global administrator, select an upstream and choose **List models**. The gateway makes one request with the upstream's configured credential. For credential pools, discovery uses the first credential. You can search and copy model IDs. **Routed** means a default or conditional target already uses that exact ID on that upstream. It does not imply access for a particular team.

Discovery is read-only. To serve a new model, add a target to the gateway configuration, validate it with `bloodfrost --validate-config gateway.json`, restart with the updated file and review the public route's grants and prices. Discovery never changes `GET /v1/models`, routing, prices, limits or team permissions. Results are temporary and no catalog is persisted.

## Management API

Send `POST /api/providers/models` to a gateway running with state. Authenticate with an administrator session. Cookie clients must use the same origin and send `X-Bloodfrost-CSRF: 1`. A virtual key cannot call this endpoint.

```json
{"upstream":"local"}
```

The request must name one configured upstream. It cannot provide an address, path, credential or extra parameters. An HTTP 200 response contains only the upstream name, unique IDs in provider order and a flag indicating that more results may be available.

```json
{"upstream":"local","models":["vendor/chat","embed"],"has_more":false}
```

The gateway sends an HTTP GET for the provider's `/v1/models` path using its configured base path, version and authentication headers. For example, a base ending in `/proxy/v1` yields `/proxy/v1/models`. The provider must implement model listing there with a JSON `data` array of objects containing string IDs. Inference-only URLs, deployment-specific paths and accounts without list permissions may still serve inference when discovery fails.

Only the first response is read. A provider's `has_more` or `next_page_token` can indicate another page. The gateway returns up to 1,024 unique IDs, each at most 512 UTF-8 bytes. The downstream request accepts at most 64 KiB of JSON. The upstream response body is capped at 2 MiB and the total wire response at 2 MiB plus 64 KiB. Network I/O has a three-second deadline. Synchronous host resolution can take longer. Redirects are never followed.

| Status | Meaning |
| --- | --- |
| 400 | Choose an existing upstream and send only its name. |
| 401 / 403 | Sign in as a global administrator and check the request origin. |
| 409 | The configured credential is missing. Set the environment variable and restart the gateway. |
| 502 | The endpoint was unreachable, too slow or returned an error, oversized body or unsupported catalog. Check the upstream configuration and model-list permission. |
