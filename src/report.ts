import { CLASSIFY_MODEL, type Classification } from "./classify";
import type { Evidence } from "./types";

export function buildReportMessages(description: string, c: Classification, e: Evidence) {
	const health = e.health
		.map((h) =>
			h.error
				? `- ${h.service}: UNKNOWN (${h.error})`
				: `- ${h.service}: ${h.status}, latency ${h.latencyMs}ms, error rate ${((h.errorRate ?? 0) * 100).toFixed(1)}%, last deploy ${h.lastDeploy}. ${h.notes ?? ""}`,
		)
		.join("\n");
	const runbooks = e.runbooks.map((r) => `### Runbook: ${r.title} (id ${r.id}, match ${r.score.toFixed(2)})\n${r.snippet}`).join("\n\n");
	const similar = e.similar
		.map((i) => `- ${i.id} [${i.category}, ${i.severity}, ${i.services.join(", ")}]: cause: ${i.root_cause} Fix: ${i.resolution}`)
		.join("\n");

	const system = `You are an incident-triage assistant writing an investigation report for an on-call engineer.
Use ONLY the evidence provided. Never invent metrics, services, commands or incident ids. If the evidence is thin or conflicting, say so.
Write markdown with exactly these sections:
## Assessment
2-3 sentences: most likely cause and confidence (high/medium/low), based on the evidence.
## Evidence
Bullets citing specific service health values, runbook titles and prior incident ids.
## Next steps
3-6 numbered, concrete actions, ordered by priority. Prefer steps from the matched runbooks and the fixes from similar past incidents.
Keep it under 300 words.`;

	const user = `Incident report from the engineer:
${description}

Classification: ${c.category}, ${c.severity}, services: ${c.services.join(", ") || "none identified"}. ${c.summary}

Service health checks:
${health || "(none)"}

Matched runbooks:
${runbooks || "(none)"}

Similar past incidents:
${similar || "(none)"}`;

	return [
		{ role: "system" as const, content: system },
		{ role: "user" as const, content: user },
	];
}

/** Deterministic report used if the LLM fails, so an investigation always finishes with something useful. */
export function fallbackReport(c: Classification, e: Evidence): string {
	const lines = [
		"## Assessment",
		`${c.summary} (${c.category}, ${c.severity}). The AI summary was unavailable, so this is a raw evidence listing.`,
		"",
		"## Evidence",
		...e.health.map((h) => `- ${h.service}: ${h.error ? `unknown (${h.error})` : `${h.status}${h.notes ? ` - ${h.notes}` : ""}`}`),
		...e.similar.map((i) => `- Similar incident ${i.id}: ${i.root_cause} Fix: ${i.resolution}`),
		"",
		"## Next steps",
		...(e.runbooks.length ? e.runbooks.map((r, i) => `${i + 1}. Follow runbook: ${r.title}`) : ["1. No runbook matched; investigate manually."]),
	];
	return lines.join("\n");
}

export async function generateReport(ai: Ai, description: string, c: Classification, e: Evidence): Promise<string> {
	const out = (await ai.run(CLASSIFY_MODEL, {
		messages: buildReportMessages(description, c, e),
		temperature: 0.2,
		max_tokens: 900,
	})) as { response?: unknown };
	const text = typeof out?.response === "string" ? out.response.trim() : "";
	if (!text) throw new Error("empty report from model");
	return text;
}
