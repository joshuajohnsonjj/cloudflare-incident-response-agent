import { describe, expect, it } from "vitest";
import { CATEGORIES, KNOWN_SERVICES } from "../src/classify";
import { SEED_INCIDENTS } from "../src/seed-incidents";
import { RUNBOOKS } from "../src/runbooks";

// Only resolved/mitigated incidents can be cited as precedent.
const usable = SEED_INCIDENTS.filter((s) => s.outcome === "resolved" || s.outcome === "mitigated");

describe("seed incident coverage", () => {
	it("has unique ids", () => {
		expect(new Set(SEED_INCIDENTS.map((s) => s.id)).size).toBe(SEED_INCIDENTS.length);
	});

	it("has at least 2 usable incidents for every category (except unknown)", () => {
		for (const c of CATEGORIES.filter((c) => c !== "unknown")) {
			expect(usable.filter((s) => s.category === c).length, `category ${c}`).toBeGreaterThanOrEqual(2);
		}
	});

	it("has at least 2 usable incidents for every service", () => {
		for (const svc of KNOWN_SERVICES) {
			expect(usable.filter((s) => s.services.includes(svc)).length, `service ${svc}`).toBeGreaterThanOrEqual(2);
		}
	});

	it("only uses known categories, services and severities", () => {
		for (const s of SEED_INCIDENTS) {
			expect(CATEGORIES as readonly string[]).toContain(s.category);
			expect(["SEV1", "SEV2", "SEV3"]).toContain(s.severity);
			expect(s.services.length).toBeGreaterThan(0);
			for (const svc of s.services) expect(KNOWN_SERVICES as readonly string[]).toContain(svc);
		}
	});

	it("has detail on every incident: root cause, resolution and a timeline", () => {
		for (const s of SEED_INCIDENTS) {
			expect(s.description.length, s.id).toBeGreaterThan(30);
			expect(s.root_cause.length, s.id).toBeGreaterThan(30);
			expect(s.resolution.length, s.id).toBeGreaterThan(30);
			expect(s.timeline.length, s.id).toBeGreaterThan(30);
		}
	});

	it("links only to runbooks that exist, and every runbook is cited at least once", () => {
		const ids = new Set(RUNBOOKS.map((r) => r.id));
		for (const s of SEED_INCIDENTS) if (s.runbook_id) expect(ids.has(s.runbook_id), `${s.id} -> ${s.runbook_id}`).toBe(true);
		for (const r of RUNBOOKS) expect(SEED_INCIDENTS.some((s) => s.runbook_id === r.id), `no incident cites ${r.id}`).toBe(true);
	});

	it("has a spread of severities and outcomes", () => {
		for (const sev of ["SEV1", "SEV2", "SEV3"]) expect(SEED_INCIDENTS.some((s) => s.severity === sev)).toBe(true);
		for (const o of ["resolved", "mitigated", "unresolved"]) expect(SEED_INCIDENTS.some((s) => s.outcome === o)).toBe(true);
	});
});
