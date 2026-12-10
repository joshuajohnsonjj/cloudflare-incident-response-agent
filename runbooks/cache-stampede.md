# Cache stampede

tags: cache, stampede, redis, thundering-herd, search

## When to use
A popular cache key expires or the cache is flushed, and many requests hit the database or search backend at once. Symptoms: sudden database CPU spike, cache hit rate drop, and latency on search or orders-db.

## Steps
1. Check the cache hit rate graph and look for a cliff matching the start of the incident.
2. Check for a flush, restart, or mass TTL expiry: `redis-cli INFO stats` and `INFO server` (uptime).
3. Identify hot keys causing repeated recompute: `redis-cli --hotkeys`.
4. Mitigate: enable request coalescing (single-flight lock per key) or serve stale while revalidating.
5. Warm the cache for top keys, and add jitter to TTLs so they do not expire together.
6. Temporarily shed load or rate limit the expensive endpoint to protect the backend.
7. Verify hit rate recovers above its normal baseline and database CPU drops.

## Escalation
If the database is saturated and not recovering, involve the database on-call and consider disabling the affected feature.
