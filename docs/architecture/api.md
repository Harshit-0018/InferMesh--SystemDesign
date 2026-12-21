# HTTP API and request flows

[Overview](../../README.md) · [Architecture atlas](README.md) · [Handler source](../../server.js)

![API map by permission](api.svg)

Use Node 24 and run `npm start` from the repository root. Examples use only the local simulation. In Windows PowerShell, use the native example below or run the cURL examples in Git Bash.

## Endpoint map

| Method | Route | Access | Effect |
| --- | --- | --- | --- |
| GET | `/` | Public | Dashboard HTML |
| GET | `/health` | Public | Worker PID and simulation or live mode |
| GET | `/ready` | Public | State read check. Returns 503 on coordinator failure |
| GET | `/v1/models` | Tenant | List policies and configured provider aliases |
| POST | `/v1/chat/completions` | Tenant | Text messages to JSON or a server-sent event stream |
| POST | `/compare` | Tenant | Estimate first-choice weights for 1–1,000,000 calls without inference |
| GET | `/stats` | Tenant | Latest 100 admissions, current budget, provider health and up to seven daily summaries |
| GET | `/metrics` | Tenant | Prometheus text grouped by status, including pending status 0 |
| GET | `/traffic.svg` | Tenant | Download latency and cache overview |
| GET | `/failover.svg` | Tenant | Latest successful multi-attempt trace, when present |
| POST | `/fault` | Simulation tenant sandbox | Pause or resume a named provider across replicas |
| POST | `/admin/keys` | Admin token | Issue or revoke a tenant credential |

HTTP clients send `Authorization: Bearer <gateway-key>`. The gateway sends the configured upstream credential to the selected provider. Never use the admin token as a dashboard key. Simulation keys are public and unsuitable for internet exposure.

## Send a request

```powershell
$base = "http://127.0.0.1:8080"
$headers = @{ Authorization = "Bearer demo-key" }
$payload = @{
  model = "auto"
  messages = @(@{ role = "user"; content = "Explain load balancing." })
  cache = $true
} | ConvertTo-Json -Depth 4
Invoke-RestMethod "$base/v1/chat/completions" -Method Post -Headers $headers -ContentType "application/json" -Body $payload
```

```bash
base=http://127.0.0.1:8080
auth='Authorization: Bearer demo-key'
curl -i "$base/v1/chat/completions" -H "$auth" -H 'Content-Type: application/json' \
  -d '{"model":"auto","messages":[{"role":"user","content":"Explain load balancing."}],"cache":true}'
```

Repeat within 60 seconds to see `X-Cache: HIT`. Each admitted request has a fresh `X-Request-ID`. A cached body keeps its original completion ID. A fresh provider response identifies the upstream through `X-Provider`. Timing, attempt history and routing weights are available from `/stats` using the gateway request ID.

| Field | Accepted values | Behavior |
| --- | --- | --- |
| `messages` | Nonempty array of role and text content | Roles are system, user or assistant |
| `model` | auto, fast, economy or configured provider name | Omitted defaults to auto. A specific provider pins the request. |
| `stream` | Boolean | True switches to SSE. Exact caching is bypassed. |
| `cache` | false, true or "semantic" | Off by default. Semantic mode needs one user message, embeddings and no streaming. |

The handler rejects unsupported top-level fields. Its request guard counts 64,000 decoded JavaScript string units. It forwards a maximum output setting of 512 tokens in live mode. This is a subset of the OpenAI chat protocol. Tool calling, multimodal input and per-request sampling controls are outside this contract.

## Stream a response

```bash
curl -N "$base/v1/chat/completions" -H "$auth" -H 'Content-Type: application/json' \
  -d '{"model":"fast","messages":[{"role":"user","content":"Stream this reply."}],"stream":true}'
```

A successful stream ends with `data: [DONE]`. If it breaks after headers, the client can see an incomplete HTTP 200 stream. The gateway records the failure internally and does not splice a second model into the answer. Streaming token counts are unavailable.

## Reproduce failover

Start with Atlas and Birch available. The following request leaves caching disabled so a hit cannot hide the failure.

```bash
curl -sS "$base/fault" -H "$auth" -H 'Content-Type: application/json' -d '{"name":"Atlas","down":true}'
curl -i "$base/v1/chat/completions" -H "$auth" -H 'Content-Type: application/json' \
  -d '{"model":"auto","messages":[{"role":"user","content":"Test fallback."}]}'
curl -sS "$base/stats" -H "$auth"
curl -sS "$base/fault" -H "$auth" -H 'Content-Type: application/json' -d '{"name":"Atlas","down":false}'
```

The pause flag is shared provider state and persists until reset. It affects both demo tenants. A pause creates simulated failures. Three counted failures open the circuit for 15 seconds. An open circuit skips the candidate before reserving units.

## Compare routing and export a report

```bash
curl -sS "$base/compare" -H "$auth" -H 'Content-Type: application/json' -d '{"count":1000}'
curl -fsS "$base/traffic.svg" -H "$auth" -o traffic.svg
curl -fsS "$base/failover.svg" -H "$auth" -o failover.svg
```

Compare uses configured first-choice estimates. It ignores cache hits, outages and exhausted budgets. The call sends no prompts and creates no usage entries.

## Credentials

Set a private `ADMIN_TOKEN` before startup to enable issuance. Use the admin bearer token on `POST /admin/keys` with `{"tenant":"team","days":30}`. Allowed lifetimes are 1–365 days. Save the returned key securely at creation. The credential table stores the digest and expiry. Revoke with `{"revoke":"returned-digest"}`. Static keys configured in `API_KEYS` require configuration changes and restart.

## Errors and accounting

| Status | Cause | Client action |
| --- | --- | --- |
| 400 | Invalid JSON, fields, model or semantic mode | Correct the request |
| 401 / 403 | Invalid tenant credential or missing admin authority | Check the credential locally |
| 413 | Request size guard reached | Shorten the input |
| 429 | Admission window full or no candidate fits the daily budget | Inspect the error message and budget before retrying |
| 502 | Non-retryable provider rejection or broken stream recorded after headers | Check model access and stream termination |
| 503 | State unavailable or no eligible provider left | Check readiness and provider health |
| 499 in history | Client cancelled | Inspect the caller's timeout |

Rejected credentials and full-window rejections create no admission row. A daily budget rejection happens after admission and consumes a request slot. Reporting is asynchronous, so an immediate stats query can briefly show Pending.
