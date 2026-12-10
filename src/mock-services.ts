import { KNOWN_SERVICES } from "./classify";

export type ServiceStatus = "healthy" | "degraded" | "down";

export interface ServiceHealth {
	service: string;
	status: ServiceStatus;
	latencyMs: number;
	errorRate: number;
	lastDeploy: string;
	notes: string;
}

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
const DEPLOYS: Record<DeployToken, DeployToken> = { recent: "recent", older: "older", stale: "stale" };

const BASE: Record<string, Entry> = {
	"auth-api": {
		status: "healthy",
		latencyMs: 42,
		errorRate: 0.002,
		lastDeploy: DEPLOYS.recent,
		notes: "Operating normally. Deployed v2.14.0 recently (token refresh change); no regressions observed.",
	},
	"payments-api": {
		status: "degraded",
		latencyMs: 2350,
		errorRate: 0.18,
		lastDeploy: DEPLOYS.recent,
		notes:
			"Elevated 5xx (18%). Timeouts calling orders-db (upstream connect timeout after 2s). Errors began shortly after the latest deploy.",
	},
	"orders-db": {
		status: "degraded",
		latencyMs: 1480,
		errorRate: 0.09,
		lastDeploy: DEPLOYS.stale,
		notes:
			"Connection pool near saturation: 98/100 connections in use, queries queueing. p95 query latency high; waiting clients timing out.",
	},
	search: {
		status: "healthy",
		latencyMs: 85,
		errorRate: 0.001,
		lastDeploy: DEPLOYS.older,
		notes: "Operating normally.",
	},
	notifications: {
		status: "healthy",
		latencyMs: 60,
		errorRate: 0.003,
		lastDeploy: DEPLOYS.older,
		notes: "Operating normally. Queue depth within normal range.",
	},
};

const HEALTHY: Record<string, Entry> = {
	"auth-api": { ...BASE["auth-api"] },
	"payments-api": {
		status: "healthy",
		latencyMs: 120,
		errorRate: 0.004,
		lastDeploy: DEPLOYS.recent,
		notes: "Operating normally.",
	},
	"orders-db": {
		status: "healthy",
		latencyMs: 12,
		errorRate: 0,
		lastDeploy: DEPLOYS.stale,
		notes: "Connection pool healthy: 23/100 connections in use.",
	},
	search: { ...BASE.search },
	notifications: { ...BASE.notifications },
};

const OUTAGE: Record<string, Entry> = {
	...BASE,
	"payments-api": {
		status: "down",
		latencyMs: 0,
		errorRate: 1,
		lastDeploy: DEPLOYS.recent,
		notes: "Health check failing: all requests returning 503. Upstream orders-db unreachable.",
	},
	"orders-db": {
		status: "down",
		latencyMs: 0,
		errorRate: 1,
		lastDeploy: DEPLOYS.stale,
		notes: "Not accepting connections: pool exhausted (100/100) and primary unresponsive.",
	},
};

const SCENARIOS: Record<string, Record<string, Entry>> = {
	default: BASE,
	degraded: BASE,
	healthy: HEALTHY,
	outage: OUTAGE,
};

export function listServices(): string[] {
	return [...KNOWN_SERVICES];
}

export function getServiceHealth(name: string, scenario = "default"): ServiceHealth | undefined {
	const table = SCENARIOS[scenario] ?? SCENARIOS.default;
	const entry = table[name];
	return entry ? { service: name, ...entry, lastDeploy: resolveDeploy(entry.lastDeploy) } : undefined;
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
