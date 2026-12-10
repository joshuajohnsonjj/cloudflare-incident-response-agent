#!/usr/bin/env node
// Category matching test: runs one realistic incident per category/runbook through the real agent
// and checks classification, runbook match, mock health evidence, and precedent matching.
//
//   npm run test:categories                       # http://localhost:8787
//   npm run test:categories -- https://your.worker.dev
//   npm run test:categories -- URL "dns,disk"     # only cases whose name contains one of these
//
// Uses real Workers AI calls (about 3 per case). Requires Node 22+ (global WebSocket).

const base = (process.argv[2] ?? "http://localhost:8787").replace(/\/$/, "");
const only = (process.argv[3] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const wsBase = base.replace(/^http/, "ws");
const TIMEOUT_MS = 120_000;
const CONCURRENCY = 4;

/**
 * category: expected classifier category. anyService: at least one of these must be classified.
 * runbook: expected top runbook (null = no runbook should match). unhealthy: one of these must show
 * as degraded/down in the health evidence.
 */
const CASES = [
	{ name: "db-connection-exhaustion", category: "database", anyService: ["orders-db"], runbook: "db-connection-exhaustion", unhealthy: ["orders-db"],
		text: "ECONNREFUSED orders-db:5432 FATAL: sorry, too many clients already. payments-api checkout requests are timing out." },
	{ name: "high-5xx-after-deploy", category: "deploy", anyService: ["payments-api"], runbook: "high-5xx-after-deploy", unhealthy: ["payments-api"],
		text: "Getting 502s from payments-api right after the 14:02 deploy, error rate is around 20% and was fine before the release." },
	{ name: "high-latency-on-auth", category: "application", anyService: ["auth-api"], runbook: "high-latency-on-auth", unhealthy: ["auth-api"],
		text: "Users report login is very slow, auth-api p99 latency is 4s and token validation times out. No errors though." },
	{ name: "tls-cert-expiry", category: "network", anyService: ["notifications"], runbook: "tls-cert-expiry", unhealthy: ["notifications"],
		text: "payments-api logs show 'x509: certificate has expired' and SSL handshake failures every time it calls notifications." },
	{ name: "queue-backlog", category: "capacity", anyService: ["notifications"], runbook: "queue-backlog", unhealthy: ["notifications"],
		text: "Notification emails are delayed by 40 minutes. Queue depth keeps growing and the consumers can't keep up." },
	{ name: "cache-stampede", category: "capacity", anyService: ["search", "orders-db"], runbook: "cache-stampede", unhealthy: ["search", "orders-db"],
		text: "The redis cache was restarted and now search is slow and orders-db CPU is at 95%. Cache hit rate collapsed to 20%." },
	{ name: "upstream-dependency-outage", category: "dependency", anyService: ["payments-api"], runbook: "upstream-dependency-outage", unhealthy: ["payments-api"],
		text: "Our card payment provider is down: payments-api calls to the processor time out after 30s and their status page shows a major outage." },
	{ name: "disk-full", category: "capacity", anyService: ["orders-db"], runbook: "disk-full", unhealthy: ["orders-db"],
		text: "orders-db primary went read-only: 'No space left on device', the data volume is at 100%. Writes from payments-api are failing." },
	{ name: "memory-leak-oom", category: "capacity", anyService: ["search"], runbook: "memory-leak-oom", unhealthy: ["search"],
		text: "search pods keep getting OOMKilled every couple of hours, restarts climbing, memory grows steadily until each restart." },
	{ name: "dns-resolution-failure", category: "network", anyService: [], runbook: "dns-resolution-failure", unhealthy: ["auth-api", "payments-api", "notifications"],
		text: "Intermittent 'no such host' and NXDOMAIN errors from several services (auth-api, payments-api, notifications). The targets look healthy when we hit them directly." },
	{ name: "slow-queries-lock-contention", category: "database", anyService: ["orders-db"], runbook: "slow-queries-lock-contention", unhealthy: ["orders-db"],
		text: "orders-db queries are very slow with lock timeouts and a long running query during the nightly reconciliation. Connections are fine." },
	{ name: "config-error-crashloop", category: "deploy", anyService: ["auth-api"], runbook: "config-error-crashloop", unhealthy: ["auth-api"],
		text: "auth-api pods are in CrashLoopBackOff after the rollout. Logs say: missing required environment variable JWT_ISSUER_URL." },
	// Not incidents: no investigation should start.
	{ name: "not-incident-greeting", incident: false, text: "hello, are you there?" },
	{ name: "not-incident-question", incident: false, text: "How do I rotate a database password in general?" },
	// An incident no runbook covers: it still gets investigated, but with no runbook and a healthy system.
	{ name: "no-runbook-match", category: undefined, runbook: null, unhealthy: [],
		text: "Our ML training cluster is out of GPU quota and every job is stuck pending." },
];

function runCase(c, session) {
	return new Promise((resolve) => {
		const ws = new WebSocket(`${wsBase}/agents/triage-agent/${session}`);
		let state;
		let settled = false;
		const done = (result) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			try { ws.close(); } catch {}
			resolve(result);
		};
		const timer = setTimeout(() => done({ error: `timed out after ${TIMEOUT_MS / 1000}s`, state }), TIMEOUT_MS);
		ws.onerror = () => done({ error: `cannot connect to ${wsBase}` });
		ws.onopen = () =>
			ws.send(JSON.stringify({
				type: "cf_agent_use_chat_request",
				id: crypto.randomUUID(),
				init: { method: "POST", body: JSON.stringify({ messages: [{ id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text: c.text }] }] }) },
			}));
		ws.onmessage = (event) => {
			let msg;
			try { msg = JSON.parse(event.data); } catch { return; }
			if (msg.type === "cf_agent_state") {
				state = msg.state;
				if (["complete", "error"].includes(state.phase)) done({ state });
			}
			// A non-incident only gets a chat reply; give any state update a moment to arrive, then finish.
			if (c.incident === false && msg.type === "cf_agent_use_chat_response" && msg.done) setTimeout(() => done({ state: state ?? { phase: "idle", steps: [] } }), 1500);
		};
	});
}

