# High latency on auth

tags: auth, auth-api, latency, login, tokens, slow

## When to use
Logins or token validation are slow, p95 latency on auth-api is elevated, and downstream services time out waiting for authentication. Users report slow sign-in or intermittent 401/504 errors.

## Steps
1. Check auth-api health at `/mock/services/auth-api/health` and compare p95/p99 latency with baseline.
2. Break down time per request: database lookup, password hashing, token signing, or an external identity provider call.
3. Check the session or token store (Redis or database) for saturation and connection errors.
4. Look for a hash cost change, a cache miss spike, or a surge in login attempts (credential stuffing). Apply rate limiting if suspicious.
5. Scale auth-api horizontally: `kubectl scale deploy/auth-api --replicas=<n>`.
6. Enable token caching on callers so services stop validating every request.
7. Verify p95 returns to baseline and dependent services recover.

## Escalation
Page the identity team if the external identity provider is slow or if suspicious traffic persists after rate limiting.
