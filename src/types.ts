export type StepStatus = "pending" | "running" | "done" | "error";

export interface InvestigationStep {
	name: "classify" | "runbooks" | "health" | "history" | "synthesize";
	status: StepStatus;
	detail?: string;
}

export interface RunbookMatch {
	id: string;
	title: string;
	score: number;
	snippet: string;
}

export interface HealthResult {
	service: string;
	status: string;
	latencyMs?: number;
	errorRate?: number;
	lastDeploy?: string;
	notes?: string;
	metrics?: Record<string, string | number>;
	error?: string;
}

export interface SimilarSummary {
	id: string;
	description: string;
	category: string;
	severity: string;
	services: string[];
	root_cause: string;
	resolution: string;
	score: number;
	runbook_id?: string;
	timeline?: string;
}

export interface Evidence {
	runbooks: RunbookMatch[];
	health: HealthResult[];
	similar: SimilarSummary[];
}

export interface TriageState {
	investigationId?: string;
	incidentId?: string;
	classification?: Classification;
	evidence?: Partial<Evidence>;
	error?: string;
	phase: "idle" | "investigating" | "complete" | "error";
	steps: InvestigationStep[];
	report?: string;
}

import type { Classification } from "./classify";

export interface InvestigationParams {
	incidentId: string;
	description: string;
	classification?: Classification;
	/** Base URL of this Worker (e.g. https://host); used by the health step to call /mock/*. */
	origin?: string;
}
