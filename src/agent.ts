import { callable } from "agents";
import { AIChatAgent } from "@cloudflare/ai-chat";
import { classifyIncident, type Classification } from "./classify";
import { streamLlamaReply, type ChatTurn } from "./chat-stream";
import { historyStore } from "./history-store";
import type { Outcome } from "./history";
import type { InvestigationParams, InvestigationStep, TriageState } from "./types";

const SYSTEM_PROMPT = `You are an incident-triage assistant for an on-call engineer.
Be concise and concrete. Never invent service names, metrics or root causes.`;

const STEP_NAMES: InvestigationStep["name"][] = ["classify", "runbooks", "health", "history", "synthesize"];

type Msg = { role: string; parts?: { type: string; text?: string }[] };
const textOf = (m: Msg) => (m.parts ?? []).map((p) => (p.type === "text" ? p.text ?? "" : "")).join("");

export class TriageAgent extends AIChatAgent<Env, TriageState> {
	initialState: TriageState = { phase: "idle", steps: [] };

	/** Remember the origin the engineer connected through; the workflow uses it to reach /mock/*. */
	async onConnect(connection: Parameters<AIChatAgent<Env, TriageState>["onConnect"]>[0], ctx: Parameters<AIChatAgent<Env, TriageState>["onConnect"]>[1]) {
		try {
			this.ctx.storage.kv.put("origin", new URL(ctx.request.url).origin);
		} catch {
			/* origin is optional; the workflow falls back to MOCK_BASE_URL / localhost */
		}
		return super.onConnect(connection, ctx);
	}

	/** Close the learning loop: record what actually fixed an incident (shared across all sessions). */
	@callable()
	async resolveIncident(
		id: string,
		rootCause: string,
		resolution: string,
		outcome: Exclude<Outcome, "open"> = "resolved",
	): Promise<boolean> {
		return historyStore(this.env).resolve(id, rootCause, resolution, outcome);
	}

	async onChatMessage() {
		const messages = this.messages as Msg[];
		const last = [...messages].reverse().find((m) => m.role === "user");
		const text = last ? textOf(last).trim() : "";
		const classification = text ? await classifyIncident(this.env.AI, text) : undefined;

		let context = "";
		if (classification?.isIncident) {
			await this.startInvestigation(text, classification);
			context =
				`\n\nThe engineer reported an incident. It was classified as ${classification.category}, ${classification.severity}` +
				(classification.services.length ? `, affecting ${classification.services.join(", ")}` : "") +
				`. An investigation has just started: it checks runbooks, service health and similar past incidents, and its report will appear in the investigation panel. ` +
				`Acknowledge in 2-3 sentences: restate the problem, say what is being checked, and do not guess a root cause.`;
		} else {
			context = `\n\nThis message is not an incident report. Reply briefly; invite them to paste an error or describe a production issue.`;
		}

		const history: ChatTurn[] = messages
			.filter((m) => m.role === "user" || m.role === "assistant")
			.map((m) => ({ role: m.role as "user" | "assistant", content: textOf(m) }))
			.filter((m) => m.content);

		return streamLlamaReply(this.env.AI, [{ role: "system", content: SYSTEM_PROMPT + context }, ...history]);
	}

	private async startInvestigation(description: string, classification: Classification) {
		const params: InvestigationParams = {
			incidentId: `inc-${crypto.randomUUID().slice(0, 8)}`,
			description,
			classification,
			origin: this.ctx.storage.kv.get<string>("origin"),
		};
		await historyStore(this.env).save({
			id: params.incidentId,
			description,
			category: classification.category,
			severity: classification.severity,
			services: classification.services,
		});
		const id = await this.runWorkflow("INVESTIGATION_WORKFLOW", params);
		this.setState({
			investigationId: id,
			incidentId: params.incidentId,
			classification,
			evidence: {},
			error: undefined,
			report: undefined,
			phase: "investigating",
			steps: STEP_NAMES.map((name) => ({ name, status: "pending" as const })),
		});
	}

	// Called when the workflow finishes (see AgentWorkflow step.reportComplete)
	async onWorkflowComplete(_name: string, _id: string, result?: unknown) {
		const report = (result as { report?: string } | undefined)?.report;
		this.setState({ ...this.state, phase: "complete", report });
	}

	async onWorkflowError(_name: string, _id: string, error: string) {
		this.setState({ ...this.state, phase: "error", error });
	}
}
