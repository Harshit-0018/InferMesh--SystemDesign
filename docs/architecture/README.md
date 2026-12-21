# InferMesh architecture atlas

[Project overview](../../README.md) · [Runtime decisions](../../DESIGN.md) · [Measurements](../../TESTING.md)

Every diagram has an editable Graphviz source. Open a rendered SVG to zoom, or run `bash docs/architecture/render.sh` with Graphviz installed to regenerate all nine views. The Redis, PostgreSQL and Kafka diagrams define a scale design. The current code runs on Node.js and SQLite.

| View | Rendered map | Source | Implementation or design |
| --- | --- | --- | --- |
| System | [Two gateways](system.svg) | [DOT](system.dot) | [Compose](../../compose.yaml) and [NGINX](../../nginx.conf) |
| Backend | [Request path](backend.svg) | [DOT](backend.dot) | [HTTP handler](../../server.js) and [ranking](../../routing.js) |
| AWS | [Session and boot paths](aws.svg) | [DOT](aws.dot) | [CloudFormation generator](../../deploy/aws/build.js) and [bootstrap](../../deploy/aws/boot.sh) |
| Platform | [Distributed services](platform.svg) | [DOT](platform.dot) | [PostgreSQL and pgvector design](#postgresql-and-pgvector) |
| Redis | [Admission and cache](redis.svg) | [DOT](redis.dot) | [Key contracts](#redis) |
| Kafka | [Event delivery](kafka.svg) | [DOT](kafka.dot) | [Consumer contract](#kafka) |
| Storage | [Tables and relationships](storage.svg) | [DOT](storage.dot) | [State operations](../../state.js) |
| HTTP | [Permissions and handlers](api.svg) | [DOT](api.dot) | [Examples and errors](api.md) |
| Kubernetes | [Pods and services](kubernetes.svg) | [DOT](kubernetes.dot) | [Manifest](../../deploy/kubernetes.yaml) |

## Runtime boundaries

| Process | Owns | What happens on failure |
| --- | --- | --- |
| Gateway worker | Request validation, ranking, provider connection and response | The in-flight stream can fail. The Node primary replaces an exited worker. |
| Coordinator | Admission, budgets, cache, health and settlement | Remote readiness returns 503. New admissions fail closed. A delivered response can leave a pending ledger entry. |
| Outbox drain | Aggregation of completed requests | SQLite commits the summary and queue deletion in one transaction. Uncommitted work can be replayed. |
| Embedding endpoint | Optional vector computation | Missing embeddings fall back to exact matching. |
| NGINX | HTTP distribution and unbuffered streaming | One ingress process is a failure domain. Direct replica tests do not establish ingress availability. |

### What consistency costs

The default process shares SQLite WAL across workers on one host. In remote mode only the coordinator opens the file. Each gateway calls explicit operations over authenticated HTTP. The client can read a successful completion before the final accounting transaction runs. That short gap is why the inspector can briefly show Pending.

The immediate transaction for admission serializes competing writers. A separate transaction checks available units before each provider attempt. A cache hit consumes a request slot, but no provider units. A failed attempt consumes its configured weight. An exhausted budget can skip one expensive model while allowing a cheaper model. This controls application policy, not provider invoices.

The coordinator is a single writer. Horizontal gateway scaling cannot remove its daily ledger scans or transaction round trips. Measure coordinator latency, queue depth and contention before adding more replicas. These are evaluation targets, not metrics already exported by the app.

## Scale design

![Compute, state, and streaming consumers](platform.svg)

The design keeps synchronous admission and settlement separate from asynchronous reporting. The migration boundary is the set of named operations in [state.js](../../state.js). Keep the HTTP request contract stable while replacing individual state operations. Route each tenant to one authoritative budget ledger during migration.

### PostgreSQL and pgvector

| Record | Key | Transaction rule |
| --- | --- | --- |
| Request | request ID | Save tenant, accepted time, policy and terminal status once |
| Daily balance | tenant and UTC day | Update conditionally only if sufficient units remain |
| Attempt | request ID and attempt number | Insert a unique reservation in the same transaction as the balance change |
| Outbox | event ID | Finalize the request and insert its usage event atomically |
| Applied event | consumer group and event ID | Insert the receipt and update that consumer's aggregate atomically |
| Embedding | scope and response digest | Restrict candidates to the allowed tenant, model configuration, policy and unexpired records before reuse |

A retry of the same reservation should return the recorded decision. A timeout from an inference provider is ambiguous because a provider can finish after the gateway gives up. Reconcile that attempt before changing a financial balance. Treat provider calls as externally observable side effects.

For semantic lookup, evaluate a labeled set with both paraphrases and near-misses such as “cancel my booking” versus “do not cancel my booking”. Record false matches per tenant before enabling a workload. The implemented fixture tests exercise matching logic only.

### Redis

![Proposed Redis cache, circuit and rate-window path](redis.svg)

| Suggested key | Data and expiry | Failure policy |
| --- | --- | --- |
| `rpm:{tenant}` | Sorted set of request IDs scored by time. Remove expired members, check capacity and insert atomically. | Reject admission when the authoritative limit is unavailable. |
| `reply:{tenant}:digest` | Eligible response with a 60-second TTL. Digest includes policy, upstream configuration, messages and generation settings. | Bypass cache and use normal budget checks. |
| `breaker:{provider}:version` | Failure count, cooldown and a short probe lease. Scope to a credential pool when provider quotas differ. | Bound recovery traffic. Avoid simultaneous probes from every replica. |
| `flight:{tenant}:digest` | Short owner lease for coalescing identical misses. Check ownership on release. | Wait for a bounded period, then retry the lookup or return a controlled error. |

Rate-window data and disposable cache entries have different eviction requirements. Keep them isolated so cache pressure cannot silently reset quotas. Redis does not own the durable spending ledger. The present implementation uses SQLite for the first three responsibilities and does not coalesce concurrent misses.

### Kafka

![Proposed Kafka outbox relay and independent consumers](kafka.svg)

A relay reads committed outbox records, publishes to `inference.usage.v1` with tenant ID as the partition key, and marks delivery only after broker acknowledgement. A crash between acknowledgement and marking can publish the same event twice. Each consumer group deduplicates using the stable event ID before applying a change.

Illustrative event contract for the design:

```json
{
  "version": 1,
  "event_id": "usage_request_42",
  "request_id": "request_42",
  "tenant_id": "sandbox",
  "status": 200,
  "attempts": 2,
  "routing_units": 4,
  "reported_tokens": null,
  "duration_ms": 147
}
```

Messages exclude prompts, completions and credentials. Unknown token usage stays null. A reporting consumer commits its offset after the database transaction. An alert consumer uses a delivery key to suppress duplicate notifications. Retry temporary failures with a bound, send invalid events to a dead-letter topic with a reason, and preserve the original event ID on replay. Lag should delay analytics without changing the synchronous budget decision.

### Acceptance checks for the scale design

| Experiment | Required observation |
| --- | --- |
| Submit the same reservation twice | One durable debit |
| Replay one event after a consumer crash | One aggregate update per consumer group |
| Evict a response under cache pressure | A fresh provider call still passes through admission and budget controls |
| Pause the broker | Durable outbox grows and drains after recovery without losing committed records |
| Reach provider cooldown with several replicas | Only the lease holder probes the provider |
| Attempt a semantically similar query in another tenant | No cross-tenant response reuse |

## Kubernetes and monitoring

![Kubernetes deployment and autoscaling](kubernetes.svg)

The local manifest defines a ClusterIP service, a two-replica gateway deployment with a CPU autoscaler, and a single coordinator using a 1 GiB claim. The autoscaler targets 70% CPU and stops at five gateway pods. It requires a working metrics source. The coordinator uses Recreate to avoid overlapping SQLite owners. This accepts a temporary outage on coordinator replacement.

Compose optionally runs [Prometheus](../../deploy/prometheus.yml). It scrapes the sandbox tenant every ten seconds. The exported status counts cover retained requests, so they are gauges. Request IDs belong in the inspector, not metric labels. For setup and removal see the [operations guide](../../deploy/README.md).
