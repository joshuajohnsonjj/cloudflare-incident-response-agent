# TLS certificate expiry

tags: tls, certificate, ssl, expiry, handshake

## When to use
Clients report "certificate has expired", "SSL handshake failed", or "unable to verify the first certificate". Failures are sudden, affect all clients of one hostname, and often hit internal calls to auth-api or payments-api.

## Steps
1. Inspect the served cert: `echo | openssl s_client -connect host:443 -servername host 2>/dev/null | openssl x509 -noout -dates -subject`.
2. Check whether the cert is expired or the intermediate chain is missing: `openssl s_client -showcerts`.
3. Find the owner of the cert (load balancer, ingress, or the service itself) and why auto-renewal failed (ACME challenge, DNS, permissions).
4. Renew: trigger issuance (for example `certbot renew --force-renewal` or re-issue via cert-manager) and deploy the new cert.
5. Reload the terminating proxy and verify with step 1 that the new expiry date is served.
6. Check other hostnames: `for h in ...; do ...; done` to find certs expiring within 30 days.

## Escalation
Escalate to the platform or security team if renewal is blocked or the private key may be compromised.
