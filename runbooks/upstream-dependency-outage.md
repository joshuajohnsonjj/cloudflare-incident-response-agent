# Upstream dependency outage

tags: upstream, dependency, third-party, timeout, outage, circuit-breaker

## When to use
Errors or timeouts originate from a downstream or third-party dependency such as a payment processor, email provider, or internal service (payments-api, notifications, search). Logs show connection timeouts, 502/504s from the dependency, or a provider status page incident.

## Steps
1. Confirm the dependency is the cause: check its health endpoint, for example `/mock/services/payments-api/health`, and the provider status page.
2. Measure impact: which requests fail, and what fraction of traffic depends on it.
3. Check timeouts and retries. Retry storms make outages worse, so lower retries and add backoff.
4. Open the circuit breaker or enable a fallback (cached data, degraded mode, queue and retry later).
5. Communicate: post status in the incident channel and update the public status page if customers are affected.
6. Monitor the dependency and gradually restore traffic once it is healthy.

## Escalation
Contact the provider or owning team through the support channel. Escalate to the incident commander if customer-facing impact exceeds 15 minutes.