function check(c, { state, error }) {
	const fails = [];
	if (error) return [error];
	if (c.incident === false) {
		if (state.phase !== "idle") fails.push(`expected no investigation, but phase is "${state.phase}"`);
		return fails;
	}
	if (state.phase !== "complete") return [`investigation ended in phase "${state.phase}": ${state.error ?? ""}`];
	const cl = state.classification;
	const ev = state.evidence ?? {};
	if (c.category && cl.category !== c.category) fails.push(`category: expected ${c.category}, got ${cl.category}`);
	if (c.anyService?.length && !c.anyService.some((s) => cl.services.includes(s))) fails.push(`services: expected one of [${c.anyService}], got [${cl.services}]`);
	const top = ev.runbooks?.[0]?.id ?? null;
	if (c.runbook !== undefined && top !== c.runbook) fails.push(`runbook: expected ${c.runbook}, got ${top}${ev.runbooks?.length ? ` (${ev.runbooks.map((r) => `${r.id} ${r.score.toFixed(2)}`).join(", ")})` : ""}`);
	if (c.unhealthy?.length) {
		const bad = (ev.health ?? []).filter((h) => c.unhealthy.includes(h.service) && ["degraded", "down"].includes(h.status));
		if (!bad.length) fails.push(`health: expected one of [${c.unhealthy}] degraded/down, got ${(ev.health ?? []).map((h) => `${h.service}=${h.status}`).join(", ") || "none"}`);
	} else if (c.unhealthy && (ev.health ?? []).some((h) => h.status !== "healthy")) {
		fails.push(`health: expected a healthy system, got ${(ev.health ?? []).map((h) => `${h.service}=${h.status}`).join(", ")}`);
	}
	if (c.category) {
		const sim = ev.similar ?? [];
		if (!sim.some((s) => s.category === c.category)) fails.push(`precedent: no similar incident in category ${c.category} (got ${sim.map((s) => `${s.id}/${s.category}`).join(", ") || "none"})`);
	}
	if (!state.report?.includes("## Next steps")) fails.push("report is missing the Next steps section");
	return fails;
}

const selected = CASES.filter((c) => !only.length || only.some((o) => c.name.includes(o)));
if (!selected.length) {
	console.error(`No cases match "${only.join(",")}". Cases: ${CASES.map((c) => c.name).join(", ")}`);
	process.exit(2);
}
console.log(`Category matching test against ${base} (${selected.length} cases, ${CONCURRENCY} at a time)\n`);

const stamp = Date.now();
const results = [];
let next = 0;
await Promise.all(
	Array.from({ length: CONCURRENCY }, async () => {
		while (next < selected.length) {
			const c = selected[next++];
			const r = await runCase(c, `cat-${c.name.slice(0, 20)}-${stamp}`);
			const fails = check(c, r);
			results.push({ c, fails, state: r.state });
			const cl = r.state?.classification;
			console.log(`${fails.length ? "FAIL" : "ok  "} ${c.name.padEnd(30)} ${cl ? `${cl.category}/${cl.severity} [${cl.services.join(",")}] runbook=${r.state.evidence?.runbooks?.[0]?.id ?? "none"}` : r.state ? `phase=${r.state.phase}` : ""}`);
			for (const f of fails) console.log(`       - ${f}`);
		}
	}),
);

const failed = results.filter((r) => r.fails.length);
console.log(`\n${results.length - failed.length}/${results.length} cases passed`);
process.exit(failed.length ? 1 : 0);
