import { describe, expect, it } from "vitest";
import { handleMockRequest } from "../src/mock-services";

import { SCENARIO_IDS, scenarioForRunbook } from "../src/mock-services";
import { RUNBOOKS } from "../src/runbooks";
import { KNOWN_SERVICES } from "../src/classify";

const get = (path: string) => handleMockRequest(new Request(`https://x.test${path}`))!;

describe("handleMockRequest", () => {
	it("ignores non-mock paths", () => {
		expect(handleMockRequest(new Request("https://x.test/health"))).toBeUndefined();
	});

	it("lists services", async () => {
		const body = (await get("/mock/services").json()) as { services: string[] };
		expect(body.services).toEqual(["auth-api", "payments-api", "orders-db", "search", "notifications"]);
	});

	it("returns the default degraded story", async () => {
		const orders = (await get("/mock/services/orders-db/health").json()) as any;
		expect(orders).toMatchObject({ service: "orders-db", status: "degraded" });
		expect(orders.notes).toContain("98/100");
		expect(Date.parse(orders.lastDeploy)).not.toBeNaN();
		const pay = (await get("/mock/services/payments-api/health").json()) as any;
		expect(pay.status).toBe("degraded");
		for (const s of ["auth-api", "search", "notifications"]) {
			expect(((await get(`/mock/services/${s}/health`).json()) as any).status).toBe("healthy");
		}
	});

	it("is deterministic", async () => {
		const a = await get("/mock/services/orders-db/health").text();
		const b = await get("/mock/services/orders-db/health").text();
		expect(a).toBe(b);
	});

	it("404s on unknown service", async () => {
		const res = get("/mock/services/nope/health");
		expect(res.status).toBe(404);
		expect(await res.json()).toHaveProperty("error");
	});

	it("supports scenarios", async () => {
		const h = (await get("/mock/services/orders-db/health?scenario=healthy").json()) as any;
		expect(h.status).toBe("healthy");
		const o = (await get("/mock/services/payments-api/health?scenario=outage").json()) as any;
		expect(o.status).toBe("down");
		expect(((await get("/mock/services/orders-db/health?scenario=outage").json()) as any).status).toBe("down");
	});
});

describe("deploy dates", () => {
	it("are recent relative to now, not epoch", async () => {
		const res = handleMockRequest(new Request("http://x/mock/services/payments-api/health?scenario=high-5xx-after-deploy"))!;
		const { lastDeploy } = (await res.json()) as { lastDeploy: string };
		const ageDays = (Date.now() - Date.parse(lastDeploy)) / 86_400_000;
		expect(ageDays).toBeGreaterThan(0);
		expect(ageDays).toBeLessThan(3);
	});
});

const health = async (service: string, scenario: string) => (await get(`/mock/services/${service}/health?scenario=${scenario}`).json()) as any;

describe("scenarios", () => {
	it("has a scenario for every runbook, so each runbook has matching health evidence", () => {
		for (const r of RUNBOOKS) expect(SCENARIO_IDS, `scenario for ${r.id}`).toContain(r.id);
		expect(SCENARIO_IDS).toContain("healthy");
	});

	it("picks the runbook's scenario, or healthy when nothing matched", () => {
		expect(scenarioForRunbook("queue-backlog")).toBe("queue-backlog");
		expect(scenarioForRunbook(undefined)).toBe("healthy");
		expect(scenarioForRunbook("not-a-runbook")).toBe("healthy");
	});

	it("every runbook scenario shows at least one unhealthy service with situation-specific metrics", async () => {
		for (const r of RUNBOOKS) {
			const all = await Promise.all(KNOWN_SERVICES.map((s) => health(s, r.id)));
			const bad = all.filter((h) => h.status !== "healthy");
			expect(bad.length, `${r.id} has an unhealthy service`).toBeGreaterThan(0);
			for (const h of bad) {
				expect(h.notes.length).toBeGreaterThan(40);
				expect(Object.keys(h.metrics).length).toBeGreaterThanOrEqual(4);
			}
		}
	});

	it("the healthy scenario shows no problems", async () => {
		for (const s of KNOWN_SERVICES) expect((await health(s, "healthy")).status).toBe("healthy");
	});

	it("reports numbers that match the story", async () => {
		expect((await health("notifications", "queue-backlog")).metrics.queueDepth).toBeGreaterThan(100000);
		expect((await health("search", "memory-leak-oom")).metrics.memoryUsedPct).toBeGreaterThan(90);
		expect((await health("orders-db", "disk-full")).metrics.diskUsedPct).toBe(100);
		expect((await health("auth-api", "config-error-crashloop")).status).toBe("down");
		// DNS: the target is healthy, callers are not
		expect((await health("orders-db", "dns-resolution-failure")).status).toBe("healthy");
		expect((await health("auth-api", "dns-resolution-failure")).status).toBe("degraded");
	});

	it("keeps the old scenario names working", async () => {
		expect((await health("orders-db", "default")).status).toBe("degraded");
		expect((await health("orders-db", "degraded")).status).toBe("degraded");
	});
});
