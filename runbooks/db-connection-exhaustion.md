# DB connection exhaustion

tags: database, orders-db, connections, postgres

## When to use
Errors like "too many connections", "connection pool exhausted", or timeouts acquiring a connection. orders-db latency climbs, and payments-api or orders requests fail with 500/503 while CPU on the database looks normal.

## Steps
1. Check pool saturation: `SELECT count(*), state FROM pg_stat_activity GROUP BY state;` and compare with `SHOW max_connections;`.
2. Find idle-in-transaction sessions: `SELECT pid, now()-xact_start AS age, query FROM pg_stat_activity WHERE state='idle in transaction' ORDER BY age DESC;`.
3. Identify the top client by `application_name` or source host. A recent deploy that raised pool size or leaked connections is the usual cause.
4. Mitigate: terminate leaked sessions with `SELECT pg_terminate_backend(pid)`, then restart the leaking service to reset its pool.
5. If traffic is the cause, lower per-instance pool size or enable a pooler (PgBouncer, transaction mode).
6. Verify orders-db health at `/mock/services/orders-db/health` and watch error rate for 10 minutes.

## Escalation
Page the database on-call if connections stay above 90 percent after mitigation, or if failover to the replica is needed.
