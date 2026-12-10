import { KNOWN_SERVICES } from "./classify";

export type ServiceStatus = "healthy" | "degraded" | "down";

export interface ServiceHealth {
	service: string;
	status: ServiceStatus;
	latencyMs: number;
	errorRate: number;
	lastDeploy: string;
	notes: string;
	/** Situation-specific numbers (pool usage, queue depth, memory, ...). */
	metrics?: Metrics;
}

type Metrics = Record<string, string | number>;
type Entry = Omit<ServiceHealth, "service">;

// Deploy times are relative to the current UTC day, so "recent" stays recent but responses
// are still deterministic within a day. The tables hold tokens and the date is resolved per
// request: Workers freeze the clock at module load, so `new Date()` here would be 1970.
type DeployToken = "recent" | "older" | "stale";
const DEPLOY_DAYS_AGO: Record<DeployToken, [days: number, hh: number, mm: number]> = {
	recent: [1, 9, 42],
	older: [6, 14, 10],
	stale: [23, 16, 30],
};
function resolveDeploy(token: string, now = new Date()): string {
	const spec = DEPLOY_DAYS_AGO[token as DeployToken];
	if (!spec) return token; // already a timestamp
	const [days, hh, mm] = spec;
	const d = new Date(now);
	d.setUTCHours(hh, mm, 0, 0);
	d.setUTCDate(d.getUTCDate() - days);
	return d.toISOString();
}

type Svc = (typeof KNOWN_SERVICES)[number];
type Patch = Partial<Omit<Entry, "metrics">> & { metrics?: Metrics };

/** Healthy baseline for every service, including the normal-looking metrics each one reports. */
const NORMAL: Record<Svc, Entry> = {
	"auth-api": {
		status: "healthy", latencyMs: 42, errorRate: 0.002, lastDeploy: "recent",
		notes: "Operating normally.",
		metrics: { p95Ms: 85, jwksCacheHitPct: 96, tokenStoreLatencyMs: 4, loginsPerMin: 900 },
	},
	"payments-api": {
		status: "healthy", latencyMs: 120, errorRate: 0.004, lastDeploy: "recent",
		notes: "Operating normally.",
		metrics: { p95Ms: 210, "5xxPct": 0.4, upstreamTimeouts: 0, cardProcessor: "operational" },
	},
	"orders-db": {
		status: "healthy", latencyMs: 12, errorRate: 0, lastDeploy: "stale",
		notes: "Operating normally. Connection pool healthy.",
		metrics: { connectionsInUse: 23, connectionsMax: 100, cpuPct: 28, diskUsedPct: 54, p95QueryMs: 14, replicationLagSec: 0 },
	},
	search: {
		status: "healthy", latencyMs: 85, errorRate: 0.001, lastDeploy: "older",
		notes: "Operating normally.",
		metrics: { p95Ms: 160, memoryUsedPct: 61, cacheHitPct: 94, restartsLast6h: 0 },
	},
	notifications: {
		status: "healthy", latencyMs: 60, errorRate: 0.003, lastDeploy: "older",
		notes: "Operating normally. Queue depth within normal range.",
		metrics: { queueDepth: 900, oldestMessageAgeMin: 0, consumers: 8, deliveriesPerSec: 140 },
	},
};

const ov = (svc: Svc, patch: Patch): Entry => ({ ...NORMAL[svc], ...patch, metrics: { ...NORMAL[svc].metrics, ...patch.metrics } });

/**
 * What monitoring would show for each kind of incident. Scenario ids match the runbook ids, so the workflow can
 * pick the scenario that fits the runbook it matched. Services not listed in a scenario are healthy.
 */
