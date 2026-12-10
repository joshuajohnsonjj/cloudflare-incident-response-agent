import { routeAgentRequest } from "agents";
import { classifyIncident } from "./classify";
import { searchRunbooks, seedRunbooks } from "./runbooks";
import { handleMockRequest } from "./mock-services";

export { TriageAgent } from "./agent";
export { IncidentHistory } from "./history-store";
export { InvestigationWorkflow } from "./workflows/investigation";

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);

		// Phase 4: /mock/services/:name/health
		// Phase 5: POST /admin/seed (embed runbooks into Vectorize)
		if (url.pathname === "/health") return Response.json({ ok: true });

		const mock = handleMockRequest(request);
		if (mock) return mock;

		if (url.pathname === "/admin/seed" && request.method === "POST") {
			return Response.json(await seedRunbooks(env));
		}
		if (url.pathname === "/admin/runbooks" && request.method === "GET") {
			const q = url.searchParams.get("q");
			if (!q) return Response.json({ error: "q required" }, { status: 400 });
			return Response.json(await searchRunbooks(env, q));
		}

		// Dev helper: POST {"description": "..."} to try the classifier directly
		if (url.pathname === "/admin/classify" && request.method === "POST") {
			const { description } = (await request.json()) as { description?: string };
			if (!description) return Response.json({ error: "description required" }, { status: 400 });
			return Response.json(await classifyIncident(env.AI, description));
		}

		return (
			(await routeAgentRequest(request, env)) ??
			new Response("Not found", { status: 404 })
		);
	},
} satisfies ExportedHandler<Env>;
