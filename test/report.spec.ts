import { describe, expect, it } from "vitest";
import { buildReportMessages, fallbackReport } from "../src/report";
import type { Classification } from "../src/classify";
import type { Evidence } from "../src/types";

const c: Classification = { isIncident: true, category: "database", severity: "SEV2", services: ["orders-db"], summary: "Pool exhausted" };
const e: Evidence = {
	runbooks: [{ id: "db-connection-exhaustion", title: "DB connection exhaustion", score: 0.79, snippet: "Check pool saturation" }],
	health: [
		{ service: "orders-db", status: "degraded", latencyMs: 1480, errorRate: 0.09, lastDeploy: "2026-12-09T09:42:00.000Z", notes: "98/100 connections" },
		{ service: "payments-api", status: "unknown", error: "timeout" },
	],
	similar: [{ id: "seed-001", category: "database", severity: "SEV2", services: ["orders-db"], root_cause: "Leaked connections", resolution: "Killed idle", score: 15 }],
};

describe("report", () => {
	it("prompt includes every evidence source and the incident text", () => {
		const user = buildReportMessages("pool errors", c, e)[1].content;
		for (const s of ["pool errors", "98/100 connections", "DB connection exhaustion", "seed-001", "UNKNOWN (timeout)"]) expect(user).toContain(s);
	});
	it("fallback report has the three sections and cites evidence", () => {
		const r = fallbackReport(c, e);
		for (const h of ["## Assessment", "## Evidence", "## Next steps"]) expect(r).toContain(h);
		expect(r).toContain("seed-001");
	});
	it("fallback copes with empty evidence", () => {
		expect(fallbackReport(c, { runbooks: [], health: [], similar: [] })).toContain("No runbook matched");
	});
});
