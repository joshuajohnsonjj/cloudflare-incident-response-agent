import { describe, expect, it } from "vitest";
import { handleMockRequest } from "../src/mock-services";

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
		const res = handleMockRequest(new Request("http://x/mock/services/payments-api/health"))!;
		const { lastDeploy } = (await res.json()) as { lastDeploy: string };
		const ageDays = (Date.now() - Date.parse(lastDeploy)) / 86_400_000;
		expect(ageDays).toBeGreaterThan(0);
		expect(ageDays).toBeLessThan(3);
	});
});
