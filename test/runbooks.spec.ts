import { describe, expect, it } from "vitest";
import { RUNBOOKS } from "../src/runbooks";

describe("runbooks data", () => {
	it("has at least 7 runbooks with required fields", () => {
		expect(RUNBOOKS.length).toBeGreaterThanOrEqual(7);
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
