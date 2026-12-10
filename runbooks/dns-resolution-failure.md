# DNS resolution failure

tags: dns, nxdomain, enotfound, getaddrinfo, name-resolution, coredns, network, servfail, lookup, no-such-host

## When to use
Errors such as "no such host", "NXDOMAIN", "SERVFAIL", "Temporary failure in name resolution", or "getaddrinfo ENOTFOUND" between services. Failures are intermittent or affect many unrelated services at once while the targets themselves look healthy.

## Steps
1. Reproduce from an affected pod: `kubectl exec <pod> -- nslookup <service-host>` and `dig <host> @<resolver>`. Compare against another pod or node.
2. Check the resolver: `kubectl get pods -n kube-system -l k8s-app=kube-dns` and its logs for errors, restarts, or throttling.
3. Look for a recent change: a DNS record edit, a cluster DNS config change, an expired delegation, or a new network policy blocking port 53.
4. Check latency and load: a spike in queries per second, or `ndots` search-path expansion multiplying lookups, can overload the resolver.
5. Mitigate: scale the DNS deployment, restore the previous record or config, or add a node-local DNS cache.
6. As a stopgap for one critical path, point the client at a known-good address, then remove it after the fix.
7. Verify lookups succeed consistently from several pods and error rates return to baseline.

## Escalation
Escalate to the platform or network team if cluster DNS is down or a public record or delegation is wrong.
