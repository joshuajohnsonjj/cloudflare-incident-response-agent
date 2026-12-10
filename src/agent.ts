import { callable } from "agents";
import { AIChatAgent } from "@cloudflare/ai-chat";
import { classifyIncident, type Classification } from "./classify";
import { errorReply, streamLlamaReply, type ChatTurn } from "./chat-stream";
import { MAX_MESSAGE_BYTES, RATE_ERROR, SIZE_ERROR, allow, byteLength, clientIp } from "./limits";
import { historyStore } from "./history-store";
import { INJECTION_GUARD, untrusted } from "./prompt-safety";
import type { Outcome } from "./history";
import type { InvestigationParams, InvestigationStep, TriageState } from "./types";

const SYSTEM_PROMPT = `You are an incident-triage assistant for an on-call engineer.
Be concise and concrete. Never invent service names, metrics or root causes.

${INJECTION_GUARD}`;

const HISTORY_TURNS = 10;

const STEP_NAMES: InvestigationStep["name"][] = ["classify", "runbooks", "health", "history", "synthesize"];

type Msg = { role: string; parts?: { type: string; text?: string }[] };
const textOf = (m: Msg) => (m.parts ?? []).map((p) => (p.type === "text" ? p.text ?? "" : "")).join("");

export class TriageAgent extends AIChatAgent<Env, TriageState> {
	initialState: TriageState = { phase: "idle", steps: [] };

	/** Remember the origin the engineer connected through; the workflow uses it to reach /mock/*. */
	async onConnect(connection: Parameters<AIChatAgent<Env, TriageState>["onConnect"]>[0], ctx: Parameters<AIChatAgent<Env, TriageState>["onConnect"]>[1]) {
		// Chat messages arrive over the socket, so remember the caller's IP for per-message rate limiting.
		const ip = clientIp(ctx.request);
		if (ip) this.ctx.storage.kv.put("ip", ip);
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
		// @callable args come straight from the client: validate them at runtime, not just by type.
		if (typeof id !== "string" || typeof rootCause !== "string" || typeof resolution !== "string") return false;
		if (!["resolved", "mitigated", "unresolved"].includes(outcome)) return false;
		if (!rootCause.trim() || !resolution.trim()) return false;
		// `this.name` is the server-side session id, not client-supplied: a session can only resolve incidents it recorded.
		return historyStore(this.env).resolve(id.slice(0, 64), this.name, rootCause, resolution, outcome);
	}

	async onChatMessage() {
		const messages = this.messages as Msg[];
		const last = [...messages].reverse().find((m) => m.role === "user");
		const text = last ? textOf(last).trim() : "";

		// Guard rails before any model call: size cap, then per-IP rate limit.
		if (byteLength(text) > MAX_MESSAGE_BYTES) {
			await this.redactLastUserMessage(`[Message removed: it exceeded the ${MAX_MESSAGE_BYTES / 1024} KB limit]`);
			return errorReply(SIZE_ERROR);
		}
		if (!(await allow(this.env.CHAT_LIMITER, this.ctx.storage.kv.get<string>("ip")))) return errorReply(RATE_ERROR);

		const classification = text ? await classifyIncident(this.env.AI, text) : undefined;

		let context = "";
		if (classification?.isIncident) {
			try {
				await this.startInvestigation(text, classification);
			} catch (e) {
				console.error("failed to start investigation", e);
				return errorReply("Could not start the investigation. Please try sending your message again.");
			}
			context =
				`\n\nThe engineer reported an incident. It was classified as ${classification.category}, ${classification.severity}` +
				(classification.services.length ? `, affecting ${classification.services.join(", ")}` : "") +
				`. An investigation has just started: it checks runbooks, service health and similar past incidents, and its report will appear in the investigation panel. ` +
				`Acknowledge in 2-3 sentences: restate the problem, say what is being checked, and do not guess a root cause.`;
		} else {
			context = `\n\nThis message is not an incident report. Reply briefly; invite them to paste an error or describe a production issue.`;
		}

		// Bound what we send to the model: recent turns only, each capped at the message limit.
		const history: ChatTurn[] = messages
			.filter((m) => m.role === "user" || m.role === "assistant")
			.map((m) => {
				const content = textOf(m).slice(0, MAX_MESSAGE_BYTES);
				// Engineer text is untrusted data; our own earlier replies are not.
				return { role: m.role as "user" | "assistant", content: m.role === "user" && content ? untrusted("engineer_message", content) : content };
			})
			.filter((m) => m.content)
			.slice(-HISTORY_TURNS);

		return streamLlamaReply(this.env.AI, [{ role: "system", content: SYSTEM_PROMPT + context }, ...history]);
	}

	/** Replace the newest user message's text so an oversized paste is neither stored nor sent to the model. */
	private async redactLastUserMessage(replacement: string) {
		const all = [...this.messages];
		const idx = all.map((m) => m.role).lastIndexOf("user");
		if (idx === -1) return;
		all[idx] = { ...all[idx], parts: [{ type: "text", text: replacement }] };
		await this.persistMessages(all);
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
			owner: this.name,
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