const SCENARIOS: Record<string, Partial<Record<Svc, Entry>>> = {
	healthy: {},

	"db-connection-exhaustion": {
		"orders-db": ov("orders-db", {
			status: "degraded", latencyMs: 1480, errorRate: 0.09,
			notes: "Connection pool near saturation: 98/100 connections in use, 41 idle in transaction, clients queueing. CPU is normal, so this is not load.",
			metrics: { connectionsInUse: 98, idleInTransaction: 41, waitingClients: 63, p95QueryMs: 1420, cpuPct: 34, topClient: "batch-reconciler" },
		}),
		"payments-api": ov("payments-api", {
			status: "degraded", latencyMs: 2350, errorRate: 0.18, lastDeploy: "older",
			notes: "Elevated 5xx (18%). Timeouts acquiring orders-db connections (2s connect timeout). Not correlated with a deploy.",
			metrics: { p95Ms: 4100, "5xxPct": 18, upstreamTimeouts: 412, upstream: "orders-db" },
		}),
	},

	"high-5xx-after-deploy": {
		"payments-api": ov("payments-api", {
			status: "degraded", latencyMs: 1900, errorRate: 0.21, lastDeploy: "recent",
			notes: "5xx jumped from 0.4% to 21% within 3 minutes of release v2.31.0. Dependencies (orders-db, auth-api) are healthy, so the release is the likely cause.",
			metrics: { "5xxPct": 21, release: "v2.31.0", previousRelease: "v2.30.4", minutesFromDeployToErrors: 3, topError: "NullPointerException in RefundHandler", rollbackAvailable: "yes" },
		}),
	},

	"high-latency-on-auth": {
		"auth-api": ov("auth-api", {
			status: "degraded", latencyMs: 3900, errorRate: 0.012,
			notes: "p99 latency 3.9s with few errors. JWKS cache hit rate collapsed to 12% (normally 96%) and the token store is slow, so every request refetches keys.",
			metrics: { p95Ms: 2900, jwksCacheHitPct: 12, tokenStoreLatencyMs: 640, loginsPerMin: 940 },
		}),
		"payments-api": ov("payments-api", {
			status: "degraded", latencyMs: 410, errorRate: 0.02,
			notes: "Slightly slow: waiting on auth-api token validation. No errors of its own.",
			metrics: { p95Ms: 1300, authWaitPct: 68 },
		}),
	},

	"tls-cert-expiry": {
		notifications: ov("notifications", {
			status: "down", latencyMs: 0, errorRate: 0.97,
			notes: "Callers fail TLS handshakes: the service certificate expired 2 days ago. The service process itself is running.",
			metrics: { certExpiredDaysAgo: 2, handshakeFailuresPerMin: 1900, renewalJob: "failing since 32 days ago (ACME DNS challenge)", queueDepth: 5200 },
		}),
		"payments-api": ov("payments-api", {
			status: "degraded", latencyMs: 980, errorRate: 0.31,
			notes: "Receipt calls to notifications fail with 'certificate has expired'; checkout itself still works.",
			metrics: { "5xxPct": 31, failedReceiptCalls: 880, upstream: "notifications" },
		}),
	},

	"queue-backlog": {
		notifications: ov("notifications", {
			status: "degraded", latencyMs: 2700, errorRate: 0.05,
			notes: "Delivery delayed about 41 minutes. Queue depth is 200x normal: producers outpace the 4-worker consumer pool, which is at its configured maximum.",
			metrics: { queueDepth: 184000, oldestMessageAgeMin: 41, producePerSec: 520, deliveriesPerSec: 140, consumers: 4, consumersMax: 4, deadLetterCount: 12 },
		}),
	},

	"cache-stampede": {
		search: ov("search", {
			status: "degraded", latencyMs: 1650, errorRate: 0.07,
			notes: "Cache hit rate fell from 94% to 21% right after a cache restart; every request is recomputed against the backend.",
			metrics: { p95Ms: 3200, cacheHitPct: 21, backendQps: 6800, cacheUptimeMin: 6 },
		}),
		"orders-db": ov("orders-db", {
			status: "degraded", latencyMs: 780, errorRate: 0.03,
			notes: "CPU at 92% from a sevenfold jump in query rate; connections still have headroom.",
			metrics: { cpuPct: 92, queriesPerSec: 7200, baselineQueriesPerSec: 1100, connectionsInUse: 71, p95QueryMs: 640 },
		}),
	},

	"upstream-dependency-outage": {
		"payments-api": ov("payments-api", {
			status: "degraded", latencyMs: 5100, errorRate: 0.38,
			notes: "Calls to the third-party card processor time out after 30s; the provider reports a major outage. No circuit breaker has tripped and each request retries 5 times, adding load.",
			metrics: { p95Ms: 31000, "5xxPct": 38, upstreamTimeouts: 2100, cardProcessor: "major outage (provider status page)", circuitBreaker: "closed", retriesPerRequest: 5 },
		}),
	},

	"disk-full": {
		"orders-db": ov("orders-db", {
			status: "degraded", latencyMs: 340, errorRate: 0.64,
			notes: "Volume is 100% full: writes fail with 'No space left on device' and the primary went read-only. Reads still work. WAL is 412 GB, held by an inactive replication slot.",
			metrics: { diskUsedPct: 100, diskFreeMB: 0, walSizeGB: 412, inactiveReplicationSlots: 1, mode: "read-only", replicationLagSec: 5400 },
		}),
		"payments-api": ov("payments-api", {
			status: "degraded", latencyMs: 520, errorRate: 0.52,
			notes: "Write operations fail because orders-db is read-only; read-only endpoints still succeed.",
			metrics: { "5xxPct": 52, failedWrites: 3100, upstream: "orders-db" },
		}),
	},

	"memory-leak-oom": {
		search: ov("search", {
			status: "degraded", latencyMs: 940, errorRate: 0.06,
			notes: "Memory at 97% of the 2 GB limit and growing about 310 MB/hour; pods were OOMKilled 7 times in 6 hours and each restart drops in-flight requests.",
			metrics: { memoryUsedPct: 97, memoryLimitMB: 2048, heapGrowthMBPerHour: 310, restartsLast6h: 7, lastTermination: "OOMKilled", cacheEntries: 2400000, gcPausePct: 22 },
		}),
	},

	"dns-resolution-failure": {
		"auth-api": ov("auth-api", {
			status: "degraded", latencyMs: 1800, errorRate: 0.22,
			notes: "22% of calls fail with 'no such host' resolving internal service names. The service itself is healthy.",
			metrics: { dnsFailurePct: 22, dnsLookupP99Ms: 2400 },
		}),
		"payments-api": ov("payments-api", {
			status: "degraded", latencyMs: 1500, errorRate: 0.15,
			notes: "Intermittent 'getaddrinfo ENOTFOUND' reaching orders-db and notifications.",
			metrics: { dnsFailurePct: 17, dnsLookupP99Ms: 2400, "5xxPct": 15 },
		}),
		notifications: ov("notifications", {
			status: "degraded", latencyMs: 900, errorRate: 0.19,
			notes: "Provider lookups fail intermittently with SERVFAIL.",
			metrics: { dnsFailurePct: 19, dnsLookupP99Ms: 2400 },
		}),
		"orders-db": ov("orders-db", {
			notes: "Healthy and reachable by IP. Clients report name resolution failures, so the database itself is not at fault.",
			metrics: { reachableByIp: "yes", resolverRestarts: 5 },
		}),
	},

	"slow-queries-lock-contention": {
		"orders-db": ov("orders-db", {
			status: "degraded", latencyMs: 2600, errorRate: 0.04,
			notes: "Connections are fine (54/100) but 28 queries are waiting on locks held by the nightly reconciliation job, which is doing a sequential scan on the orders table.",
			metrics: { connectionsInUse: 54, longestQuerySec: 412, lockWaiters: 28, blockedBy: "reconciliation job", seqScansPerMin: 940, p95QueryMs: 2300, replicationLagSec: 38 },
		}),
		"payments-api": ov("payments-api", {
			status: "degraded", latencyMs: 1100, errorRate: 0.03,
			notes: "Slow order lookups; occasional timeouts waiting on orders-db.",
			metrics: { p95Ms: 2400, upstream: "orders-db" },
		}),
	},

	"config-error-crashloop": {
		"auth-api": ov("auth-api", {
			status: "down", latencyMs: 0, errorRate: 1, lastDeploy: "recent",
			notes: "No healthy pods: all 3 are in CrashLoopBackOff since the latest deploy. Startup fails on a missing required environment variable.",
			metrics: { podsReady: "0/3", restarts: 19, lastExit: "exit 1: missing required env JWT_ISSUER_URL", crashLoopBackOff: "yes" },
		}),
		"payments-api": ov("payments-api", {
			status: "degraded", latencyMs: 700, errorRate: 0.27,
			notes: "Token validation requests to auth-api are failing.",
			metrics: { "5xxPct": 27, upstream: "auth-api" },
		}),
	},

	// Legacy whole-system outage, kept for manual testing.
	outage: {
		"payments-api": ov("payments-api", { status: "down", latencyMs: 0, errorRate: 1, notes: "Health check failing: all requests returning 503. Upstream orders-db unreachable." }),
		"orders-db": ov("orders-db", { status: "down", latencyMs: 0, errorRate: 1, notes: "Not accepting connections: pool exhausted (100/100) and primary unresponsive.", metrics: { connectionsInUse: 100 } }),
	},
};

