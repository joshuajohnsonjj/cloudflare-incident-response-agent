import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { historyStore } from "../src/history-store";

describe("IncidentHistory (shared Durable Object)", () => {
	it("is seeded on first use", async () => {
		const found = await historyStore(env).similar({ category: "database", services: ["orders-db"], limit: 5 });
		expect(found.length).toBeGreaterThanOrEqual(2);
		expect(found.every((f) => f.description.length > 0)).toBe(true);
	});

	it("resolving an incident makes it precedent for later lookups, from any caller", async () => {
		const id = `inc-test-${crypto.randomUUID().slice(0, 6)}`;
		const store = historyStore(env);
		await store.save({ id, description: "search OOM after index rebuild", category: "capacity", severity: "SEV2", services: ["search"] });

		// open incidents are not precedent yet
		expect((await store.similar({ category: "capacity", services: ["search"], limit: 20 })).some((i) => i.id === id)).toBe(false);

		expect(await store.resolve(id, "index rebuild doubled heap usage", "raised memory limit, throttled rebuild", "resolved")).toBe(true);

		// a second handle to the same shared instance sees it
		const found = await historyStore(env).similar({ category: "capacity", services: ["search"], limit: 20 });
		const hit = found.find((i) => i.id === id);
		expect(hit?.root_cause).toContain("heap");
		expect(hit?.description).toBe("search OOM after index rebuild");
	});

	it("reset removes user-recorded incidents and restores the seed set", async () => {
		const store = historyStore(env);
		const id = `inc-reset-${crypto.randomUUID().slice(0, 6)}`;
		await store.save({ id, description: "to be wiped", category: "capacity", severity: "SEV3", services: ["search"] });
		await store.resolve(id, "x", "y", "resolved");

		const result = await store.reset();
		expect(result.seeded).toBe(10);
		expect(result.removed).toBeGreaterThanOrEqual(11);

		const found = await store.similar({ category: "capacity", services: ["search"], limit: 50 });
		expect(found.some((i) => i.id === id)).toBe(false);
		expect(found.length).toBeGreaterThan(0); // seed data is back
	});

	it("resolve returns false for an unknown id", async () => {
		expect(await historyStore(env).resolve("nope", "x", "y", "resolved")).toBe(false);
	});
});
