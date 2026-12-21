# InferMesh
A Node.js gateway for text generation with streaming, provider failover and shared tenant budgets. Run it locally without an API key, or connect trusted OpenAI-compatible HTTP endpoints.

**Start here** · [Connect Groq and Gemini](deploy/aws/README.md#1-local-providers) · [Deploy a private AWS demo](deploy/aws/README.md#2-mumbai-demo) · [Test report](TESTING.md)

## Dashboard snapshots

The gateway exported these two views from the same 48-request local simulation. Use **Save traffic view** and **Save failover view** in Request history, or run `npm run capture` to reproduce the experiment.

![Gateway traffic with 48 completed requests and 9 cache hits](docs/screenshots/traffic.svg)

![Request inspector showing Atlas failure and Birch success](docs/screenshots/failover.svg)

[Browser capture workflow and output directory](docs/screenshots/README.md)

## A 60-second demo

Send a prompt, pause Atlas and send again. Click the new request ID to see the failed attempt and the fallback to Birch. Resume Atlas, enable caching, then repeat a request. Compare the replica, latency and routing units on each row. Use Compare to estimate a thousand healthy requests without making any upstream calls.

## Architecture

```mermaid
flowchart TD
  Client --> NGINX
  NGINX --> East[Gateway east]
  NGINX --> West[Gateway west]
  East & West --> C[Shared coordinator]
  C --> DB[(SQLite WAL)]
  DB --> O[Usage outbox]
  O --> D[Daily summaries]
  East & West --> P[Eligible providers]
  East & West --> E[Optional embeddings]
```

Default mode runs two workers sharing a database on one host. The [Compose profile](deploy/README.md) runs two gateway services behind NGINX and a dedicated coordinator. The coordinator owns its database exclusively. No SQLite file is mounted across hosts.

| Capability | Verification |
| --- | --- |
| Cross-replica quota, cache, budget and failure behavior | Two local gateway processes and one HTTP coordinator |
| Provider authentication, 429 fallback and SSE | Local upstream HTTP fixture |
| Semantic matches and tenant boundaries | Controlled vectors from a local embedding fixture |
| Dashboard | JavaScript syntax checked, browser test included in CI |
| Compose, Prometheus and Kubernetes | YAML parsed, runtime validation pending |
| Hosted models and AWS | Offline packaging checks only, no paid calls or provisioning |


## Start locally
Install Node.js 24. From the extracted folder run `npm start` and open http://localhost:8080. No dependencies or credentials are needed in simulation. On Windows you can also double-click start.cmd. Stop with Ctrl+C.

1. Send a question. Auto selects Atlas. Replies are simulated echoes.
2. Pause Atlas. Send again with Cache unchecked. Inspect the route through Birch. Three failed attempts open the circuit for 15 seconds. Resume resets it.
3. Enable Cache and submit twice. The repeat skips upstream work. Switch to second-key and Connect to see a separate tenant. Return to demo-key for fault controls.
4. Select Stream to see incremental delivery. No retries after response headers.
5. Run `npm test` and `npm run bench` with ports 18182, 18183 and 18300–18307 and 18410–18411 free. Both launch their own simulation servers.
6. Optional Docker build: `docker build -t infermesh .` then `docker run --rm -p 127.0.0.1:8080:8080 infermesh`.

## Contract
POST /v1/chat/completions with Authorization: Bearer demo-key and JSON
```json
{"model":"auto","messages":[{"role":"user","content":"Hello"}],"stream":false,"cache":false}
```
Text chat subset only. Choose fast, economy, auto or a configured provider name. GET /v1/models, /stats and /metrics use the same credentials. /health and /ready report liveness and coordinator readiness respectively. Demo-only POST /fault accepts name and down. Stats show the latest 100 admitted requests. Rejected credentials and excess requests are excluded.

## External inference
Set environment variables before startup. Use a separate DB path for live traffic. Example for a local OpenAI-compatible server in PowerShell:
```powershell
$env:DB='live.db'
$env:API_KEYS='{"replace-with-long-random-key":"my-team"}'
$env:UPSTREAMS='[{"name":"Local","url":"http://127.0.0.1:11434/v1/chat/completions","model":"your-installed-model","ms":500,"price":1}]'
npm start
```
Enter your gateway key in the dashboard. For hosted HTTPS endpoints add keyEnv pointing to the environment variable holding each provider credential. Only configure trusted endpoints approved for the same prompts. Requests may incur charges and failover can duplicate upstream work. Live calls cap output at 512 tokens. No provider credentials belong in Git.

## Policies and credentials

- Set RPM on the coordinator (or standalone gateway) for a rolling 60-second limit per tenant. Default 120. Rejected admission returns 429.
- Set DAILY_UNITS to a JSON object such as `{"sandbox":1000,"studio":200}`. A routing unit is a configured provider weight, not a currency. Each attempt consumes its weight even on failure. Cache hits consume a request slot but zero units. Limits reset at UTC midnight. Omitted tenants have no daily cap.
- To issue keys, set a private ADMIN_TOKEN and POST to /admin/keys with the admin bearer token and `{"tenant":"team","days":30}`. Save the returned key securely. Only its digest persists. Revoke via the same endpoint with `{"revoke":"returned-digest"}`. Static API_KEYS require a configuration change and restart. Use a separate database for each environment.
- POST /compare with `{"count":1000}` returns estimates for healthy first choices. Fast ranks by configured milliseconds, economy by weight, auto by milliseconds plus 20 times the weight. A named provider disables fallback.
- Exact caching requires `"cache":true`. For an optional public FAQ workload, configure EMBED_URL, EMBED_MODEL and optional EMBED_KEY for a trusted embeddings API. Set `"cache":"semantic"` on a single non-streamed user message. The gateway sends text to the embedding service on exact misses. It compares up to 100 recent vectors with a cosine threshold of 0.985. Missing embeddings degrade to exact caching. Evaluate the threshold on your own examples before relying on it. Avoid private, time-sensitive or high-stakes queries.

## Reproducible measurements

Two local runs of the coordinator-capable code in standalone mode on Node 24.24.0. Each case sent 500 identical requests across 20 clients to a simulated provider with 65 ms configured delay. Each run started with a new database. The cache case includes cold misses.

| Run | Uncached req/s | Cached req/s | Uncached p95 | Cached p95 |
| --- | ---: | ---: | ---: | ---: |
| 1 | 175 | 417 | 215.88 ms | 193.98 ms |
| 2 | 154 | 356 | 229.86 ms | 220.27 ms |

Run `npm run bench` to repeat. Results include local scheduling, HTTP, admission and database overhead. They do not establish sustained capacity, production latency or hosted model performance.

## Engineering notes

See [system design](DESIGN.md) for concurrency guarantees, failure cases and scaling limits. See [operations](deploy/README.md) for local cluster setup and teardown. This is a portfolio implementation. It has no public signup, monetary billing, learned router, multi-region replication or managed cloud deployment.
