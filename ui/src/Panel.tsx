import { Fragment, Suspense, lazy, useState } from "react";
import type { InvestigationStep, TriageState } from "../../src/types";

// react-markdown is the heaviest dependency; load it only when a report exists.
const Markdown = lazy(() => import("react-markdown"));

type Outcome = "resolved" | "mitigated" | "unresolved";

const STEP_LABEL: Record<InvestigationStep["name"], string> = {
	classify: "Classify",
	runbooks: "Search runbooks",
	health: "Check service health",
	history: "Find similar incidents",
	synthesize: "Write report",
};

// State saved by an older build may lack `description`; always fall back to something readable.
function shorten(text: string, max = 70): string {
	return text.length > max ? text.slice(0, max) + "…" : text;
}

function StatusIcon({ status }: { status: InvestigationStep["status"] }) {
	if (status === "done") return <span className="dot done" aria-label="done">✓</span>;
	if (status === "error") return <span className="dot error" aria-label="error">!</span>;
	if (status === "running") return <span className="dot running" aria-label="running" />;
	return <span className="dot pending" aria-label="pending" />;
}

export function InvestigationPanel({
	state,
	onResolve,
}: {
	state: TriageState;
	onResolve: (id: string, rootCause: string, resolution: string, outcome: Outcome) => Promise<boolean>;
}) {
	const { classification: c, evidence: e, steps, report, phase, error } = state;

	if (phase === "idle") {
		return (
			<aside className="panel" aria-label="Investigation">
				<div className="panel-empty">
					<h2>Investigation</h2>
					<p>Progress, evidence and the final report will appear here once an incident is reported.</p>
				</div>
			</aside>
		);
	}

	return (
		<aside className="panel" aria-label="Investigation">
			<h2>Investigation</h2>

			{c && (
				<div className="chips">
					<span className={`chip sev ${c.severity}`}>{c.severity}</span>
					<span className="chip">{c.category}</span>
					{c.services.map((s) => (
						<span key={s} className="chip svc">{s}</span>
					))}
				</div>
			)}
			{c && <p className="summary">{c.summary}</p>}

			<ol className="timeline">
				{steps.map((s) => (
					<li key={s.name} className={s.status}>
						<StatusIcon status={s.status} />
						<div>
							<div className="step-name">{STEP_LABEL[s.name]}</div>
							{s.detail && <div className="step-detail">{s.detail}</div>}
						</div>
					</li>
				))}
			</ol>

			{phase === "error" && <div className="error-box">Investigation failed: {error}</div>}

			{e?.health && e.health.length > 0 && (
				<section>
					<h3>Service health</h3>
					<table className="health">
						<thead>
							<tr><th>Service</th><th>Status</th><th>Latency</th><th>Errors</th></tr>
						</thead>
						<tbody>
							{e.health.map((h) => (
								<Fragment key={h.service}>
									<tr title={h.notes ?? h.error}>
										<td>{h.service}</td>
										<td><span className={`pill ${h.status}`}>{h.status}</span></td>
										<td>{h.latencyMs != null ? `${h.latencyMs} ms` : "—"}</td>
										<td>{h.errorRate != null ? `${(h.errorRate * 100).toFixed(1)}%` : "—"}</td>
									</tr>
									{h.status !== "healthy" && (h.notes || h.error || h.metrics) && (
										<tr className="health-detail">
											<td colSpan={4}>
												{(h.notes ?? h.error) && <p>{h.notes ?? h.error}</p>}
												{h.metrics && (
													<div className="metrics">
														{Object.entries(h.metrics).map(([k, v]) => (
															<span key={k} className="metric"><b>{k}</b> {String(v)}</span>
														))}
													</div>
												)}
											</td>
										</tr>
									)}
								</Fragment>
							))}
						</tbody>
					</table>
				</section>
			)}

			{e?.runbooks && e.runbooks.length > 0 && (
				<section>
					<h3>Matched runbooks</h3>
					{e.runbooks.map((r) => (
						<details key={r.id} className="card">
							<summary>
								<span>{r.title}</span>
								<span className="score">{Math.round(r.score * 100)}%</span>
							</summary>
							<pre>{r.snippet}</pre>
						</details>
					))}
				</section>
			)}

			{e?.similar && e.similar.length > 0 && (
				<section>
					<h3>Similar past incidents</h3>
					{e.similar.map((i) => (
						<details key={i.id} className="card">
							<summary>
								<span>{shorten(i.description ?? i.id)}</span>
							</summary>
							<p className="step-detail">{i.id} · {i.category} · {i.services.join(", ")}</p>
							<p><strong>Cause:</strong> {i.root_cause}</p>
							<p><strong>Fix:</strong> {i.resolution}</p>
							{i.timeline && <p><strong>Timeline:</strong> {i.timeline}</p>}
							{i.runbook_id && <p><strong>Runbook:</strong> {i.runbook_id}</p>}
						</details>
					))}
				</section>
			)}

			{report && (
				<section>
					<h3>Report</h3>
					<div className="report">
						<Suspense fallback={<p className="step-detail">Loading report…</p>}>
							<Markdown disallowedElements={["img"]} unwrapDisallowed>{report}</Markdown>
						</Suspense>
					</div>
				</section>
			)}

			{phase === "complete" && state.incidentId && <ResolveForm key={state.incidentId} id={state.incidentId} onResolve={onResolve} />}
		</aside>
	);
}

function ResolveForm({ id, onResolve }: { id: string; onResolve: (id: string, r: string, f: string, o: Outcome) => Promise<boolean> }) {
	const [rootCause, setRootCause] = useState("");
	const [resolution, setResolution] = useState("");
	const [outcome, setOutcome] = useState<Outcome>("resolved");
	const [saved, setSaved] = useState<"idle" | "saving" | "done" | "error">("idle");

	async function submit(ev: React.FormEvent) {
		ev.preventDefault();
		setSaved("saving");
		try {
			setSaved((await onResolve(id, rootCause.trim(), resolution.trim(), outcome)) ? "done" : "error");
		} catch {
			setSaved("error");
		}
	}

	if (saved === "done") {
		return (
			<section className="resolve done-box">
				<h3>Saved</h3>
				<p>Recorded as <strong>{outcome}</strong>. Future similar incidents will cite this as precedent.</p>
			</section>
		);
	}

	return (
		<section>
			<h3>Mark resolved</h3>
			<form className="resolve" onSubmit={submit}>
				<label>
					Root cause
					<input value={rootCause} onChange={(e) => setRootCause(e.target.value)} placeholder="What actually caused it?" required />
				</label>
				<label>
					Resolution
					<input value={resolution} onChange={(e) => setResolution(e.target.value)} placeholder="What fixed it?" required />
				</label>
				<label>
					Outcome
					<select value={outcome} onChange={(e) => setOutcome(e.target.value as Outcome)}>
						<option value="resolved">Resolved</option>
						<option value="mitigated">Mitigated</option>
						<option value="unresolved">Unresolved</option>
					</select>
				</label>
				<button type="submit" disabled={saved === "saving"}>{saved === "saving" ? "Saving…" : "Save outcome"}</button>
				{saved === "error" && <p className="err">Could not save. Try again.</p>}
			</form>
		</section>
	);
}
