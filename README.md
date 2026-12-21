# InferMesh
Single-host, multi-process inference gateway • v0.1

## Start locally
Install Node.js 24. From the extracted folder run `npm start` and open http://localhost:8080. No dependencies or credentials are needed in simulation. On Windows you can also double-click start.cmd. Stop with Ctrl+C.

1. Send a question. Auto selects Atlas. Replies are simulated echoes.
2. Pause Atlas. Send again with Cache unchecked. Inspect the route through Birch. Three failed attempts open the circuit for 15 seconds. Resume resets it.
3. Enable Cache and submit twice. The repeat skips upstream work. Switch to second-key and Connect to see a separate tenant. Return to demo-key for fault controls.
4. Select Stream to see incremental delivery. No retries after response headers.
5. Run `npm test` and `npm run bench` with ports 18182 and 18183 free. Both launch their own simulation servers.
6. Optional Docker build: `docker build -t infermesh .` then `docker run --rm -p 127.0.0.1:8080:8080 infermesh`.

## Contract
POST /v1/chat/completions with Authorization: Bearer demo-key and JSON
```json
{"model":"auto","messages":[{"role":"user","content":"Hello"}],"stream":false,"cache":false}
```
Text chat subset only. Choose fast, economy, auto or a configured provider name. GET /v1/models, /stats and /metrics use the same credentials. /health and /ready report process availability only. Demo-only POST /fault accepts name and down. Stats show the latest 100 admitted requests. Rejected credentials and excess requests are excluded.

## External inference
Set environment variables before startup. Use a separate DB path for live traffic. Example for a local OpenAI-compatible server in PowerShell:
```powershell
$env:DB='live.db'
$env:API_KEYS='{"replace-with-long-random-key":"my-team"}'
$env:UPSTREAMS='[{"name":"Local","url":"http://127.0.0.1:11434/v1/chat/completions","model":"your-installed-model","ms":500,"price":1}]'
npm start
```
Enter your gateway key in the dashboard. For hosted HTTPS endpoints add keyEnv pointing to the environment variable holding each provider credential. Only configure trusted endpoints approved for the same prompts. Requests may incur charges and failover can duplicate upstream work. Live calls cap output at 512 tokens. No provider credentials belong in Git.

## Design and limits
Node cluster distributes connections across WORKERS (default 2). SQLite WAL shares provider failure counters, quota reservations and cache entries. BEGIN IMMEDIATE serializes rolling-minute admission (RPM default 120 per tenant). This favours consistency at the expense of write throughput. One host only. A crashed worker can leave pending records. Events expire after seven days. Opt-in cache stores response text locally for 60 seconds and keys by tenant, messages, policy and configuration. Do not cache sensitive prompts. Streaming usage is not tracked.

Routing ranks configured estimates by ms, price, or ms + 20 × price for auto. Up to three candidates, 30 seconds per attempt. No learned scores or actual billing. Metrics are seven-day gauges. Keep this local. Default demo keys are public. Before public deployment add TLS, managed key storage, tenant administration, budget enforcement, distributed coordination and privacy review.

## Sample benchmark
Node 24.24.0, two workers, 20 concurrent clients, 500 identical requests per case, initially empty cache, simulated Atlas delay 65 ms. One local run measured 248 requests/s uncached (p95 107.63 ms) and 641 requests/s with caching (p95 115.26 ms). The cached run improved throughput but had a slower tail. These short runs include startup effects and do not predict hosted model performance.

## Next milestones
Move admission and circuit state to Redis, persist accounting in PostgreSQL, test across separate hosts, then add budget reservations, outbox workers, tracing and an evaluated semantic cache. Validate live adapters and container builds separately.
