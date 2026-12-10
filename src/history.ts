import type { Classification } from "./classify";
import { MAX_FIELD_CHARS, sanitizeText } from "./prompt-safety";

/** Minimal shape of Agent's `this.sql` tagged template, so this module stays testable. */
export type SqlTag = <T = Record<string, string | number | boolean | null>>(
	strings: TemplateStringsArray,
	...values: (string | number | boolean | null)[]
) => T[];

export type Outcome = "resolved" | "mitigated" | "unresolved" | "open";

export interface IncidentRow {
	id: string;
	created_at: number;
	description: string;
	category: string;
	severity: string;
	services: string; // JSON array
	root_cause: string | null;
	resolution: string | null;
	outcome: Outcome;
}

export interface SimilarIncident {
	id: string;
	description: string;
	category: string;
	severity: string;
	services: string[];
	root_cause: string;
	resolution: string;
	outcome: Outcome;
	created_at: number;
	score: number;
}

export interface SimilarQuery {
	category: Classification["category"] | string;
	services: string[];
	limit?: number;
}

const DAY = 86_400_000;

export interface SeedIncident extends Omit<IncidentRow, "created_at" | "services"> {
	days_ago: number;
	services: string[];
}

export const SEED_INCIDENTS: SeedIncident[] = [
	{
		id: "seed-001", days_ago: 6, category: "database", severity: "SEV2", services: ["orders-db", "payments-api"],
		description: "payments-api timing out; orders-db reports 'too many connections' and checkout error rate climbing.",
		root_cause: "Connection pool exhaustion on orders-db after a batch job opened long-lived connections without releasing them.",
		resolution: "Killed idle-in-transaction sessions, restarted the batch job with a bounded pool (max 20), raised max_connections temporarily.",
		outcome: "resolved",
	},
	{
		id: "seed-002", days_ago: 21, category: "database", severity: "SEV1", services: ["orders-db", "auth-api"],
		description: "orders-db connection errors, auth-api login failures, pool wait times above 30s.",
		root_cause: "Connection leak in a new orders client release: connections were not returned on the error path.",
		resolution: "Rolled back the orders client release, drained and recycled the pool, added a pool-saturation alert at 80%.",
		outcome: "resolved",
	},
	{
		id: "seed-003", days_ago: 12, category: "deploy", severity: "SEV2", services: ["payments-api"],
		description: "payments-api 5xx spike (about 18%) starting right after the 14:05 deploy.",
		root_cause: "Deploy v2.31 introduced a null dereference on refunds with missing metadata.",
		resolution: "Rolled back to v2.30 and shipped a fix with a regression test the next day.",
		outcome: "resolved",
	},
	{
		id: "seed-004", days_ago: 35, category: "application", severity: "SEV3", services: ["auth-api"],
		description: "auth-api p99 latency 4s, token validation slow, no errors.",
		root_cause: "Cold JWKS cache after a restart plus an upstream key endpoint responding slowly.",
		resolution: "Pre-warmed the JWKS cache on boot and added a 10 minute stale-while-revalidate window.",
		outcome: "resolved",
	},
	{
		id: "seed-005", days_ago: 48, category: "network", severity: "SEV2", services: ["notifications", "payments-api"],
		description: "TLS handshake failures calling notifications; 'certificate has expired' in payments-api logs.",
		root_cause: "Internal mTLS certificate for notifications expired; auto-renewal job had been failing silently for 30 days.",
		resolution: "Issued a new certificate manually, reloaded the service, fixed the renewal job and added an expiry alert at 14 days.",
		outcome: "resolved",
	},
	{
		id: "seed-006", days_ago: 27, category: "capacity", severity: "SEV2", services: ["notifications"],
		description: "Notification delivery delayed 40 minutes; queue depth growing, consumers saturated.",
		root_cause: "Queue backlog from a marketing blast tripling traffic with the consumer pool fixed at 4 workers.",
		resolution: "Scaled consumers to 16, throttled the blast sender, then drained the backlog; autoscaling on queue depth added.",
		outcome: "mitigated",
	},
	{
		id: "seed-007", days_ago: 60, category: "dependency", severity: "SEV2", services: ["search", "orders-db"],
		description: "search returning empty results and timeouts; upstream indexer dependency returning 503.",
		root_cause: "Third-party indexing provider outage; search had no fallback or circuit breaker.",
		resolution: "Enabled the stale-index fallback, opened a circuit breaker, and waited for the provider to recover.",
		outcome: "mitigated",
	},
	{
		id: "seed-008", days_ago: 75, category: "capacity", severity: "SEV3", services: ["search"],
		description: "search memory climbing to OOM kills every few hours.",
		root_cause: "Unbounded query-result cache in search growing with unique queries.",
		resolution: "Added an LRU cap of 10k entries and a TTL; memory stabilised.",
		outcome: "resolved",
	},
	{
		id: "seed-009", days_ago: 90, category: "deploy", severity: "SEV3", services: ["auth-api", "search"],
		description: "auth-api and search failing config load after deploy: missing env var.",
		root_cause: "New required environment variable not set in the production config during rollout.",
		resolution: "Set the variable, redeployed, and added a startup config validation check to the pipeline.",
		outcome: "resolved",
	},
	{
		id: "seed-010", days_ago: 3, category: "database", severity: "SEV3", services: ["orders-db"],
		description: "orders-db slow queries; lock waits on the orders table during nightly reconciliation.",
		root_cause: "Reconciliation job holding table locks on a missing index scan.",
		resolution: "Added the missing index and moved reconciliation to a read replica. Not fully confirmed under peak load.",
		outcome: "unresolved",
	},
];

