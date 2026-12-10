import type { Classification } from "./classify";
import { SEED_INCIDENTS } from "./seed-incidents";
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
	runbook_id?: string | null;
	timeline?: string | null;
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
	runbook_id?: string;
	timeline?: string;
}

export interface SimilarQuery {
	category: Classification["category"] | string;
	services: string[];
	limit?: number;
}

const DAY = 86_400_000;

export { SEED_INCIDENTS } from "./seed-incidents";
export type { SeedIncident } from "./seed-incidents";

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
	// Added with the richer seed data: the runbook that applied and a one-line timeline.
	if (!cols.some((c) => c.name === "runbook_id")) sql`ALTER TABLE incidents ADD COLUMN runbook_id TEXT`;
	if (!cols.some((c) => c.name === "timeline")) sql`ALTER TABLE incidents ADD COLUMN timeline TEXT`;
}

/**
 * Make the seed incidents match the code: upsert every seed and drop seed rows that no longer exist.
 * Rows recorded by real sessions (ids that do not start with "seed-") are never touched, so seed changes
 * ship with a deploy without wiping history. Returns the number of seeds written.
 */
export function syncSeeds(sql: SqlTag, now = Date.now()): number {
	for (const s of SEED_INCIDENTS) {
		sql`INSERT OR REPLACE INTO incidents (id, created_at, description, category, severity, services, root_cause, resolution, outcome, owner, runbook_id, timeline)
			VALUES (${s.id}, ${now - s.days_ago * DAY}, ${s.description}, ${s.category}, ${s.severity},
				${JSON.stringify(s.services)}, ${s.root_cause}, ${s.resolution}, ${s.outcome}, NULL, ${s.runbook_id}, ${s.timeline})`;
	}
	const keep = new Set(SEED_INCIDENTS.map((s) => s.id));
	for (const r of sql<{ id: string }>`SELECT id FROM incidents WHERE id LIKE 'seed-%'`) {
		if (!keep.has(r.id)) sql`DELETE FROM incidents WHERE id = ${r.id}`;
	}
	return SEED_INCIDENTS.length;
}

/** Delete every incident (seed and user-recorded) and restore the seed set. Returns rows removed. */
export function resetHistory(sql: SqlTag, now = Date.now()): { removed: number; seeded: number } {
	const [row] = sql<{ n: number }>`SELECT COUNT(*) AS n FROM incidents`;
	sql`DELETE FROM incidents`;
	return { removed: row?.n ?? 0, seeded: syncSeeds(sql, now) };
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
			...(r.runbook_id ? { runbook_id: r.runbook_id } : {}), ...(r.timeline ? { timeline: r.timeline } : {}),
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
