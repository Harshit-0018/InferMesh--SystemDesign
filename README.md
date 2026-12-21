# InferMesh

**I built this  as One chat API for multiple AI providers (real time) , with shared quotas, streaming and automatic failover.**

When a model provider stops responding, should the client try again? What if a second provider would exceed the tenant's budget? What if half the answer has already streamed to the user? InferMesh makes those decisions in the gateway and records the route taken by each request.

[Run locally](#run-locally) · [Architecture](#architecture) · [HTTP API](#http-api) · [AWS setup](deploy/aws/README.md) · [Test report](TESTING.md) · [Diagram sources](docs/architecture/README.md)

## Inside a running gateway

<!-- browser-gallery:start -->
<!-- browser-gallery:end -->

These views come from **48 requests against a local simulation**. The gateway recorded 48 successful responses, 9 cache hits and a p95 latency of 147 ms. The blue marks identify responses served without a new provider attempt.

![Traffic from the running simulation with 48 requests, 9 hits and p95 of 147 ms](docs/screenshots/traffic.svg)

In request `53e8a2cd`, Atlas was paused. The gateway tried Birch before returning any output. The client received one successful response and the ledger recorded both attempts, totaling four routing units.

![Request 53e8a2cd showing the failed Atlas attempt and successful Birch fallback](docs/screenshots/failover.svg)

The dashboard exports these SVGs through **Save traffic view** and **Save failover view**. Run `npm run capture` to repeat the experiment with a fresh database. [Browser capture instructions](docs/screenshots/README.md) cover the full desktop and mobile interface.

## Run locally

Node.js 24 is the only runtime dependency for the local simulation. No provider key, cloud account or package installation is needed.

```bash
git clone https://github.com/Harshit-0018/InferMesh.git
cd InferMesh
npm start
```

Open [localhost:8080](http://localhost:8080). On Windows, `start.cmd` also launches the gateway.

| Try it | What to look for |
| --- | --- |
| Send a question using **auto** | Atlas answers with a simulated echo. Click the request ID to inspect the worker, timings and units. |
| Leave **Cache** unchecked, pause Atlas, then send again | The route changes to Atlas → Birch. Resume Atlas to clear its failure state. |
| Check **Cache** and send an identical request twice | The repeat consumes a request slot and zero additional routing units. |
| Connect with `second-key` and repeat the request | The studio tenant has separate history, cache and quota. Reconnect with `demo-key` for sandbox controls. |
| Select **Stream** | The client receives server-sent events. The gateway stops attempting fallback once headers are sent. |
| Compare 1,000 requests | The dashboard prices each policy in routing units without contacting a provider. |

For live inference, follow the [Groq and Gemini setup](deploy/aws/README.md#1-local-providers). The interactive command `npm run configure` stores credentials in a local, ignored `.env.live` file. Keep that file private. The optional `npm run probe` sends a real request to each configured provider and can incur charges.

## Architecture

The runtime separates **serving a request** from **deciding what the tenant may spend**. Gateway workers handle HTTP and provider streams. Shared state decides admission, reserves units and tracks provider health. This separation lets a second replica enforce the same budget without sharing a process.

| Deployment | Compute and state | Evidence |
| --- | --- | --- |
| [Local](server.js) | Two Node.js workers, one SQLite database on the same host | Integration-tested with simulated providers |
| [Distributed profile](compose.yaml) | NGINX, east and west gateways, one HTTP state coordinator | Independent processes tested on loopback. Compose runtime unverified. |
| [AWS Mumbai](deploy/aws/README.md) | One EC2 host running Docker, accessible through Session Manager | CloudFormation package checked offline |
| [Kubernetes](deploy/kubernetes.yaml) | Two to five gateway pods, one coordinator and a persistent volume | Manifest supplied, cluster run unverified |
| [Scale design](docs/architecture/README.md#scale-design) | Redis, PostgreSQL, pgvector and Kafka | Design contracts and failure tests specified separately from runtime code |

### 1. System architecture

![NGINX distributing chat traffic between east and west gateways, with a shared coordinator and SQLite](docs/architecture/system.svg)

The [NGINX configuration](nginx.conf) disables proxy buffering so the gateway can forward stream chunks as they arrive. East and west connect to the coordinator with a shared service credential. Only that coordinator opens the database in this profile. The gateways call providers directly, keeping generated text out of the coordinator's request path unless response caching is enabled.

The coordinator is a deliberate availability trade-off. When it cannot verify a limit, new requests fail closed. Scaling the gateways increases the number of concurrent connections, but every budget reservation still reaches one writer.

### 2. Backend architecture

![Backend control flow from tenant authentication and admission through cache lookup, provider selection and settlement](docs/architecture/backend.svg)

| Stage | Code | Decision |
| --- | --- | --- |
| Identity | [server.js](server.js) | Resolve a static or issued bearer key to a tenant. Validate text messages before normal admission. |
| Routing | [routing.js](routing.js) | Rank configured providers or pin the request to one provider. |
| Admission | [state.js](state.js) | Count accepted requests in a rolling 60-second window and open a pending ledger entry inside one immediate transaction. |
| Reuse | [semantic.js](semantic.js) | Check the exact digest first. On eligible semantic misses, compare embeddings within the permitted scope. |
| Attempts | [server.js](server.js) | Check the circuit and reserve units before contacting each provider. Limit eligible candidates to three. |
| Settlement | [state.js](state.js) | Finalize the ledger once and enqueue an outbox record in the same transaction. |
| Inspection | [index.html](index.html) and [snapshot.js](snapshot.js) | Poll tenant history and export latency or fallback evidence without exporting the original prompt. |

#### How a route is chosen

The simulation assigns Atlas **65 ms and 3 units** and Birch **145 ms and 1 unit**. These are configured estimates. The inspector reports the time actually observed.

| Policy | Rule | First choice in a healthy simulation |
| --- | --- | --- |
| `fast` | Lowest configured latency | Atlas |
| `economy` | Lowest weight per attempt | Birch |
| `auto` | Minimize latency in ms + 20 × weight | Atlas scores 125, Birch scores 165 |
| Named provider | Keep only that provider | The requested alias, with no alternate |

Each attempt has a 30-second deadline. Provider 429s, server errors and eligible transport failures can trigger fallback. Other upstream 4xx responses stop the chain. Three counted failures open a circuit for 15 seconds. If a candidate exceeds the remaining daily allowance, the gateway can still try a less expensive candidate.

**The streaming boundary matters.** The gateway can change providers before it sends response headers. After that point, switching models risks appending a second answer to a partial first answer. An interrupted stream therefore ends without a valid completion marker and the gateway records the failure.

### 3. AWS architecture

![AWS CLI and Session Manager plugin connect to an EC2 gateway through SSM Agent. CloudFormation creates the host, IAM resources and encrypted storage.](docs/architecture/aws.svg)

The [Mumbai deployment](deploy/aws/README.md#2-mumbai-demo) separates provisioning from access. CloudFormation creates a single-host demo. Session Manager carries browser traffic through an authenticated tunnel.

| Path | Component mapping |
| --- | --- |
| Build | `npm run aws:demo` or `npm run aws:live` → [template generator](deploy/aws/build.js) → compressed application archive |
| Provision | CloudFormation → IAM role and instance profile → security group with no inbound rules → Amazon Linux 2023 on t3.micro |
| Bootstrap | [EC2 user data](deploy/aws/boot.sh) → Docker build → gateway bound to host loopback → encrypted 10 GiB gp3 root volume |
| Live credentials | Instance role → Parameter Store SecureString `/infermesh/demo/live` → restricted file mounted read-only |
| Access | Local browser → AWS CLI Session Manager plugin → Systems Manager → SSM Agent → host port 8080 |
| Cleanup | Delete the dedicated CloudFormation stack and remove the dedicated live parameter if created |

After creating the stack, use its InstanceId output in PowerShell. Stop any local gateway already listening on port 8080.

```powershell
aws ssm start-session --region ap-south-1 --target i-REPLACE --document-name AWS-StartPortForwardingSession --parameters "portNumber=8080,localPortNumber=8080"
```

Keep that session open and check [readiness](http://127.0.0.1:8080/ready). The AWS profile does not create an EKS cluster or a public inference endpoint. The boot script schedules a shutdown after two hours. Delete the stack after the demo because stopped resources can still incur charges.

### 4. Redis, PostgreSQL and Kafka architecture

![Scale design with stateless gateways, Redis, PostgreSQL, pgvector, an outbox relay and independent Kafka consumers](docs/architecture/platform.svg)

This design maps the existing coordinator operations onto separate services for workloads that outgrow a single SQLite writer. **The shipped runtime uses SQLite.** The diagram shows where each responsibility moves and which decisions must stay synchronous.

| Responsibility | Runtime | Scale design |
| --- | --- | --- |
| Tenant admission | Count recent events within an immediate transaction | Redis atomic sliding window keyed by tenant |
| Response cache | SQLite response and embedding tables | Redis for exact replies, PostgreSQL with pgvector for scoped semantic lookup |
| Provider health | Shared failure count and deadline | Redis breaker state with a bounded probe lease |
| Spending limit | Per-attempt reservation against the daily ledger | Transactional PostgreSQL balance plus unique attempt IDs |
| Usage reporting | SQLite outbox drained into daily rows | PostgreSQL outbox relay → Kafka → idempotent consumer groups |
| Monitoring | Inspector, status counts and optional Prometheus | Consumer lag, queue depth, reservation latency and trace correlation |

<details>
<summary><strong>Redis map · admission, cache keys and circuit state</strong></summary>

![Redis flow separating rate admission, cached responses and durable reservations](docs/architecture/redis.svg)

A cache hit still passes admission. A cache miss checks circuit health and gets a durable reservation before inference. An unavailable response cache can be bypassed. An unavailable authoritative quota check must not silently grant extra requests. [Key structure and failure rules](docs/architecture/README.md#redis).

</details>

<details>
<summary><strong>Kafka map · delivery, retries and replay</strong></summary>

![Kafka flow from an atomic ledger and outbox write to replay-safe consumers](docs/architecture/kafka.svg)

A relay crash after broker acknowledgement can cause duplicate delivery. Consumers apply a stable event ID and their aggregate update in one transaction. A replay keeps the original ID. Budget checks stay on the request path so analytics lag cannot authorize extra spending. [Event schema and replay rules](docs/architecture/README.md#kafka).

</details>

### 5. Storage, caching and operations

<details>
<summary><strong>SQLite data model and accounting</strong></summary>

![SQLite tables and request relationships](docs/architecture/storage.svg)

A successful HTTP response can arrive before its ledger entry settles. The inspector can briefly show Pending. Every 500 ms the coordinator drains up to 250 queued events into daily aggregates. It commits each batch of updates and deletions together. A worker crash before settlement can leave an unresolved reservation.

The default request limit is 120 admissions per rolling minute. Set `DAILY_UNITS` on the state owner to a tenant map such as `{"sandbox":1000,"studio":200}`. Units reset at UTC midnight. Each attempted provider consumes its configured weight even if it fails. Units do not represent currency or a provider billing guarantee.

</details>

<details>
<summary><strong>Exact and semantic cache behavior</strong></summary>

Exact caching is opt-in with `"cache":true`. A digest includes tenant, policy, message content and route configuration. Responses expire after 60 seconds. Concurrent cold misses may both contact an upstream.

For public FAQ workloads, set `EMBED_URL`, `EMBED_MODEL` and optional `EMBED_KEY`. Use `"cache":"semantic"` with one non-streamed user message. An exact miss sends that message to the embedding service. The gateway compares up to 100 recent scoped vectors at a cosine threshold of 0.985. Failed embedding requests fall back to exact caching. Evaluate false matches before enabling reuse. Keep private, personalized and time-sensitive answers out of the cache.

</details>

<details>
<summary><strong>Kubernetes and observability</strong></summary>

![Kubernetes gateway replicas, CPU autoscaling and single state owner](docs/architecture/kubernetes.svg)

The gateway autoscaler targets 70% CPU with a minimum of two pods and a maximum of five. It requires a working metrics source. The coordinator uses a single persistent volume and a Recreate deployment strategy. The optional Compose Prometheus profile scrapes the sandbox tenant every ten seconds. [Launch and teardown instructions](deploy/README.md).

</details>

## HTTP API

![HTTP endpoints grouped by public, tenant, sandbox and administrator access](docs/architecture/api.svg)

The gateway implements a text-only subset of the OpenAI chat completions protocol. This request runs against the local simulation.

```bash
curl -i http://127.0.0.1:8080/v1/chat/completions \
  -H 'Authorization: Bearer demo-key' \
  -H 'Content-Type: application/json' \
  -d '{"model":"auto","messages":[{"role":"user","content":"Explain load balancing."}],"cache":true}'
```

Send the same request within 60 seconds. A fresh response identifies its provider with `X-Provider`. A reused response carries `X-Cache: HIT`. Use the new `X-Request-ID` on each call to locate the request in the inspector.

### One request, two providers

```mermaid
sequenceDiagram
    participant C as Client
    participant G as Gateway
    participant S as Shared state
    participant A as Atlas
    participant B as Birch
    C->>G: POST /v1/chat/completions
    G->>S: Admit tenant and check cache
    alt Cache hit
        S-->>G: Cached response
        G-->>C: 200 with cache header
    else Cache miss with fallback
        G->>S: Reserve 3 units
        G->>A: Request completion
        A-->>G: Retryable failure before output
        G->>S: Record failure and reserve 1 unit
        G->>B: Request completion
        B-->>G: Completion
        G-->>C: 200 with provider Birch
    end
    G->>S: Finalize request and enqueue usage
```

[All 12 endpoints, PowerShell examples, streaming, fault injection, key management and error codes](docs/architecture/api.md)

## Validation and performance

The [replica exercise](TESTING.md) recorded **2,000 successful HTTP responses and 2,000 accounted completions** on one machine. It stopped one gateway between phases, sent traffic directly to the remaining gateway and then restored the second gateway.

| Phase | Clients | Completed | Requests/s | p95 |
| --- | ---: | ---: | ---: | ---: |
| Two replicas, uncached | 20 | 500 | 231 | 115 ms |
| Two replicas, repeated cached prompt | 50 | 1,000 | 1,010 | 137 ms |
| One replica stopped, cached | 20 | 250 | 934 | 32 ms |
| Both replicas restored, cached | 20 | 250 | 865 | 63 ms |

These short runs use simulated providers and different client counts. They measure local gateway behavior. They cannot establish hosted model throughput, multi-host availability or an isolated cache speedup.

| Command | What it checks |
| --- | --- |
| `npm test` | Tenant isolation, concurrent limits, key lifecycle, failure handling, interrupted streams, accounting and report exports |
| `npm run bench` | 500 requests per cache setting, fixed concurrency of 20 |
| `npm run stress` | Shared state, replica stop and restart, and reconciliation |
| `npm run capture` | Refresh the two measured dashboard exports |
| `npm run aws:demo` | Build the simulation CloudFormation template locally without provisioning |

## Repository guide

| Question | Start here |
| --- | --- |
| How does an incoming request move through the code? | [HTTP server](server.js) · [Policy ranking](routing.js) · [Embeddings](semantic.js) |
| Which process owns the data? | [Coordinator](state.js) · [Consistency and capacity notes](DESIGN.md) |
| How do I change the diagrams? | [Nine rendered maps and editable sources](docs/architecture/README.md) |
| How do I run the infrastructure? | [Compose and Kubernetes](deploy/README.md) · [AWS and real providers](deploy/aws/README.md) |
| What was actually verified? | [Test report](TESTING.md) · [Integration tests](distributed.test.js) · [Failure tests](hardening.test.js) |