// Names used before scenarios matched runbooks
const ALIASES: Record<string, string> = { default: "db-connection-exhaustion", degraded: "db-connection-exhaustion" };

export const SCENARIO_IDS = Object.keys(SCENARIOS);

/** The scenario to simulate for an incident: the matched runbook's scenario, or a healthy system if none matched. */
export function scenarioForRunbook(runbookId?: string): string {
	return runbookId && runbookId in SCENARIOS ? runbookId : "healthy";
}

export function listServices(): string[] {
	return [...KNOWN_SERVICES];
}

export function getServiceHealth(name: string, scenario = "default"): ServiceHealth | undefined {
	if (!(KNOWN_SERVICES as readonly string[]).includes(name)) return undefined;
	const id = ALIASES[scenario] ?? scenario;
	const table = SCENARIOS[id] ?? SCENARIOS[ALIASES.default];
	const entry = table[name as Svc] ?? NORMAL[name as Svc];
	return { service: name, ...entry, lastDeploy: resolveDeploy(entry.lastDeploy) };
}

/** Handles /mock/* requests. Returns undefined when the path is not a mock route. */
export function handleMockRequest(request: Request): Response | undefined {
	const url = new URL(request.url);
	if (url.pathname !== "/mock" && !url.pathname.startsWith("/mock/")) return undefined;
	if (request.method !== "GET") return Response.json({ error: "method not allowed" }, { status: 405 });

	const path = url.pathname.replace(/\/+$/, "");
	if (path === "/mock/services") return Response.json({ services: listServices() });

	const m = path.match(/^\/mock\/services\/([^/]+)\/health$/);
	if (m) {
		const name = decodeURIComponent(m[1]);
		const scenario = url.searchParams.get("scenario") ?? "default";
		const health = getServiceHealth(name, scenario);
		if (!health) return Response.json({ error: `unknown service: ${name}` }, { status: 404 });
		return Response.json(health);
	}
	return Response.json({ error: "not found" }, { status: 404 });
}
