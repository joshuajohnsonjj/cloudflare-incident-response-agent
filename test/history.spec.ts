import { describe, expect, it } from "vitest";
import { SEED_INCIDENTS, rankIncidents, type IncidentRow } from "../src/history";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const row = (o: Partial<IncidentRow> & { id: string }): IncidentRow => ({
	created_at: NOW - DAY, description: "d", category: "database", severity: "SEV2",
	services: JSON.stringify(["orders-db"]), root_cause: "rc", resolution: "fix", outcome: "resolved", ...o,
});

describe("seed incidents", () => {
	it("has 8-10 entries with root cause and resolution", () => {
		expect(SEED_INCIDENTS.length).toBeGreaterThanOrEqual(8);
		expect(SEED_INCIDENTS.length).toBeLessThanOrEqual(10);
		for (const s of SEED_INCIDENTS) {
			expect(s.root_cause).toBeTruthy();
			expect(s.resolution).toBeTruthy();
		}
	});
	it("covers all known services and key scenarios", () => {
		const svcs = new Set(SEED_INCIDENTS.flatMap((s) => s.services));
		for (const s of ["auth-api", "payments-api", "orders-db", "search", "notifications"]) expect(svcs.has(s)).toBe(true);
		expect(SEED_INCIDENTS.filter((s) => s.category === "database" && s.services.includes("orders-db")).length).toBeGreaterThanOrEqual(2);
		expect(SEED_INCIDENTS.some((s) => s.category === "deploy" && s.services.includes("payments-api"))).toBe(true);
		expect(SEED_INCIDENTS.some((s) => /certificate/i.test(s.root_cause!))).toBe(true);
		expect(SEED_INCIDENTS.some((s) => /queue/i.test(s.root_cause!))).toBe(true);
	});
});

describe("rankIncidents", () => {
	it("ranks service overlap above category-only match", () => {
		const rows = [
			row({ id: "cat-only", services: JSON.stringify(["search"]) }),
			row({ id: "svc-only", category: "network", services: JSON.stringify(["orders-db"]) }),
		];
		const r = rankIncidents(rows, { category: "database", services: ["orders-db"] }, NOW);
		expect(r.map((x) => x.id)).toEqual(["svc-only", "cat-only"]);
	});
	it("prefers more overlap, then category, then recency", () => {
		const rows = [
			row({ id: "old", created_at: NOW - 100 * DAY }),
			row({ id: "new", created_at: NOW - 1 * DAY }),
			row({ id: "two", services: JSON.stringify(["orders-db", "auth-api"]) }),
		];
		const r = rankIncidents(rows, { category: "database", services: ["orders-db", "auth-api"] }, NOW);
		expect(r.map((x) => x.id)).toEqual(["two", "new", "old"]);
		expect(typeof r[0].score).toBe("number");
	});
	it("excludes open/unresolved rows and rows without root cause", () => {
		const rows = [
			row({ id: "open", outcome: "open", root_cause: null }),
			row({ id: "unres", outcome: "unresolved" }),
			row({ id: "norc", root_cause: null }),
			row({ id: "ok", outcome: "mitigated" }),
		];
		expect(rankIncidents(rows, { category: "database", services: ["orders-db"] }, NOW).map((x) => x.id)).toEqual(["ok"]);
	});
	it("drops rows with no overlap and no category match, respects limit", () => {
		const rows = [row({ id: "a", category: "network", services: JSON.stringify(["search"]) }), row({ id: "b" }), row({ id: "c" })];
		const r = rankIncidents(rows, { category: "database", services: ["orders-db"], limit: 1 }, NOW);
		expect(r).toHaveLength(1);
	});
	it("tolerates malformed services JSON", () => {
		const r = rankIncidents([row({ id: "x", services: "not json" })], { category: "database", services: [] }, NOW);
		expect(r[0].services).toEqual([]);
	});
});
