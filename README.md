# Incident Triage Agent

An AI on-call assistant built on Cloudflare. Live demo available [here](https://incident-triage-agent.joshuajohnsonjj38.workers.dev/). An engineer pastes an error or describes a production problem in a chat UI. The agent classifies it with Llama 3.3, then runs a durable multi-step investigation: it searches runbooks (Vectorize), checks service health (mock endpoints), looks up similar past incidents (SQL), and writes a report with ranked next steps. When the engineer records what actually fixed the problem, that outcome becomes precedent for future incidents.

This is an MVP that demonstrates the flow end to end. It is not a production system. See [Limitations](#limitations).

| Assignment requirement | How it is met |
|---|---|
| LLM | Llama 3.3 70B on Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) |
| Workflow / coordination | Cloudflare **Workflow** (`InvestigationWorkflow`) started by an Agents SDK **Durable Object** (`TriageAgent`) |
| User input | React chat UI served from the same Worker (WebSocket via `useAgent` / `useAgentChat`) |
| Memory / state | Per-session agent state (synced live to the UI) and a shared SQLite incident history (`IncidentHistory` Durable Object) |
| Prompt history | [`PROMPTS.md`](PROMPTS.md) |

## Contents

- [Architecture](#architecture)
- [How a request flows](#how-a-request-flows)
- [The investigation workflow](#the-investigation-workflow)
- [Data model and state](#data-model-and-state)
- [Incident categories](#incident-categories)
- [Project layout](#project-layout)
- [Prerequisites](#prerequisites)
- [Setup](#setup)
- [Local development](#local-development)
- [Testing](#testing)
- [Demo script](#demo-script)
- [HTTP endpoints](#http-endpoints)
- [Deployment](#deployment)
- [Design notes and gotchas](#design-notes-and-gotchas)
- [Reliability and security](#reliability-and-security)
- [Limitations](#limitations)

## Architecture

```mermaid
flowchart TB
    subgraph Browser
        UI["React UI<br/>chat pane + investigation panel<br/>(useAgent / useAgentChat)"]
    end

    subgraph Worker["Cloudflare Worker (src/index.ts)"]
        Router["fetch handler<br/>routeAgentRequest + /mock + /admin"]
        Mock["Mock services<br/>GET /mock/services/:name/health"]
    end

    subgraph DOs["Durable Objects (SQLite)"]
        Agent["TriageAgent<br/>one per chat session<br/>chat loop, classification,<br/>synced state"]
        History["IncidentHistory<br/>one shared instance<br/>incidents table + seed data"]
    end

    WF["InvestigationWorkflow<br/>durable steps with retries"]
    AI["Workers AI<br/>Llama 3.3 70B + bge-base embeddings"]
    VEC[("Vectorize<br/>incident-runbooks<br/>768-dim, cosine")]

    UI <-->|WebSocket| Router
    Router --> Agent
    Router --> Mock
    Agent -->|classify, chat reply| AI
    Agent -->|save / resolve incident| History
    Agent -->|runWorkflow| WF
    WF -->|"mergeAgentState (live progress)"| Agent
    WF -->|classify, write report, embed query| AI
    WF -->|query| VEC
    WF -->|"SELF service binding"| Mock
    WF -->|similar incidents| History
    WF -->|reportComplete| Agent
```

Key decisions:

- **One Worker, one repo.** The mock services are routes in the same Worker, and the workflow reaches them through a `SELF` service binding. That is real HTTP (real routing and JSON), without a second deployment.
- **The chat agent stays thin; the workflow does the investigation.** The agent converses and decides when to investigate. The workflow does the deterministic work, so each step is durable, retryable and visible to the UI.
- **Progress is pushed, not polled.** Each workflow step calls `mergeAgentState`, which updates the agent's state and broadcasts it to the browser. The UI renders that state directly.
- **History is a single shared Durable Object.** Chat sessions are separate agent instances, but they all read and write incident history in one place, so outcomes recorded in one session help every other session.

## How a request flows

```mermaid
sequenceDiagram
    actor Eng as Engineer
    participant UI as React UI
    participant A as TriageAgent (DO)
    participant L as Workers AI (Llama 3.3)
    participant H as IncidentHistory (DO)
    participant W as InvestigationWorkflow
    participant V as Vectorize
    participant M as Mock services

    Eng->>UI: paste error / describe issue
    UI->>A: chat request (WebSocket)
    A->>L: classify (JSON: isIncident, category, severity, services)
    alt not an incident
        A->>L: short conversational reply (streamed)
        A-->>UI: stream reply
    else incident
        A->>H: save incident (status: open)
        A->>W: runWorkflow(description, classification)
        A->>L: acknowledgement reply (streamed)
        A-->>UI: stream reply + state {phase: investigating}
        W->>A: mergeAgentState (classify done)
        W->>L: embed query
        W->>V: top-3 runbooks
        W->>A: mergeAgentState (runbooks done)
        W->>M: GET /mock/services/:name/health
        W->>A: mergeAgentState (health done)
        W->>H: similar past incidents
        W->>A: mergeAgentState (history done)
        W->>L: write report from all evidence
        W->>A: reportComplete(report)
        A-->>UI: state {phase: complete, report, evidence}
    end
    Eng->>UI: "Mark resolved" (root cause, fix, outcome)
    UI->>A: RPC resolveIncident
    A->>H: record outcome (now precedent)
```

In words:

1. The browser opens a WebSocket to `/agents/triage-agent/<session>`. Each session name maps to its own `TriageAgent` instance; the UI keeps the name in `localStorage`.
2. For every user message the agent first **classifies** it with Llama 3.3 (strict JSON, validated with zod, one retry, safe fallback). The `isIncident` flag decides whether to investigate or just chat.
3. For an incident it saves a row in the shared history, starts the workflow, and streams a short acknowledgement. The final report arrives through agent state into the side panel, not as a chat message.
4. The workflow reports each step into agent state as it runs. The UI shows the live timeline, then the evidence and the report.
5. The engineer can record the real root cause and fix. That row is then returned as precedent for similar future incidents, in any session.

## The investigation workflow

[`src/workflows/investigation.ts`](src/workflows/investigation.ts). Each stage is a `step.do`, so it is cached, retried (where noted) and survives restarts.

| # | Step | What it does | Output (shown in UI) |
|---|---|---|---|
| 1 | `classify` | Reuses the agent's classification (or re-classifies). Retries 2x with exponential backoff | category, severity, services |
| 2 | `runbooks` | Embeds `summary + description` with `bge-base-en-v1.5`, queries Vectorize for the top 3 runbooks. Retried | titles, match scores, snippets |
| 3 | `health` | For each suspected service (or all five if none), `GET /mock/services/:name/health` via the `SELF` binding, 5 s timeout. One failing check returns `unknown` rather than failing the step | status, latency, error rate |
| 4 | `history` | Asks `IncidentHistory` for resolved or mitigated incidents ranked by service overlap, then category, then recency | similar incidents with cause and fix |
| 5 | `synthesize` | Llama 3.3 writes the report from the evidence only (Assessment, Evidence, Next steps). Retried; if the model still fails, a deterministic evidence listing is used instead | markdown report |

If any step fails after its retries, it is marked `error`, the workflow calls `reportError`, and the agent moves to `phase: "error"`.

## Data model and state

**Incident history** (SQLite in the shared `IncidentHistory` Durable Object, [`src/history.ts`](src/history.ts)):

```sql
CREATE TABLE incidents (
  id          TEXT PRIMARY KEY,   -- e.g. inc-1a2b3c4d, or seed-001
  created_at  INTEGER NOT NULL,
  description TEXT NOT NULL,
  category    TEXT NOT NULL,      -- database | network | deploy | capacity | dependency | application | unknown
  severity    TEXT NOT NULL,      -- SEV1 | SEV2 | SEV3
  services    TEXT NOT NULL,      -- JSON array
  root_cause  TEXT,
  resolution  TEXT,
  outcome     TEXT NOT NULL       -- open | resolved | mitigated | unresolved
);
```

22 seed incidents are kept in sync with [`src/seed-incidents.ts`](src/seed-incidents.ts) every time the history store starts (rows recorded by real sessions are never touched). Every category and every service appears in at least two resolved or mitigated incidents, each has a root cause, resolution, one-line timeline and (usually) the runbook that applied, and `test/seed-coverage.spec.ts` enforces this. Only `resolved` or `mitigated` rows with a root cause are returned as precedent. Score = `10 x service overlap + 5 x category match + recency (0..1)`.

**Runbooks** ([`runbooks/*.md`](runbooks)): 12 of them, covering database connection exhaustion, slow queries and lock contention, bad deploys, config errors and crash loops, TLS expiry, DNS, queue backlog, cache stampede, disk full, memory leaks and OOM, upstream outages and slow auth. Matches below a **minimum cosine score of 0.65** are dropped, so an incident no runbook covers shows "no match" instead of a wrong runbook (calibrated on 24 relevant queries scoring 0.67-0.86 and 5 unrelated ones scoring at most 0.62; `GET /admin/runbooks?q=...&min=0` shows raw scores). They are embedded into the Vectorize index `incident-runbooks` (768 dimensions, cosine). The markdown is compiled into [`src/runbooks-data.ts`](src/runbooks-data.ts) by `npm run build:runbooks`, because a Worker cannot read files at runtime.

**Agent state** (per session, broadcast to the UI), defined in [`src/types.ts`](src/types.ts):

```ts
{
  phase: "idle" | "investigating" | "complete" | "error",
  investigationId, incidentId, classification,
  steps: [{ name, status: "pending" | "running" | "done" | "error", detail }],
  evidence: { runbooks, health, similar },
  report, error
}
```

## Incident categories

The classifier (Llama 3.3, JSON schema output, validated with zod) assigns every message one of these, plus a severity and the affected services.

| Category | Covers | Runbooks | Mock health scenarios |
|---|---|---|---|
| `database` | Connections, slow queries, locks, replication | `db-connection-exhaustion`, `slow-queries-lock-contention` | `orders-db` pool saturated, or lock waiters |
| `network` | TLS or certificate problems, DNS, connectivity, resets | `tls-cert-expiry`, `dns-resolution-failure` | `notifications` down on an expired cert, or DNS failures across callers |
| `deploy` | Started after a release, rollout, or config or secret change; crash loops and failed startup | `high-5xx-after-deploy`, `config-error-crashloop` | `payments-api` 5xx after a release, or `auth-api` crash looping |
| `capacity` | Disk full, memory and OOM, queue backlog, cache stampede, saturation | `disk-full`, `memory-leak-oom`, `queue-backlog`, `cache-stampede` | read-only `orders-db`, OOMKilled `search`, deep `notifications` queue, collapsed cache hit rate |
| `dependency` | Outage, throttling or slowness in a third-party or upstream provider | `upstream-dependency-outage` | `payments-api` timing out on the card processor |
| `application` | Bugs or slowness inside a running service, abusive traffic such as credential stuffing | `high-latency-on-auth` | `auth-api` slow with a cold JWKS cache |
| `unknown` | Not an incident, or the cause is unclear. Also the fallback if the model fails | none | `healthy` |

- **Severity:** `SEV1` (customer-facing outage or data loss), `SEV2` (major degradation), `SEV3` (minor or contained).
- **Services:** only `auth-api`, `payments-api`, `orders-db`, `search` and `notifications`. Anything else the model names is dropped.
- **Not an incident:** greetings and general questions get `isIncident: false`, a short reply, and no investigation.
- **Fail open:** if the model call fails or returns unusable output, the message is treated as `unknown`, `SEV3`, with no services, and still investigated.

Category drives precedent matching (a category match is worth 5 points) and the guide in the classifier prompt (`src/classify.ts`) keeps the boundaries consistent with the seed data, for example certificate and DNS problems are `network`, queue lag is `capacity`, and a startup config failure is `deploy`, not `application`. The categories are the single list in `src/classify.ts`. To add one, add it there, add a runbook, a mock health scenario (same id as the runbook), at least two seed incidents and a case in `scripts/categories.mjs`; the unit tests fail until each exists.

## Project layout

```
src/
  index.ts              Worker entry: routing, /mock, /admin
  agent.ts              TriageAgent: chat, classify-then-investigate, resolveIncident RPC
  classify.ts           Llama 3.3 JSON classification + zod validation + fallback
  chat-stream.ts        Streams Llama replies as an AI SDK UI stream (see gotchas)
  report.ts             Report prompt, LLM call, deterministic fallback
  history.ts            Incident SQL: schema, seed data, similarity ranking (pure, testable)
  history-store.ts      IncidentHistory Durable Object (shared incident store)
  mock-services.ts      Mock health endpoints and scenarios
  runbooks.ts           Embed, seed and search runbooks in Vectorize
  runbooks-data.ts      GENERATED from runbooks/*.md (npm run build:runbooks)
  workflows/
    investigation.ts    The five-step InvestigationWorkflow
  types.ts              Shared state and evidence types
runbooks/               Source markdown for the runbooks
ui/                     React app (Vite); builds into public/
scripts/
  build-runbooks.mjs    Generates src/runbooks-data.ts
  smoke.mjs             Live end-to-end smoke test
test/                   Vitest suites
wrangler.jsonc          Bindings: AI, Vectorize, 2 Durable Objects, Workflow, SELF
PLAN.md                 Original implementation plan
PROMPTS.md              AI-assistant prompt history
```

## Prerequisites

- **Node.js 22 or newer** (the smoke test uses the built-in `WebSocket`) and npm.
- A **Cloudflare account** with Workers AI and Vectorize available. Free-tier limits apply.
- **Wrangler login:** the `AI` and Vectorize bindings always run against Cloudflare, even in local dev, so you must be logged in and usage may be billed.

## Setup

```bash
npm install
```

```bash
npx wrangler login
```

Create the Vectorize index once per Cloudflare account:

```bash
npx wrangler vectorize create incident-runbooks --dimensions=768 --metric=cosine
```

Create a local admin token. The `/admin/*` routes (runbook seeding and debugging helpers) require it, and they stay disabled until it is set:

```bash
cp .dev.vars.example .dev.vars
```

Then replace the placeholder in `.dev.vars` with a long random value (for example the output of `openssl rand -hex 32`). `.dev.vars` is git-ignored; never commit it.

If npm prints `allow-scripts` warnings for `esbuild` or `workerd`, run `npm approve-scripts` and allow them if local dev complains about a missing binary.

## Local development

Start the Worker and UI (builds the UI into `public/` first, then serves everything on port 8787):

```bash
npm run dev
```

Open <http://localhost:8787>.

Seed the runbooks into Vectorize. Do this once after creating the index, and again after editing any runbook (run `npm run build:runbooks` first):

```bash
export ADMIN_TOKEN=$(grep '^ADMIN_TOKEN=' .dev.vars | cut -d= -f2)
curl -X POST http://localhost:8787/admin/seed -H "Authorization: Bearer $ADMIN_TOKEN"
```

Vectorize is eventually consistent: new vectors can take **2 to 3 minutes** to become searchable. Until then, runbook search returns an empty list and the investigation still completes without runbooks. Check readiness with:

```bash
npx wrangler vectorize info incident-runbooks
```

### UI development with hot reload

Run the Worker and the Vite dev server in two terminals:

```bash
npx wrangler dev
```

```bash
npm run dev:ui
```

Open <http://localhost:5173>. Vite proxies `/agents` (including the WebSocket) and `/mock` to the Worker on 8787.

### Useful scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Build the UI, then `wrangler dev` on :8787 |
| `npm run dev:ui` | Vite dev server with hot reload on :5173 |
| `npm run build:ui` | Build the UI into `public/` |
| `npm run build:runbooks` | Regenerate `src/runbooks-data.ts` from `runbooks/*.md` |
| `npm run typecheck` | Typecheck the Worker and the UI |
| `npm test` | Run unit and Durable Object tests once |
| `npm run test:watch` | Vitest in watch mode |
| `npm run smoke` | Live end-to-end smoke test |
| `npm run test:categories` | Runs one incident per category/runbook through the real agent and checks classification, runbook, health and precedent matching |
| `npm run cf-typegen` | Regenerate `worker-configuration.d.ts` after changing `wrangler.jsonc` |
| `npm run deploy` | Build the UI and deploy |

`public/` is generated output (git-ignored). It must exist for `wrangler dev` to start; `npm run dev` creates it.

## Testing

### Automated tests

```bash
npm run typecheck
npm test
```

| Suite | Covers |
|---|---|
| `test/classify.spec.ts` | JSON extraction and validation, unknown-service filtering, fallback, SSE parsing (guards the doubled-token bug) |
| `test/history.spec.ts` | Seed contents and similarity ranking |
| `test/history-store.spec.ts` | The real shared `IncidentHistory` Durable Object: seeded on first use, resolving an incident makes it precedent, unknown id returns false |
| `test/mock-services.spec.ts` | Health endpoints, a scenario per runbook with rich metrics, unknown service, deploy dates |
| `test/seed-coverage.spec.ts` | Every category and service has 2+ usable seed incidents; runbook links are valid |
| `test/auth.spec.ts` | Admin bearer-token auth (missing, wrong and malformed tokens, fail-closed when unconfigured, every admin route and method), and the `/health` payload |
| `test/runbooks.spec.ts` | Runbook data integrity |
| `test/report.spec.ts` | Report prompt contents and the fallback report |

The test pool opens a remote connection for the `AI` and Vectorize bindings, so you will see `Establishing remote connection` and need to be logged in. None of the tests call the LLM. The message `Tests closed successfully but something prevents 2 Vite servers from exiting` is harmless.

### Live smoke test

With `npm run dev` running and the runbooks seeded:

```bash
npm run smoke
```

It makes real Workers AI calls (a small usage cost). It opens two separate chat sessions over WebSocket:

1. Session A reports an `orders-db` connection incident, waits for the investigation to finish, checks classification, health, runbooks and the report, then marks the incident resolved.
2. Session B reports a similar incident and must find session A's incident as precedent.

It prints `PASS` or a specific failure. It warns, but does not fail, if no runbooks match yet (indexing delay). To test a deployed Worker, pass its URL: `npm run smoke -- https://<your-worker>.workers.dev`.

### Category matching test

Checks that each kind of incident is classified, matched to the right runbook, shown matching health evidence, and linked to precedent. It runs against a live server because it uses the real model, Vectorize and workflow.

```bash
npm run test:categories                                     # local dev server on :8787
npm run test:categories -- https://<your-worker>.workers.dev
npm run test:categories -- http://localhost:8787 dns,disk   # only cases whose name contains one of these
```

It opens a separate chat session per case (4 at a time), sends one realistic message, waits for the investigation to finish, and prints one line per case. Exit code is 1 if any case fails. It takes a couple of minutes and about 3 model calls per case.

| Case | Expected category | Expected top runbook | Must show as degraded or down |
|---|---|---|---|
| `db-connection-exhaustion` | database | db-connection-exhaustion | orders-db |
| `slow-queries-lock-contention` | database | slow-queries-lock-contention | orders-db |
| `high-5xx-after-deploy` | deploy | high-5xx-after-deploy | payments-api |
| `config-error-crashloop` | deploy | config-error-crashloop | auth-api |
| `high-latency-on-auth` | application | high-latency-on-auth | auth-api |
| `tls-cert-expiry` | network | tls-cert-expiry | notifications |
| `dns-resolution-failure` | network | dns-resolution-failure | auth-api, payments-api or notifications |
| `queue-backlog` | capacity | queue-backlog | notifications |
| `cache-stampede` | capacity | cache-stampede | search or orders-db |
| `disk-full` | capacity | disk-full | orders-db |
| `memory-leak-oom` | capacity | memory-leak-oom | search |
| `upstream-dependency-outage` | dependency | upstream-dependency-outage | payments-api |
| `not-incident-greeting`, `not-incident-question` | no investigation starts | | |
| `no-runbook-match` (GPU quota) | investigated, no runbook | none | everything healthy |

For each incident case it asserts: the investigation completes; the category matches; at least one expected service was classified; the top runbook is the expected one (or none); an expected service shows degraded or down in the health evidence (so the evidence fits the story); a past incident in the same category was cited as precedent; and the report has a Next steps section.

Limits: it is a regression check with one phrasing per category, not a labelled evaluation set, and the model is not deterministic, so a failure on a borderline case is worth rerunning before changing prompts. All cases passed against the deployed Worker when this was added.

### Manual checks

```bash
curl http://localhost:8787/mock/services
curl http://localhost:8787/mock/services/orders-db/health
curl "http://localhost:8787/mock/services/orders-db/health?scenario=healthy"
curl http://localhost:8787/health
```

The `/admin/*` helpers need the token from [Local development](#local-development) (`export ADMIN_TOKEN=...`):

```bash
curl -X POST http://localhost:8787/admin/classify -H "Authorization: Bearer $ADMIN_TOKEN" -d '{"description":"auth-api p99 latency 4s since the last deploy"}'
curl "http://localhost:8787/admin/runbooks?q=too%20many%20connections" -H "Authorization: Bearer $ADMIN_TOKEN"
curl -X POST http://localhost:8787/admin/history/reset -H "Authorization: Bearer $ADMIN_TOKEN"   # back to seed incidents
```

Mock scenarios (`?scenario=`): there is one per runbook id (for example `disk-full`, `queue-backlog`, `dns-resolution-failure`), plus `healthy` and `outage`. Each shows what monitoring would plausibly show for that situation: which services are degraded or down, and situation-specific metrics (pool usage, queue depth, memory and restarts, WAL size, cache hit rate, certificate age, lock waiters and so on). `default` and `degraded` are aliases of `db-connection-exhaustion`. During an investigation the health step requests the scenario of the best-matching runbook, or `healthy` if none matched, so the evidence fits the incident. This coupling exists only because the health data is mock.

The workflow's per-step inputs and outputs are visible while `wrangler dev` is running:

```bash
curl http://localhost:8787/cdn-cgi/local/explorer/api/workflows/investigation-workflow/instances
```

## Demo script

1. Open the app and click the first example (or paste `ECONNREFUSED orders-db:5432 FATAL: sorry, too many clients already. payments-api checkout requests timing out`).
2. The chat acknowledges the incident. The panel shows the classification (SEV2, `orders-db`, `payments-api`) and the five steps completing one by one.
3. The panel then shows `orders-db` and `payments-api` degraded, the matched "DB connection exhaustion" runbook, similar past incidents, and a report with a ranked list of next steps.
4. Fill in **Mark resolved** (root cause, resolution) and save.
5. Click **New session**, then report a similar incident. The earlier incident appears under "Similar past incidents", and the report can cite it as precedent. This works across sessions because history is shared.
6. Send a non-incident message such as "what can you do?" and notice that no investigation starts.

## HTTP endpoints

| Route | Purpose |
|---|---|
| `GET /` | The UI (static assets) |
| `WS /agents/triage-agent/:session` | Agent connection: chat, state sync, RPC |
| `GET /health` | Liveness check; returns `{"ok": true}` |
| `GET /mock/services` | List mock services |
| `GET /mock/services/:name/health[?scenario=]` | Mock health check |
| `POST /admin/seed` | Embed runbooks and upsert into Vectorize (**auth required**) |
| `GET /admin/runbooks?q=` | Search runbooks, for debugging (**auth required**) |
| `POST /admin/classify` | Classify a description, for debugging (**auth required**) |
| `POST /admin/history/reset` | Delete all incidents (including smoke-test data) and restore the seed incidents (**auth required**) |

Every route under `/admin` requires `Authorization: Bearer <ADMIN_TOKEN>`. The check runs before routing, so unknown `/admin/*` paths and any HTTP method get `401` without a valid token. If `ADMIN_TOKEN` is not configured the routes return `503` (fail closed) instead of being left open. The token is compared in constant time. The chat WebSocket and the `/mock/*` routes are public, as they are in a real deployment of this kind of demo; see [Limitations](#limitations).

## Deployment

```bash
npx wrangler vectorize create incident-runbooks --dimensions=768 --metric=cosine
```

(Skip if it already exists.) Then:

```bash
npm run deploy
```

Set the admin token as a secret on the deployed Worker (the value is read from stdin, so it is not echoed):

```bash
grep '^ADMIN_TOKEN=' .dev.vars | cut -d= -f2 | npx wrangler secret put ADMIN_TOKEN
```

Or generate a different production-only token and paste it when prompted by `npx wrangler secret put ADMIN_TOKEN`. Seed the runbooks against the deployed URL (skip if the index is already seeded) and wait a few minutes for indexing:

```bash
curl -X POST https://<your-worker>.workers.dev/admin/seed -H "Authorization: Bearer $ADMIN_TOKEN"
```

Then run `npm run smoke -- https://<your-worker>.workers.dev`.

Configuration notes:

- The `SELF` service binding in `wrangler.jsonc` points at the Worker's own name (`incident-triage-agent`). If you rename the Worker, change both.
- The mock health URL base is, in order: `vars.MOCK_BASE_URL` (optional override), the origin the engineer connected through, then `http://localhost:8787`. With the `SELF` binding the host is not used for routing, so the default works unchanged.
- Migrations are append-only: `v1` creates `TriageAgent`, `v2` creates `IncidentHistory`. Add new tags for later changes; never edit old ones.
- The deployed Worker was verified with `npm run smoke` against its public URL, including the `SELF` binding and shared history.

## Design notes and gotchas

- **Classify first, then investigate, in code.** An earlier design had the LLM call a `start_investigation` tool. With `workers-ai-provider` 4.0.1, Llama 3.3's streamed tool arguments arrived garbled, so the tool call failed validation. Starting the workflow deterministically from the classification is more reliable and cheaper.
- **Direct Llama streaming.** The same provider also doubled every text token, because Llama 3.3's stream carries the text in two fields (`response` and `choices[0].delta.content`) and the provider emits a delta for each. [`src/chat-stream.ts`](src/chat-stream.ts) streams from `env.AI.run` directly and reads exactly one field per chunk. The parser has a regression test.
- **Workers freeze the clock at module load.** `new Date()` at the top level returns 1970, so the mock deploy dates are computed per request. A test guards this.
- **Shared history needs a separate Durable Object.** Agent SQL is per instance, and each chat session is its own instance, so incident history lives in `IncidentHistory` instead.
- **Decorators in tests.** `agent.ts` uses the standard `@callable()` decorator. Do not enable `experimentalDecorators` in `tsconfig.json`. The test transformer cannot emit standard decorators, so `vitest.config.mts` uses its legacy mode. This affects tests only.
- **Vectorize indexing delay.** Upserted vectors take minutes to become queryable. The runbook step returns an empty result rather than failing during that window.
- **Report persistence.** The report lives in agent state only; it is not stored in the incident row. Starting a new investigation in the same session replaces it.
- **Stale browser state.** The UI tolerates saved state from older builds (for example similar incidents without a `description`).

## Reliability and security

### Rate limiting and message size
- **Per-IP rate limits** use Cloudflare's Rate Limiting binding (`ratelimits` in `wrangler.jsonc`), keyed on `CF-Connecting-IP`:

  | Binding | Applies to | Limit |
  |---|---|---|
  | `CONNECT_LIMITER` | `/agents/*` (chat connections and requests) | 30 per 60s |
  | `CHAT_LIMITER` | each chat message (checked in the agent before any model call) | 20 per 60s |
  | `MOCK_LIMITER` | `/mock/*` | 60 per 60s |

  Over the limit, HTTP routes return `429` with a JSON body and `Retry-After`. Chat messages travel over the WebSocket, so the same condition arrives as an error message in the chat UI.
- **Message size cap: 8 KB** (bytes, not characters). An oversized message is rejected with a clear error, replaced with a placeholder in the stored transcript, and never sent to a model. The UI shows a byte counter and disables Send over the limit.
- The binding is approximate and counts per Cloudflare location, so it reduces abuse but is not a strict global cap. In a live test, a burst of 250 requests over one keep-alive connection was limited after about 60, while 300 requests spread over 30 parallel connections were not blocked at all. Treat it as a speed bump; a strict limit would need a Durable Object counter. It fails open: if the binding is missing or errors, requests are allowed. Internal calls (the workflow's service-binding requests) and local dev carry no client IP and are not limited.
- Tune the numbers in `wrangler.jsonc` (`period` must be 10 or 60). Invoking the limiter in `wrangler dev` is not guaranteed to enforce; the unit tests use a stub limiter.

### Error handling
- All Workers AI calls go through `src/ai.ts`: a timeout per attempt (classify 20s, report 25s, embeddings 15s), retries with exponential backoff and jitter on transient errors (timeouts, 429, 5xx), and no retry for invalid requests.
- **Streaming chat:** opening the stream and the first token are retried (nothing has been shown yet). After that, an idle timeout watches for stalls. If the stream breaks mid-reply, the text already shown is kept and an "interrupted" note is appended.
- **Workflow steps** each have their own retry, exponential backoff and timeout (`STEP_POLICY` in `src/workflows/investigation.ts`). The report step falls back to a plain evidence listing if the model fails or returns a malformed report, so an investigation always finishes.
- **Messages:** users see short, specific messages ("The AI model took too long to respond", "Message too large", "Rate limit exceeded"). Raw errors and stack traces stay in the logs.

### Prompt-injection mitigations
Pasted logs and code, and incident notes stored by earlier sessions, are untrusted. `src/prompt-safety.ts`:
- strips control and bidi characters, caps lengths, and neutralizes anything that looks like our own delimiters;
- wraps untrusted text in `<untrusted_...>` blocks in every prompt (classifier, chat, report), with system-prompt rules to treat it as data;
- validates model output: the classification is schema-checked against an allowlist, and the report must have the required sections, is length-capped, and has images and raw HTML removed (so injected text cannot make the UI load a URL). Otherwise the deterministic evidence report is used;
- logs a warning when the input matches common injection phrases (a heuristic only).

This is mitigation, not a guarantee: no prompt can make an LLM immune. The model has no tools and cannot take actions, so the worst case is misleading text, not side effects.

### Security audit
Fixed:
- **Stored prompt injection.** Free text saved to the shared incident history (description, root cause, resolution) is cleaned and length-capped on write, and delimited as untrusted data when it is read back into a prompt.
- **Anyone could resolve any incident.** Incident ids are visible to every session via the "similar incidents" list. Each incident now records the session that created it, and only that session can resolve it. Callable arguments are validated at runtime. Existing incidents with no recorded owner cannot be modified (use `POST /admin/history/reset` to clear them).

Known limitations (not fixed yet):
- **No WebSocket `Origin` check.** A malicious web page could open a socket to the deployed Worker from a visitor's browser (cross-site WebSocket hijacking) and drive their session.
- **Session names are client-chosen and guessable.** The session name is the Durable Object id. Anyone who learns it can attach to that session, and the incident ownership check is only as strong as that name.
- **The workflow's health-check base URL** comes from the connection's request origin when `MOCK_BASE_URL` is unset. Deployed, calls go through the `SELF` service binding; the plain-`fetch` fallback could be pointed elsewhere.
- **No authentication on chat or `/mock/*`.** Anyone with the URL can use the app and your Workers AI quota; the rate limits only slow them down.
- **Rate limits are approximate** (per location, eventually consistent) and keyed on IP, which is shared behind NAT or proxies and easy to rotate. Cloudflare recommends stable identifiers where available.
- **Remaining hardening not done:** security headers on responses, CORS policy on `/mock/*`, a dependency audit (`npm audit`) in CI, admin token rotation, and a cap on concurrent investigations per session.

## Limitations

- **Mock data.** Service health is scenario-based JSON chosen from the matched runbook, and the runbooks and seed incidents are invented. Nothing connects to real monitoring.
- **Limited auth.** Only `/admin/*` is protected. The chat agent and `/mock/*` routes are public (with per-IP rate limits), so anyone with the URL can start investigations and use your Workers AI quota. There is no user identity or multi-tenant isolation. See [Reliability and security](#reliability-and-security).
- **Classifier accuracy.** Llama 3.3 sometimes picks `application` where `deploy` fits, or misses a secondary service. The `isIncident` flag and the fallback keep the flow working, but categories are not authoritative.
- **Simple similarity.** Precedent matching uses service overlap, category and recency, not embeddings.
- **Suggestions only.** The agent recommends actions and never runs them.
- **One investigation at a time per session.** A new incident replaces the previous one in the panel.
- **No voice input.** The only evaluation is the smoke test and the 15-case category test; there is no larger labelled set, and the category test covers one phrasing per category.
- **Local dev uses remote bindings,** so it needs network access and can incur usage charges.