export const MAX_DESCRIPTION_CHARS = 2000;

export function ensureSchema(sql: SqlTag): void {
	sql`CREATE TABLE IF NOT EXISTS incidents (
		id TEXT PRIMARY KEY,
		created_at INTEGER NOT NULL,
		description TEXT NOT NULL,
		category TEXT NOT NULL,
		severity TEXT NOT NULL,
		services TEXT NOT NULL DEFAULT '[]',
		root_cause TEXT,
		resolution TEXT,
		outcome TEXT NOT NULL DEFAULT 'open'
	)`;
	// Added after the first deploy: which chat session recorded the incident (only that session may resolve it).
	// Existing rows get NULL, which matches no session, so legacy rows can no longer be modified.
	const cols = sql<{ name: string }>`PRAGMA table_info(incidents)`;
	if (!cols.some((c) => c.name === "owner")) sql`ALTER TABLE incidents ADD COLUMN owner TEXT`;
}

export function seedIfEmpty(sql: SqlTag, now = Date.now()): number {
	const [row] = sql<{ n: number }>`SELECT COUNT(*) AS n FROM incidents`;
	if (row && row.n > 0) return 0;
	for (const s of SEED_INCIDENTS) {
		sql`INSERT INTO incidents (id, created_at, description, category, severity, services, root_cause, resolution, outcome)
			VALUES (${s.id}, ${now - s.days_ago * DAY}, ${s.description}, ${s.category}, ${s.severity},
				${JSON.stringify(s.services)}, ${s.root_cause}, ${s.resolution}, ${s.outcome})`;
	}
	return SEED_INCIDENTS.length;
}

/** Delete every incident (seed and user-recorded) and restore the seed set. Returns rows removed. */
export function resetHistory(sql: SqlTag, now = Date.now()): { removed: number; seeded: number } {
	const [row] = sql<{ n: number }>`SELECT COUNT(*) AS n FROM incidents`;
	sql`DELETE FROM incidents`;
	return { removed: row?.n ?? 0, seeded: seedIfEmpty(sql, now) };
}

export function saveIncident(
	sql: SqlTag,
	inc: { id: string; owner: string; description: string; category: string; severity: string; services: string[]; createdAt?: number },
): void {
	// Stored text is later fed to other sessions' prompts: clean and cap it on the way in (and it is delimited as untrusted data on the way out).
	sql`INSERT OR REPLACE INTO incidents (id, created_at, description, category, severity, services, root_cause, resolution, outcome, owner)
		VALUES (${inc.id}, ${inc.createdAt ?? Date.now()}, ${sanitizeText(inc.description, MAX_DESCRIPTION_CHARS)}, ${inc.category}, ${inc.severity},
			${JSON.stringify(inc.services)}, NULL, NULL, 'open', ${inc.owner})`;
}

export function resolveIncident(
	sql: SqlTag,
	id: string,
	owner: string,
	r: { rootCause: string; resolution: string; outcome: Exclude<Outcome, "open"> },
): boolean {
	// Only the session that recorded an incident may resolve it. Unknown id and wrong owner look the same to the caller.
	const existing = sql<{ id: string }>`SELECT id FROM incidents WHERE id = ${id} AND owner = ${owner}`;
	if (existing.length === 0) return false;
	sql`UPDATE incidents SET root_cause = ${sanitizeText(r.rootCause, MAX_FIELD_CHARS)}, resolution = ${sanitizeText(r.resolution, MAX_FIELD_CHARS)}, outcome = ${r.outcome} WHERE id = ${id} AND owner = ${owner}`;
	return true;
}

function parseServices(raw: string): string[] {
	try {
		const v = JSON.parse(raw);
		return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
	} catch {
		return [];
	}
}

/** Pure ranking: service overlap (weighted 10), then category match (5), then recency (0..1). */
export function rankIncidents(rows: IncidentRow[], q: SimilarQuery, now = Date.now()): SimilarIncident[] {
	const wanted = new Set(q.services);
	const out: SimilarIncident[] = [];
	for (const r of rows) {
		if (!r.root_cause || (r.outcome !== "resolved" && r.outcome !== "mitigated")) continue;
		const services = parseServices(r.services);
		const overlap = services.filter((s) => wanted.has(s)).length;
		const categoryMatch = r.category === q.category ? 1 : 0;
		if (overlap === 0 && categoryMatch === 0) continue;
		const ageDays = Math.max(0, (now - r.created_at) / DAY);
		const recency = 1 / (1 + ageDays / 30);
		const score = Math.round((overlap * 10 + categoryMatch * 5 + recency) * 100) / 100;
		out.push({
			id: r.id, description: r.description, category: r.category, severity: r.severity, services,
			root_cause: r.root_cause, resolution: r.resolution ?? "", outcome: r.outcome,
			created_at: r.created_at, score,
		});
	}
	out.sort((a, b) => b.score - a.score || b.created_at - a.created_at);
	return out.slice(0, q.limit ?? 3);
}

export function findSimilarIncidents(sql: SqlTag, q: SimilarQuery): SimilarIncident[] {
	const rows = sql<IncidentRow>`SELECT * FROM incidents
		WHERE root_cause IS NOT NULL AND outcome IN ('resolved', 'mitigated')`;
	return rankIncidents(rows, q);
}
