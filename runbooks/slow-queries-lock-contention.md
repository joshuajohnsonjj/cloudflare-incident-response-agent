# Slow queries and lock contention

tags: database, orders-db, slow-query, locks, deadlock, index, latency, postgres

## When to use
Query latency is high while connections are not exhausted. Symptoms: "lock timeout", "deadlock detected", long-running queries, replication lag, or a batch job (such as nightly reconciliation) coinciding with slow requests on orders-db.

## Steps
1. Find long-running queries: `SELECT pid, now()-query_start AS age, state, wait_event_type, query FROM pg_stat_activity WHERE state <> 'idle' ORDER BY age DESC LIMIT 10;`.
2. Find blockers: `SELECT blocked.pid, blocking.pid AS blocking_pid, blocked.query FROM pg_stat_activity blocked JOIN pg_stat_activity blocking ON blocking.pid = ANY(pg_blocking_pids(blocked.pid));`.
3. Check the plan of the slowest query with `EXPLAIN (ANALYZE, BUFFERS)`. A sequential scan on a large table usually means a missing index.
4. Mitigate: cancel the blocking query with `pg_cancel_backend(pid)` (or terminate if needed), and pause the batch job that holds the locks.
5. Fix the cause: add the missing index with `CREATE INDEX CONCURRENTLY`, shorten transactions, or move heavy reads to a replica.
6. Check autovacuum and table bloat if latency crept up gradually rather than suddenly.
7. Verify p95 query latency and lock wait counts return to baseline and the job reruns cleanly.

## Escalation
Escalate to the database on-call if blockers cannot be cleared or latency persists after the index and job changes.
