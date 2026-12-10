#!/usr/bin/env node
// End-to-end smoke test against a running dev server (or deployed Worker).
//
//   npm run smoke                       # http://localhost:8787
//   npm run smoke -- https://your.worker.dev
//
// Session A reports an incident, waits for the investigation to finish, and marks it resolved.
// Session B (a different chat session) reports a similar incident and must find A's incident
// as precedent, proving incident history is shared across sessions.
// Uses real Workers AI calls (small usage cost). Requires Node 22+ (global WebSocket).

const base = (process.argv[2] ?? "http://localhost:8787").replace(/\/$/, "");
const wsBase = base.replace(/^http/, "ws");
const TIMEOUT_MS = 90_000;

function fail(msg) {
	console.error(`FAIL: ${msg}`);
	process.exit(1);
}

/** Send one chat message to a fresh session; resolve with the final agent state. */
function investigate(session, text, { resolve = false } = {}) {
	return new Promise((done, reject) => {
		const ws = new WebSocket(`${wsBase}/agents/triage-agent/${session}`);
		const timer = setTimeout(() => reject(new Error(`timed out waiting for ${session}`)), TIMEOUT_MS);
		const finish = (state) => {
			clearTimeout(timer);
			ws.close();
			done(state);
		};
		let finalState;
		ws.onerror = () => reject(new Error(`cannot connect to ${wsBase}; is the server running?`));
		ws.onopen = () =>
			ws.send(
				JSON.stringify({
					type: "cf_agent_use_chat_request",
					id: crypto.randomUUID(),
					init: { method: "POST", body: JSON.stringify({ messages: [{ id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text }] }] }) },
				}),
			);
		ws.onmessage = (event) => {
			let msg;
			try {
				msg = JSON.parse(event.data);
			} catch {
				return;
			}
			if (msg.type === "rpc" && msg.id === "resolve") return finish(finalState);
			if (msg.type !== "cf_agent_state" || !["complete", "error"].includes(msg.state.phase)) return;
			finalState = msg.state;
			if (msg.state.phase === "error") return finish(finalState);
			if (resolve) {
				ws.send(
					JSON.stringify({
						type: "rpc",
						id: "resolve",
						method: "resolveIncident",
						args: [msg.state.incidentId, "Nightly job leaked connections on orders-db", "Killed idle sessions and capped the job's pool at 20", "resolved"],
					}),
				);
			} else finish(finalState);
		};
	});
}

const stamp = Date.now();
console.log(`Smoke test against ${base}`);

const a = await investigate(`smoke-a-${stamp}`, "orders-db: too many clients already, payments-api checkout requests timing out", { resolve: true });
if (a.phase !== "complete") fail(`session A ended in phase "${a.phase}": ${a.error}`);
console.log(`ok  A investigated ${a.incidentId}: ${a.classification.category}/${a.classification.severity}, services=${a.classification.services.join(",")}`);
if (!a.evidence?.health?.some((h) => h.status !== "unknown")) fail("no health check succeeded; are the /mock routes reachable?");
console.log(`ok  health: ${a.evidence.health.map((h) => `${h.service}=${h.status}`).join(", ")}`);
if (!a.evidence?.runbooks?.length) console.warn("warn no runbooks matched; has the index been seeded (POST /admin/seed) and indexed (takes a few minutes)?");
else console.log(`ok  runbooks: ${a.evidence.runbooks.map((r) => r.title).join(", ")}`);
if (!a.report?.includes("## Next steps")) fail("report is missing the Next steps section");
console.log("ok  report generated");

const b = await investigate(`smoke-b-${stamp}`, "orders-db FATAL: remaining connection slots are reserved; payments-api failing again");
if (b.phase !== "complete") fail(`session B ended in phase "${b.phase}": ${b.error}`);
if (!b.evidence?.similar?.some((s) => s.id === a.incidentId)) fail(`session B did not find ${a.incidentId} as precedent`);
console.log(`ok  B found A's resolved incident (${a.incidentId}) as precedent`);

console.log("\nPASS");
process.exit(0);
