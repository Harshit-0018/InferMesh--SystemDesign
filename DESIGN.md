# InferMesh system design

## Request lifecycle

1. Resolve the bearer credential to a tenant. Validate text roles, payload size and policy. The dashboard and process health endpoints are public.
2. Generate a request ID. Under a SQLite immediate transaction count admissions in the last minute, insert a pending event and initialize its ledger. A full window rejects before insertion. Serialization prevents two processes claiming the last slot.
3. For eligible non-streaming requests, hash the tenant, policy, messages and route configuration. On a hit return the cached response with a new X-Request-ID. The original completion ID stays in the body. Concurrent cold misses can both reach the provider.
4. Rank eligible providers and inspect up to three. Skip open circuits. Reserve the configured attempt weight atomically against the tenant total before calling each provider. Under budget pressure a cheaper candidate can still succeed. Weights are estimates, never financial charges.
5. Relay the response or stream with backpressure. Each attempt has a 30-second timeout. Retry eligible failures including 429 and 5xx before sending response headers. Client cancellation aborts the upstream. Never append a second provider's response to an interrupted stream.
6. Commit the event, attempt timings and outbox record together. The finalized flag prevents duplicate settlement. Every 500 ms the coordinator aggregates up to 250 records and deletes the processed batch in one transaction. Dashboard rows can briefly be pending after the client receives its response.

## Storage

| Table | Key | Meaning |
| --- | --- | --- |
| events | request ID | Tenant, admission time, policy, status, elapsed time and reported tokens |
| ledger | request ID | Replica, total reserved units, attempts and settlement state |
| outbox | request ID | Usage awaiting aggregation |
| daily | tenant and UTC day | Usage totals |
| credentials | key digest | Tenant, expiration, revocation |
| health | provider name | Manual outage, failure count and circuit deadline |
| cache, vectors | request hash | Response, expiration and optional scoped embedding |

Events have a seven-day retention window. Daily summaries retain roughly 30 days. Cache lookup expires at 60 seconds with periodic cleanup. Prompts are absent from event history. Cached responses can contain prompt text. Streaming token totals are unavailable. Use distinct provider names and the same configuration across replicas. Synchronize clocks.

## Failure behavior and trade-offs

| Failure | Behavior |
| --- | --- |
| Three consecutive provider failures | Shared circuit opens for 15 seconds. Multiple workers may probe after cooldown. |
| Coordinator unreachable | Readiness and new admissions fail closed. An already delivered response may never settle. |
| Gateway crash after admission | Pending reservation remains conservative until the budget resets. No automatic replay. |
| Crash while draining usage | Transaction rolls back or commits as a unit. Restart resumes queued work. |
| Embedding service unavailable | Skip approximate lookup. Exact caching still works. |
| Concurrent duplicate requests | Independent IDs and reservations. Network retries can incur duplicate upstream cost. |

The single coordinator makes admission decisions easy to audit but introduces a single point of failure and several network round trips. Its synchronous writes and daily ledger scan limit sustained throughput. At 100 requests/s, seven days would retain 60.48 million events. At an illustrative 1 KB per event plus ledger that is about 60 GB before indexes, WAL and cache. Benchmark storage and expiry before raising limits. The outbox batch size implies a theoretical 500 events/s if processing is instantaneous. Alert on growing queue depth before increasing traffic.

## Evolution

Partition admission by tenant. Replace the daily sum scan with a transactional counter per tenant and day. Move durable state to replicated PostgreSQL, evaluate Redis for short-lived cache and rate limits, and reconcile ambiguous settlements before adding money-based budgets. Keep semantic hits disabled by default until a labeled evaluation measures false matches. Add tracing across the coordinator boundary before measuring multi-host overhead.
