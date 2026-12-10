import { AgentWorkflow } from "agents/workflows";
import type { AgentWorkflowEvent, AgentWorkflowStep } from "agents/workflows";
import type { TriageAgent } from "../agent";
import { publicErrorMessage } from "../ai";
import { KNOWN_SERVICES, classifyIncident } from "../classify";
import { fallbackReport, generateReport } from "../report";
import { scenarioForRunbook } from "../mock-services";
import { historyStore } from "../history-store";
import { searchRunbooks } from "../runbooks";
import type {
	Evidence,
	HealthResult,
	InvestigationParams,
	InvestigationStep,
	RunbookMatch,
	SimilarSummary,
} from "../types";

const STEP_NAMES: InvestigationStep["name"][] = ["classify", "runbooks", "health", "history", "synthesize"];
/**
 * Per-step retry/backoff/timeout policy. Delays grow exponentially (delay, 2x, 4x...); the timeout applies per attempt.
 * Model-backed steps get more patience than the cheap local ones.
 */
export const STEP_POLICY = {
	classify: { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "45 seconds" },
	runbooks: { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "30 seconds" },
	health: { retries: { limit: 2, delay: "1 second", backoff: "exponential" }, timeout: "20 seconds" },
	history: { retries: { limit: 2, delay: "1 second", backoff: "exponential" }, timeout: "15 seconds" },
	synthesize: { retries: { limit: 2, delay: "3 seconds", backoff: "exponential" }, timeout: "60 seconds" },
} as const;

export class InvestigationWorkflow extends AgentWorkflow<TriageAgent, InvestigationParams> {
	async run(event: AgentWorkflowEvent<InvestigationParams>, step: AgentWorkflowStep) {
		const { description, classification: preClassified } = event.payload;

		// Local mirror of the step list; each change is pushed to the agent's state (and on to the UI).
		const steps: InvestigationStep[] = STEP_NAMES.map((name) => ({ name, status: "pending" }));
		const evidence: Partial<Evidence> = {};
		const mark = async (name: InvestigationStep["name"], status: InvestigationStep["status"], detail?: string) => {
			const s = steps.find((x) => x.name === name)!;
			s.status = status;
			s.detail = detail;
			await step.mergeAgentState({ steps: steps.map((x) => ({ ...x })), evidence: { ...evidence } });
		};

		let current: InvestigationStep["name"] = "classify";
		try {
			// 1. classify
			await mark("classify", "running");
			const classification = await step.do("classify", STEP_POLICY.classify, async () => preClassified ?? (await classifyIncident(this.env.AI, description)));
			await mark("classify", "done", `${classification.category} · ${classification.severity}`);

			// 2. runbooks (Vectorize)
			current = "runbooks";
			await mark("runbooks", "running");
			const runbooks = await step.do("runbooks", STEP_POLICY.runbooks, async (): Promise<RunbookMatch[]> => {
				if (!this.env.RUNBOOKS) {
					console.warn("RUNBOOKS binding missing; skipping runbook search");
					return [];
				}
				return await searchRunbooks(this.env, `${classification.summary}\n${description}`, 3);
			});
			evidence.runbooks = runbooks;
			await mark("runbooks", "done", runbooks.length ? runbooks.map((r) => r.title).join(", ") : "no match");

			// 3. service health (mock endpoints over HTTP)
			current = "health";
			await mark("health", "running");
			const health = await step.do("health", STEP_POLICY.health, async (): Promise<HealthResult[]> => {
				// Explicit override first, then the origin the user connected through, then local dev.
				const base = (this.env as { MOCK_BASE_URL?: string }).MOCK_BASE_URL ?? event.payload.origin ?? "http://localhost:8787";
				// The mock monitoring simulates the situation that matches the best runbook (healthy if none matched).
				const scenario = scenarioForRunbook(runbooks[0]?.id);
				const names = classification.services.length > 0 ? classification.services : [...KNOWN_SERVICES];
				// Call through the SELF service binding when present: a deployed Worker can't reliably fetch its own public URL.
				const get = (url: string) => (this.env.SELF ? this.env.SELF.fetch(url, { signal: AbortSignal.timeout(5000) }) : fetch(url, { signal: AbortSignal.timeout(5000) }));
				return await Promise.all(
					names.map(async (service): Promise<HealthResult> => {
						try {
							const res = await get(`${base.replace(/\/+$/, "")}/mock/services/${encodeURIComponent(service)}/health?scenario=${encodeURIComponent(scenario)}`);
							if (!res.ok) return { service, status: "unknown", error: `HTTP ${res.status}` };
							return (await res.json()) as HealthResult;
						} catch (e) {
							return { service, status: "unknown", error: e instanceof Error ? e.message : String(e) };
						}
					}),
				);
			});
			evidence.health = health;
			await mark("health", "done", health.map((h) => `${h.service} ${h.status}`).join(", "));

			// 4. similar past incidents (agent SQL via RPC)
			current = "history";
			await mark("history", "running");
			const similar = await step.do("history", STEP_POLICY.history, async (): Promise<SimilarSummary[]> => {
				const rows = await historyStore(this.env).similar({ category: classification.category, services: classification.services, limit: 3 });
				return rows.map((i) => ({
					id: i.id,
					description: i.description,
					category: i.category,
					severity: i.severity,
					services: i.services,
					root_cause: i.root_cause,
					resolution: i.resolution,
					score: i.score,
					runbook_id: i.runbook_id,
					timeline: i.timeline,
				}));
			});
			evidence.similar = similar;
			await mark("history", "done", similar.length ? `${similar.length} similar: ${similar.map((s) => s.id).join(", ")}` : "none found");

			// 5. synthesize the report with Llama 3.3; fall back to a plain evidence listing on failure
			current = "synthesize";
			await mark("synthesize", "running");
			const all: Evidence = { runbooks, health, similar };
			const report = await step.do("synthesize", STEP_POLICY.synthesize, async () => {
				try {
					return await generateReport(this.env.AI, description, classification, all);
				} catch (e) {
					console.error("report generation failed, using fallback", e);
					return fallbackReport(classification, all);
				}
			});
			await mark("synthesize", "done", "report ready");

			await step.reportComplete({ report });
			return { report };
		} catch (e) {
			// Full error stays in the logs; the UI gets a safe, readable message.
			console.error(`investigation failed at step "${current}"`, e);
			const message = `Step "${current}" failed after retries: ${publicErrorMessage(e)}`;
			await mark(current, "error", message);
			await step.reportError(message);
			throw e;
		}
	}
}
