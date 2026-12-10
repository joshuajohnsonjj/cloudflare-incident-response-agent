# Queue backlog

tags: queue, backlog, consumers, notifications, lag

## When to use
Queue depth or message age keeps growing, notifications are delayed, or asynchronous jobs complete late. Consumers may be slow, crashing, or outnumbered by producers.

## Steps
1. Measure the trend: queue depth, oldest message age, and consume rate versus produce rate.
2. Check consumers are running and not crash-looping: `kubectl get pods -l app=<consumer>` and inspect restarts.
3. Look for a poison message retrying forever. Check the retry count and move offenders to the dead-letter queue.
4. Check downstream dependencies the consumer calls (notifications provider, orders-db). A slow dependency throttles throughput.
5. Scale consumers: `kubectl scale deploy/<consumer> --replicas=<n>`, keeping dependency limits in mind.
6. If the backlog is stale and safe to drop, pause producers or shed low-priority messages. Confirm with the owner first.
7. Verify depth falls steadily and message age returns to normal.

## Escalation
Escalate to the owning team if backlog age exceeds the SLA (for example 30 minutes) or if messages are being lost.
