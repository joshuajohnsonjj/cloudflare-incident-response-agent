import { runAi } from "./ai";
import { RUNBOOK_DATA } from "./runbooks-data";

export const EMBED_MODEL = "@cf/baai/bge-base-en-v1.5";

export interface Runbook {
	id: string;
	title: string;
	tags: string[];
	body: string;
}

export interface RunbookMatch {
	id: string;
	title: string;
	score: number;
	snippet: string;
}

export const RUNBOOKS: Runbook[] = RUNBOOK_DATA.map((r) => ({ ...r, tags: [...r.tags] }));

export async function embedTexts(ai: Ai, texts: string[]): Promise<number[][]> {
	const res = await runAi<{ data?: number[][] }>(ai, EMBED_MODEL, { text: texts }, { label: "embed", timeoutMs: 15_000, retries: 2 });
	if (!res.data || res.data.length !== texts.length) throw new Error("embedding failed");
	return res.data;
}

export async function seedRunbooks(env: Env): Promise<{ upserted: number }> {
	const vectors = await embedTexts(
		env.AI,
		RUNBOOKS.map((r) => `${r.title}\n${r.tags.join(", ")}\n${r.body}`),
	);
	await env.RUNBOOKS.upsert(
		RUNBOOKS.map((r, i) => ({
			id: r.id,
			values: vectors[i],
			metadata: { id: r.id, title: r.title, body: r.body },
		})),
	);
	return { upserted: RUNBOOKS.length };
}

export async function searchRunbooks(env: Env, query: string, topK = 3): Promise<RunbookMatch[]> {
	const [vector] = await embedTexts(env.AI, [query]);
	const res = await env.RUNBOOKS.query(vector, { topK, returnMetadata: "all" });
	return res.matches.map((m) => {
		const md = (m.metadata ?? {}) as { title?: string; body?: string };
		const body = md.body ?? "";
		return {
			id: m.id,
			title: md.title ?? m.id,
			score: m.score,
			snippet: body.length > 500 ? `${body.slice(0, 500)}...` : body,
		};
	});
}
