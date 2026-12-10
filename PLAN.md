# Incident Triage Agent: MVP Implementation Plan

An on-call assistant on Cloudflare. The engineer pastes an error or describes a prod issue in a chat UI. The agent classifies it, runs a multi-step investigation workflow (runbooks, service health, prior incidents), and reports back with a diagnosis and next steps.

**Goal:** demonstrate the flow end to end. It is an MVP, not a production POC.

## 1. Assignment checklist

| Requirement | Our answer |
|---|---|
| LLM | Llama 3.3 on Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) |
| Workflow / coordination | Agents SDK `Agent` (a Durable Object) that starts a Cloudflare **Workflow** for the investigation |
| User input | React chat UI served from the same Worker via static assets |
| Memory / state | Agent SQL (DO SQLite) for incident history, plus synced agent `state` for live progress |
| Extra | Vectorize for runbook retrieval. Mock service endpoints for health checks |
| Submission | `PROMPTS.md` holds the AI-assistant prompt history (required) |

## 2. Architecture

```
Browser (React + useAgent/useAgentChat)
   │ WebSocket
   ▼
Worker (routeAgentRequest + /mock/* routes)
   │
   ├── TriageAgent (Durable Object, extends AIChatAgent)
   │     • chat loop, streams replies
   │     • classifies each message first; starts the workflow if it is an incident
   │     • SQL: incidents table (history)
   │     • state: { phase, steps[], report } → broadcast to UI
   │     └── runs ──► InvestigationWorkflow (Cloudflare Workflow)
   │                    1. classify        → Workers AI (Llama 3.3, JSON out)
   │                    2. runbook lookup  → Workers AI embed + Vectorize query
   │                    3. health checks   → fetch /mock/services/:name/health
   │                    4. history lookup  → agent SQL (similar past incidents)
   │                    5. synthesize      → Llama 3.3 writes the report
   │                    6. persist + report back to agent
   │
   ├── Workers AI binding (AI)
   ├── Vectorize index (runbooks)
   └── Mock services (same Worker, /mock/*)
```

**Key decisions**

- **One Worker, one repo.** The mock services are just routes in the Worker. This avoids multiple deployments.
- **The chat agent stays thin.** It converses, decides to start an investigation, and renders results. The workflow does the deterministic multi-step work, so each step is durable, retryable, and visible.
- **Progress is visible.** The workflow reports each step to the agent, which calls `setState`. The UI then shows a live step timeline. This is the best part of the demo.
- **Classification returns structured JSON.** It covers category (e.g. `db`, `network`, `deploy`, `capacity`, `dependency`), severity (SEV1–3), suspected services, and a short summary. The prompt asks for JSON and the code validates it with a fallback.

## 3. Data model

**Agent SQL**

```sql
CREATE TABLE incidents (
  id TEXT PRIMARY KEY,
  created_at INTEGER,
  description TEXT,
  category TEXT,
  severity TEXT,
  services TEXT,          -- JSON array
  root_cause TEXT,
  resolution TEXT,
  outcome TEXT            -- resolved | mitigated | unresolved
);
```

- Seed 8–10 past incidents on first boot.
- Similarity for the MVP is category + service overlap, ranked by recency. Embedding incidents into Vectorize is a stretch goal.
- Outcome feedback: after the report, the engineer can click "Resolved: [fix]". That updates the row, so the agent learns from it next time.

**Vectorize:** index `runbooks`, 768 dims, cosine (matches `@cf/baai/bge-base-en-v1.5`). Store about 6–8 short markdown runbooks (DB connection exhaustion, high 5xx after deploy, queue backlog, cert expiry, cache stampede, upstream dependency outage). Keep the text in vector metadata so no second store is needed.

**Agent state** (synced to the UI)

```ts
{ investigationId, phase, steps: [{name, status, detail}], report? }
```

## 4. Mock services

Routes served by the Worker:

- `GET /mock/services` lists `auth-api`, `payments-api`, `orders-db`, `search`, `notifications`.
- `GET /mock/services/:name/health` returns `{status: healthy|degraded|down, latencyMs, errorRate, lastDeploy, notes}`.
- Responses come from a static table, with a couple of services deliberately degraded. Optional `?scenario=` or a time-based flip keeps the demo deterministic and still shows variation.
- The workflow calls these over real HTTP via `fetch`, so the "agent calls a service" path is genuine.

## 5. Build phases

Each phase ends in something runnable.

1. **Scaffold (about 30 min).**
   - `npm create cloudflare` with the Agents starter.
   - Configure `wrangler.jsonc` with bindings for the `TriageAgent` DO + SQLite migration, `AI`, Vectorize, and the Workflow.
   - Check `nodejs_compat` is on and `experimentalDecorators` is off.
   - Confirm the starter chat runs locally.
2. **Chat agent + classification.**
   - `TriageAgent extends AIChatAgent`, with a system prompt tuned for on-call triage.
   - Workers AI via `workers-ai-provider` and the AI SDK.
   - Get streaming replies working.
3. **SQL history.**
   - Create the schema and seed it.
   - Add `findSimilarIncidents()` and `saveIncident()`.
4. **Mock services.** Add the routes and the status table.
5. **Vectorize runbooks.**
   - Write the runbook markdown files.
   - Add a one-time seed script or an admin `POST /admin/seed` route that embeds the runbooks and upserts them.
   - Add `searchRunbooks(query)`.
6. **Workflow.**
   - Implement `InvestigationWorkflow` with `step.do` for each step, plus retries and timeouts on the fetch and AI steps.
   - Wire the agent tool `start_investigation` to `runWorkflow`.
   - Add progress callbacks to the agent so state updates stream to the UI.
7. **UI.**
   - Chat pane and a side "Investigation" panel (step timeline, health table, matched runbooks, similar incidents, final report).
   - "Mark resolved" form to close the learning loop.
8. **Polish and submission.**
   - Deploy with `wrangler deploy`.
   - Write the README (architecture diagram, how to run, demo script).
   - Finalize `PROMPTS.md`.

## 6. Demo script (acceptance criteria)

1. Paste `ECONNREFUSED orders-db:5432 ... too many connections` into the chat.
2. The agent classifies it as `db`, SEV2, suspected services `orders-db` and `payments-api`.
3. The timeline shows each step completing: runbook matched ("DB connection exhaustion"), `orders-db` degraded, a similar past incident found.
4. The final report gives a likely cause, ranked next steps with a runbook citation, and a link to the prior incident.
5. Mark it resolved. A second, similar paste then surfaces that incident as precedent.

## 7. Scope cuts (explicitly out)

- Auth, multi-tenant isolation, and rate limiting.
- Real monitoring integrations (Datadog, PagerDuty).
- Embedding-based incident similarity.
- Voice input.
- Automated remediation. The agent suggests only.
- Eval harness. Keep one or two manual test paste cases instead.

## 8. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Llama 3.3 returns malformed JSON | Validate with zod, retry once, fall back to category `unknown` |
| Vectorize is not available locally | Use `wrangler dev --remote` for that binding, or add a keyword-match fallback for local dev |
| Agents SDK and Workflows APIs have shifted recently | Check the current docs before each phase (Agents API, `run-workflows`, chat-agents pages) rather than coding from memory |
| Scope creep | Phases 1–6 are the demo. Phase 7 UI work comes after the backend works end to end |

## 9. Deliverables

- Deployed Worker URL
- Repo with README and architecture diagram
- `PROMPTS.md` containing the AI-assistant prompt history, kept as we go
