import type { Outcome } from "./history";

export interface SeedIncident {
	id: string;
	days_ago: number;
	description: string;
	category: string;
	severity: string;
	services: string[];
	root_cause: string;
	resolution: string;
	outcome: Exclude<Outcome, "open">;
	/** Runbook that applied, if any (matches a runbooks/*.md id). */
	runbook_id: string | null;
	/** Detection and recovery, in a line. */
	timeline: string;
}

/**
 * Past incidents the agent can cite as precedent. Coverage is deliberate: every category and every service
 * appears in at least two resolved or mitigated incidents, and most runbooks are linked from at least one.
 * (test/seed-coverage.spec.ts enforces this.)
 */
export const SEED_INCIDENTS: SeedIncident[] = [
	// --- database ---
	{
		id: "seed-001", days_ago: 6, category: "database", severity: "SEV2", services: ["orders-db", "payments-api"],
		description: "payments-api timing out; orders-db reports 'too many connections' and checkout error rate climbing.",
		root_cause: "Connection pool exhaustion on orders-db after a batch job opened long-lived connections without releasing them.",
		resolution: "Killed idle-in-transaction sessions, restarted the batch job with a bounded pool (max 20), raised max_connections temporarily.",
		outcome: "resolved", runbook_id: "db-connection-exhaustion",
		timeline: "Alert on checkout 5xx > 5% -> pool at 98/100 found in 10 min -> sessions killed and job restarted at 35 min -> recovered at 48 min.",
	},
	{
		id: "seed-002", days_ago: 21, category: "database", severity: "SEV1", services: ["orders-db", "auth-api"],
		description: "orders-db connection errors, auth-api login failures, pool wait times above 30s.",
		root_cause: "Connection leak in a new orders client release: connections were not returned on the error path.",
		resolution: "Rolled back the orders client release, drained and recycled the pool, added a pool-saturation alert at 80%.",
		outcome: "resolved", runbook_id: "db-connection-exhaustion",
		timeline: "Customer reports of failed logins -> paged SEV1 -> leak traced to the release in 25 min -> rollback at 40 min -> recovered at 55 min.",
	},
	{
		id: "seed-010", days_ago: 3, category: "database", severity: "SEV3", services: ["orders-db"],
		description: "orders-db slow queries; lock waits on the orders table during nightly reconciliation.",
		root_cause: "Reconciliation job holding table locks on a missing index scan.",
		resolution: "Added the missing index and moved reconciliation to a read replica. Not fully confirmed under peak load.",
		outcome: "unresolved", runbook_id: "slow-queries-lock-contention",
		timeline: "p95 query latency alert at 02:10 -> blocker found at 02:40 -> index added at 03:30; not yet verified at peak traffic.",
	},
	{
		id: "seed-011", days_ago: 40, category: "database", severity: "SEV2", services: ["orders-db", "payments-api"],
		description: "payments-api order lookups slow (p95 2s+), lock timeouts in logs, connections only at 55/100.",
		root_cause: "A weekly report query ran a sequential scan on orders and held share locks that blocked checkout writes.",
		resolution: "Cancelled the report query, created the missing index with CREATE INDEX CONCURRENTLY, and moved the report to a read replica.",
		outcome: "resolved", runbook_id: "slow-queries-lock-contention",
		timeline: "Latency alert -> pg_stat_activity showed a 7 minute query blocking 30 sessions at 12 min -> cancelled at 15 min -> index built by 50 min.",
	},

	// --- deploy ---
	{
		id: "seed-003", days_ago: 12, category: "deploy", severity: "SEV2", services: ["payments-api"],
		description: "payments-api 5xx spike (about 18%) starting right after the 14:05 deploy.",
		root_cause: "Deploy v2.31 introduced a null dereference on refunds with missing metadata.",
		resolution: "Rolled back to v2.30 and shipped a fix with a regression test the next day.",
		outcome: "resolved", runbook_id: "high-5xx-after-deploy",
		timeline: "Deploy 14:05 -> 5xx alert 14:09 -> rollback decided 14:15 -> recovered 14:22.",
	},
	{
		id: "seed-009", days_ago: 90, category: "deploy", severity: "SEV3", services: ["auth-api", "search"],
		description: "auth-api and search failing config load after deploy: missing env var.",
		root_cause: "New required environment variable not set in the production config during rollout.",
		resolution: "Set the variable, redeployed, and added a startup config validation check to the pipeline.",
		outcome: "resolved", runbook_id: "config-error-crashloop",
		timeline: "Pods in CrashLoopBackOff during rollout -> missing variable in logs within 5 min -> fixed in 20 min.",
	},
	{
		id: "seed-012", days_ago: 33, category: "deploy", severity: "SEV2", services: ["notifications"],
		description: "notifications sending duplicate emails after the evening release; queue depth normal but complaint volume rising.",
		root_cause: "Release changed the consumer ack timing so messages were redelivered after the visibility timeout.",
		resolution: "Rolled back the release, deduplicated affected sends from the delivery log, and added an idempotency key check.",
		outcome: "resolved", runbook_id: "high-5xx-after-deploy",
		timeline: "Support tickets 19:30 -> duplicate sends linked to release at 19:50 -> rollback at 20:05 -> clean by 20:20.",
	},
	{
		id: "seed-013", days_ago: 55, category: "deploy", severity: "SEV2", services: ["search", "auth-api"],
		description: "search pods CrashLoopBackOff after a secret rotation; auth-api token validation also failing intermittently.",
		root_cause: "The rotated secret was renamed in the secret store but the deployment still referenced the old name.",
		resolution: "Pointed both deployments at the new secret name, restarted pods, and added a pre-deploy check that referenced secrets exist.",
		outcome: "resolved", runbook_id: "config-error-crashloop",
		timeline: "Rotation 10:00 -> pods crash-looping 10:05 -> 'secret not found' in logs 10:12 -> fixed 10:30.",
	},

	// --- application ---
	{
		id: "seed-004", days_ago: 35, category: "application", severity: "SEV3", services: ["auth-api"],
		description: "auth-api p99 latency 4s, token validation slow, no errors.",
		root_cause: "Cold JWKS cache after a restart plus an upstream key endpoint responding slowly.",
		resolution: "Pre-warmed the JWKS cache on boot and added a 10 minute stale-while-revalidate window.",
		outcome: "resolved", runbook_id: "high-latency-on-auth",
		timeline: "Latency alert 09:15 -> cache hit rate 12% found at 09:40 -> warm-up shipped next day; cache refreshed manually at 09:55.",
	},
	{
		id: "seed-014", days_ago: 18, category: "application", severity: "SEV2", services: ["auth-api", "payments-api"],
		description: "Login latency 3x normal and login attempts at 4x baseline from many IPs; payments-api timing out on token checks.",
		root_cause: "Credential stuffing run saturated password hashing; legitimate logins queued behind it.",
		resolution: "Enabled per-IP and per-account rate limiting, blocked the offending ranges, and temporarily scaled auth-api.",
		outcome: "mitigated", runbook_id: "high-latency-on-auth",
		timeline: "Latency alert -> login rate anomaly seen in 15 min -> rate limits live at 30 min -> latency normal at 50 min.",
	},
	{
		id: "seed-015", days_ago: 66, category: "application", severity: "SEV2", services: ["payments-api"],
		description: "Customers charged twice; payments-api retries after client timeouts created duplicate captures.",
		root_cause: "Capture endpoint was not idempotent and the client retried on a 3s timeout while the first request was still processing.",
		resolution: "Added idempotency keys to captures, raised the client timeout, refunded duplicates, and added a duplicate-charge alert.",
		outcome: "resolved", runbook_id: null,
		timeline: "Support spike -> duplicate captures confirmed in 1 hour -> hotfix at 3 hours -> refunds finished next day.",
	},

	// --- network ---
	{
		id: "seed-005", days_ago: 48, category: "network", severity: "SEV2", services: ["notifications", "payments-api"],
		description: "TLS handshake failures calling notifications; 'certificate has expired' in payments-api logs.",
		root_cause: "Internal mTLS certificate for notifications expired; auto-renewal job had been failing silently for 30 days.",
		resolution: "Issued a new certificate manually, reloaded the service, fixed the renewal job and added an expiry alert at 14 days.",
		outcome: "resolved", runbook_id: "tls-cert-expiry",
		timeline: "Handshake error alert 06:00 -> expired cert identified in 10 min -> reissued and reloaded by 35 min.",
	},
	{
		id: "seed-016", days_ago: 29, category: "network", severity: "SEV2", services: ["auth-api", "payments-api", "notifications"],
		description: "Intermittent 'no such host' / NXDOMAIN errors across auth-api, payments-api and notifications; targets healthy when checked directly.",
		root_cause: "Cluster DNS pods were CPU throttled after a config change raised the search-path lookups per request (ndots).",
		resolution: "Rolled back the DNS config, scaled CoreDNS from 2 to 5 replicas, and added a node-local DNS cache.",
		outcome: "resolved", runbook_id: "dns-resolution-failure",
		timeline: "Scattered 5xx from three services -> lookups failing from pods in 20 min -> CoreDNS rollback at 45 min -> stable at 60 min.",
	},
	{
		id: "seed-017", days_ago: 72, category: "network", severity: "SEV3", services: ["orders-db", "payments-api"],
		description: "payments-api connection resets to orders-db replicas, a few percent of requests failing.",
		root_cause: "A security group change dropped idle connections after 5 minutes between the app subnet and the database subnet.",
		resolution: "Reverted the security group rule and enabled TCP keepalives on the client pool.",
		outcome: "resolved", runbook_id: null,
		timeline: "Error rate 3% -> connection resets in logs at 20 min -> rule reverted at 1 hour.",
	},

	// --- capacity ---
	{
		id: "seed-006", days_ago: 27, category: "capacity", severity: "SEV2", services: ["notifications"],
		description: "Notification delivery delayed 40 minutes; queue depth growing, consumers saturated.",
		root_cause: "Queue backlog from a marketing blast tripling traffic with the consumer pool fixed at 4 workers.",
		resolution: "Scaled consumers to 16, throttled the blast sender, then drained the backlog; autoscaling on queue depth added.",
		outcome: "mitigated", runbook_id: "queue-backlog",
		timeline: "Delay alert at 40 min lag -> blast identified at 50 min -> scaled at 55 min -> drained by 2 hours.",
	},
	{
		id: "seed-008", days_ago: 75, category: "capacity", severity: "SEV3", services: ["search"],
		description: "search memory climbing to OOM kills every few hours.",
		root_cause: "Unbounded query-result cache in search growing with unique queries.",
		resolution: "Added an LRU cap of 10k entries and a TTL; memory stabilised.",
		outcome: "resolved", runbook_id: "memory-leak-oom",
		timeline: "Restart-count alert -> sawtooth memory chart reviewed next morning -> cache cap deployed same day.",
	},
	{
		id: "seed-018", days_ago: 45, category: "capacity", severity: "SEV1", services: ["orders-db", "payments-api"],
		description: "orders-db went read-only: 'No space left on device'. payments-api writes failing.",
		root_cause: "An inactive replication slot retained WAL until the data volume filled.",
		resolution: "Dropped the dead slot, freed WAL, expanded the volume by 40%, and added a disk usage alert at 80% and a slot-lag alert.",
		outcome: "resolved", runbook_id: "disk-full",
		timeline: "Write failures page at 03:12 -> disk 100% found at 03:20 -> slot dropped at 03:40 -> writes restored at 03:55.",
	},
	{
		id: "seed-019", days_ago: 14, category: "capacity", severity: "SEV2", services: ["search", "orders-db"],
		description: "search latency spike and orders-db CPU at 90% right after the cache cluster restarted.",
		root_cause: "Cache restart emptied all keys and every request hit the backend at once (cache stampede) with synchronized TTLs.",
		resolution: "Enabled request coalescing, warmed top keys, added TTL jitter, and rate limited the expensive endpoint until recovery.",
		outcome: "resolved", runbook_id: "cache-stampede",
		timeline: "Hit rate dropped from 94% to 20% at 11:02 -> coalescing enabled 11:25 -> hit rate recovered by 11:50.",
	},

	// --- dependency ---
	{
		id: "seed-007", days_ago: 60, category: "dependency", severity: "SEV2", services: ["search"],
		description: "search returning empty results and timeouts; upstream indexer dependency returning 503.",
		root_cause: "Third-party indexing provider outage; search had no fallback or circuit breaker.",
		resolution: "Enabled the stale-index fallback, opened a circuit breaker, and waited for the provider to recover.",
		outcome: "mitigated", runbook_id: "upstream-dependency-outage",
		timeline: "Empty-result complaints -> provider status page confirmed outage at 15 min -> fallback on at 30 min -> provider recovered after 3 hours.",
	},
	{
		id: "seed-020", days_ago: 22, category: "dependency", severity: "SEV1", services: ["payments-api"],
		description: "payments-api 38% errors and 30s timeouts calling the card processor; processor status page reports an outage.",
		root_cause: "Card processor major outage. Our client retried 5 times with no circuit breaker, amplifying load and latency.",
		resolution: "Lowered retries to 1 with backoff, opened the circuit breaker, queued payments for later capture, and communicated status to support.",
		outcome: "mitigated", runbook_id: "upstream-dependency-outage",
		timeline: "5xx page -> processor outage confirmed at 8 min -> retries lowered at 20 min -> processor recovered after 2 hours.",
	},
	{
		id: "seed-021", days_ago: 52, category: "dependency", severity: "SEV3", services: ["notifications"],
		description: "Email delivery slow and failing with 429s from the email provider.",
		root_cause: "Provider throttled our account after a send spike; consumers kept retrying immediately.",
		resolution: "Added exponential backoff, lowered the send rate to the provider limit, and requested a higher quota.",
		outcome: "resolved", runbook_id: "upstream-dependency-outage",
		timeline: "Delivery delay alert -> 429s found in 10 min -> rate lowered at 25 min -> caught up in 1.5 hours.",
	},
	{
		id: "seed-022", days_ago: 80, category: "dependency", severity: "SEV1", services: ["auth-api"],
		description: "Logins failing for all SSO users; auth-api timeouts calling the external identity provider.",
		root_cause: "The identity provider had a regional outage; auth-api had no cached fallback for session validation.",
		resolution: "Extended session lifetimes, enabled cached validation for existing sessions, and waited for the provider to recover.",
		outcome: "mitigated", runbook_id: "upstream-dependency-outage",
		timeline: "Login failure page -> provider incident confirmed at 12 min -> cached validation on at 40 min -> provider recovered after 90 min.",
	},
];
