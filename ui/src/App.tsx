import { useAgentChat } from "@cloudflare/ai-chat/react";
import { useAgent } from "agents/react";
import { useEffect, useRef, useState } from "react";
import { InvestigationPanel } from "./Panel";
import type { TriageState } from "../../src/types";

const EXAMPLES = [
	"ECONNREFUSED orders-db:5432 FATAL: sorry, too many clients already. payments-api checkout requests timing out",
	"Users report login is slow, auth-api p99 latency at 4s since the last deploy",
	"Getting 502s from payments-api right after the 14:02 deploy",
];

// Keep in sync with MAX_MESSAGE_BYTES in src/limits.ts (the server enforces it; this just warns early).
const MAX_BYTES = 8 * 1024;
const bytes = (s: string) => new TextEncoder().encode(s).length;

function sessionName(): string {
	try {
		const saved = localStorage.getItem("triage-session");
		if (saved) return saved;
		const fresh = "oncall-" + Math.random().toString(36).slice(2, 8);
		localStorage.setItem("triage-session", fresh);
		return fresh;
	} catch {
		return "oncall-demo";
	}
}

export function App() {
	const [name, setName] = useState(sessionName);
	const [state, setState] = useState<TriageState>({ phase: "idle", steps: [] });
	const [connected, setConnected] = useState(false);
	const [input, setInput] = useState("");
	const endRef = useRef<HTMLDivElement>(null);

	const agent = useAgent<TriageState>({
		agent: "TriageAgent",
		name,
		onStateUpdate: setState,
		onOpen: () => setConnected(true),
		onClose: () => setConnected(false),
	});
	const { messages, sendMessage, status, clearHistory, error, clearError } = useAgentChat({ agent });
	const busy = status === "submitted" || status === "streaming";

	useEffect(() => {
		endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
	}, [messages, status]);

	function send(text: string) {
		const t = text.trim();
		if (!t || busy || bytes(t) > MAX_BYTES) return;
		clearError?.();
		sendMessage({ text: t });
		setInput("");
	}

	function newSession() {
		clearHistory();
		const fresh = "oncall-" + Math.random().toString(36).slice(2, 8);
		try {
			localStorage.setItem("triage-session", fresh);
		} catch {
			/* storage unavailable: session just won't persist */
		}
		setState({ phase: "idle", steps: [] });
		setName(fresh);
	}

	return (
		<div className="app">
			<header className="top">
				<div className="brand">
					<span className="logo" aria-hidden="true" />
					<h1>Incident Triage</h1>
				</div>
				<div className="top-right">
					<span className={`conn ${connected ? "on" : "off"}`}>{connected ? "connected" : "connecting…"}</span>
					<button className="ghost" onClick={newSession}>
						New session
					</button>
				</div>
			</header>

			<main className="layout">
				<section className="chat" aria-label="Chat">
					<div className="messages">
						{messages.length === 0 && (
							<div className="empty">
								<p>Paste an error or describe a production issue. The agent will classify it, check runbooks, service health and past incidents, then report back.</p>
								<div className="examples">
									{EXAMPLES.map((ex) => (
										<button key={ex} className="example" onClick={() => send(ex)} disabled={!connected}>
											{ex}
										</button>
									))}
								</div>
							</div>
						)}
						{messages.map((m) => {
							const text = m.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
							if (!text) return null;
							return (
								<div key={m.id} className={`msg ${m.role}`}>
									<div className="bubble">{text}</div>
								</div>
							);
						})}
						{status === "submitted" && <div className="msg assistant"><div className="bubble typing">Analyzing…</div></div>}
						<div ref={endRef} />
					</div>
					{error && (
						<div className="error-banner" role="alert">
							{error.message}
						</div>
					)}
					<form
						className="composer"
						onSubmit={(e) => {
							e.preventDefault();
							send(input);
						}}
					>
						<textarea
							value={input}
							onChange={(e) => setInput(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && !e.shiftKey) {
									e.preventDefault();
									send(input);
								}
							}}
							placeholder="Paste an error or describe the issue…"
							rows={3}
							aria-label="Message"
						/>
						<span className={`counter${bytes(input) > MAX_BYTES ? " over" : ""}`} aria-live="polite">
							{bytes(input) > MAX_BYTES ? `${((bytes(input) - MAX_BYTES) / 1024).toFixed(1)} KB over the 8 KB limit` : bytes(input) > MAX_BYTES * 0.75 ? `${(bytes(input) / 1024).toFixed(1)} / 8 KB` : ""}
						</span>
						<button type="submit" disabled={!connected || busy || !input.trim() || bytes(input) > MAX_BYTES}>
							Send
						</button>
					</form>
				</section>

				<InvestigationPanel
					state={state}
					onResolve={(id, rootCause, resolution, outcome) => agent.call("resolveIncident", [id, rootCause, resolution, outcome]) as Promise<boolean>}
				/>
			</main>
		</div>
	);
}
