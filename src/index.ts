import { routeAgentRequest } from "agents";
import { classifyIncident } from "./classify";
import { searchRunbooks, seedRunbooks } from "./runbooks";
import { handleMockRequest } from "./mock-services";
import { allow, clientIp, tooManyRequests } from "./limits";
import { historyStore } from "./history-store";
import { isAdminPath, requireAdmin } from "./auth";

export { TriageAgent } from "./agent";
export { IncidentHistory } from "./history-store";
export { InvestigationWorkflow } from "./workflows/investigation";

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);

		if (url.pathname === "/health") return Response.json({ ok: true });

		// Everything under /admin requires the ADMIN_TOKEN bearer token (checked before routing).
		if (isAdminPath(url.pathname)) {
			const denied = await requireAdmin(request, env);
			if (denied) return denied;
		}

		// Per-IP rate limits on the public routes (admin is token-protected instead).
		if (url.pathname.startsWith("/agents/") && !(await allow(env.CONNECT_LIMITER, clientIp(request)))) return tooManyRequests();
		if (url.pathname.startsWith("/mock/") && !(await allow(env.MOCK_LIMITER, clientIp(request)))) return tooManyRequests();

		const mock = handleMockRequest(request);
		if (mock) return mock;

		if (url.pathname === "/admin/seed" && request.method === "POST") {
			return Response.json(await seedRunbooks(env));
		}
		if (url.pathname === "/admin/runbooks" && request.method === "GET") {
			const q = url.searchParams.get("q");
			if (!q) return Response.json({ error: "q required" }, { status: 400 });
			// ?min=0 shows the raw top matches (used to calibrate the score cutoff)
				const min = url.searchParams.has("min") ? Number(url.searchParams.get("min")) : undefined;
				return Response.json(await searchRunbooks(env, q, 3, Number.isFinite(min) ? min : undefined));
		}

		// Wipe shared incident history back to the seed set (e.g. after smoke tests / demos)
		if (url.pathname === "/admin/history/reset" && request.method === "POST") {
			return Response.json(await historyStore(env).reset());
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
