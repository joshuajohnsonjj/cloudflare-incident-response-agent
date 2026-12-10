import { describe, expect, it } from "vitest";
import { MIN_RUNBOOK_SCORE, RUNBOOKS, filterMatches } from "../src/runbooks";

describe("runbooks data", () => {
	it("has at least 12 runbooks with required fields", () => {
		expect(RUNBOOKS.length).toBeGreaterThanOrEqual(12);
		for (const r of RUNBOOKS) {
			expect(r.id).toBeTruthy();
			expect(r.title).toBeTruthy();
			expect(r.body.length).toBeGreaterThan(200);
			expect(r.body).toContain("Escalation");
		}
	});
	it("has unique ids", () => {
		expect(new Set(RUNBOOKS.map((r) => r.id)).size).toBe(RUNBOOKS.length);
	});
});

describe("score cutoff", () => {
	const m = (id: string, score: number) => ({ id, score });
	it("drops matches below the cutoff and sorts the rest best first", () => {
		const out = filterMatches([m("a", 0.5), m("b", 0.8), m("c", MIN_RUNBOOK_SCORE), m("d", MIN_RUNBOOK_SCORE - 0.01)]);
		expect(out.map((x) => x.id)).toEqual(["b", "c"]);
	});
	it("returns nothing when no runbook is relevant", () => {
		expect(filterMatches([m("a", 0.58), m("b", 0.55)])).toEqual([]);
	});
	it("accepts a custom cutoff (min=0 shows everything)", () => {
		expect(filterMatches([m("a", 0.1)], 0)).toHaveLength(1);
	});
});
