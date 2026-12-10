import { DurableObject } from "cloudflare:workers";
import {
	ensureSchema,
	findSimilarIncidents,
	resetHistory,
	resolveIncident,
	saveIncident,
	seedIfEmpty,
	type Outcome,
	type SimilarIncident,
	type SimilarQuery,
	type SqlTag,
} from "./history";

/**
 * One shared incident-history store (a SQLite-backed Durable Object).
 *
 * Chat sessions each get their own TriageAgent instance, but they all read and write
 * incident history here, so an outcome recorded in one session is available as
 * precedent to every other session.
 */
export class IncidentHistory extends DurableObject<Env> {
	private readonly db: SqlTag;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		const sql = ctx.storage.sql;
		this.db = ((strings: TemplateStringsArray, ...values: unknown[]) =>
			sql.exec(strings.join("?"), ...values).toArray()) as unknown as SqlTag;
		ctx.blockConcurrencyWhile(async () => {
			ensureSchema(this.db);
			seedIfEmpty(this.db);
		});
	}

	save(inc: { id: string; owner: string; description: string; category: string; severity: string; services: string[] }): void {
		saveIncident(this.db, inc);
	}

	/** `owner` is the chat session that recorded the incident; anyone else gets false. */
	resolve(id: string, owner: string, rootCause: string, resolution: string, outcome: Exclude<Outcome, "open">): boolean {
		return resolveIncident(this.db, id, owner, { rootCause, resolution, outcome });
	}

	similar(q: SimilarQuery): SimilarIncident[] {
		return findSimilarIncidents(this.db, q);
	}

	/** Wipe all incidents and restore the seed set (admin use). */
	reset(): { removed: number; seeded: number } {
		return resetHistory(this.db);
	}
}

/** The single shared history instance. */
export function historyStore(env: Env) {
	return env.HISTORY.get(env.HISTORY.idFromName("global"));
}
