# High 5xx after a deploy (rollback)

tags: deploy, 5xx, 502, 503, rollback, regression

## When to use
Error rate (500, 502, 503) jumps within minutes of a release. Typically a single service such as payments-api or orders is affected, and the start time lines up with the deploy.

## Steps
1. Confirm timing: compare the first error timestamp with the deploy log. If errors began before the deploy, this is not the cause.
2. Check the error mix: `kubectl logs deploy/<service> --since=15m | grep -i error | sort | uniq -c | sort -rn | head`.
3. Check dependencies the new version calls (auth-api, orders-db) for health before blaming the release.
4. If the new version is the cause, roll back first and debug later: `kubectl rollout undo deploy/<service>` (or redeploy the previous tag).
5. Verify recovery: error rate returns to baseline and readiness probes pass within 5 minutes.
6. Freeze further deploys to the service, and open a ticket with the diff and failing logs.

## Escalation
If rollback does not restore service, or a database migration shipped with the release, escalate to the service owner and the database on-call.
