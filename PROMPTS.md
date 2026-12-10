# Prompt history

AI-assisted coding is encouraged for this assignment; this file records the prompts given to the assistant (Claude Code), in order.

## 1. Project kickoff

> Want to start a new project. These are my basic requirements: [Cloudflare assignment text: LLM (Llama 3.3 on Workers AI), workflow/coordination, user input via chat/voice, memory or state; prompt history required.]
>
> The idea to build is an incident-triage agent for use by an on-call engineer. It will consist of a chat UI where the engineer can paste an error or describe a production issue. Use Llama 3.3 on Workers AI to classify the issue and suggest next steps for triage. It should have history of previous incidents in SQL storage so that it can learn and leverage from prior outcomes. We will expose some mock service endpoints so that the agent can call out to the service to get a health/status check. The agent will then run a workflow that runs through various steps, checks runbooks in Vectorize, calls status/health checks, checks prior incident history, and reports back at the end of the investigation.
>
> The goal here is an MVP to demonstrate the flow, not a fully functional POC. Plan out an implementation plan for this build.

Result: `PLAN.md`

## 2. Project folder

> Create a project folder within Documents

## 3. Scaffold

> Looks good, continue with scaffold

Result: Worker + Agents SDK skeleton (see git history / PLAN.md phase 1)

## 4. Walkthrough

> First, walk me thru the current workflow steps that were scaffolded and the request flow for user prompts to the agent

## 5. Phase 2

> Continue phase 2

Result: validated JSON classification (`src/classify.ts`), classify-first chat flow, direct Llama streaming (`src/chat-stream.ts`). Found and worked around two issues: tool-call args and text deltas arrived doubled through `workers-ai-provider` 4.0.1 (Llama 3.3 sends the same text in `response` and `choices[0].delta.content`).

## 6. Phases 3-5 in parallel

> What are the remaining phases

> For phases 3-5 implement in parallel with sub agents

Result: three sub-agents built SQL history (`src/history.ts`), mock services (`src/mock-services.ts`) and Vectorize runbooks (`src/runbooks.ts`, `runbooks/*.md`) concurrently, each owning separate files and one workflow step. Integration run verified the classify, runbooks, health and history steps live in one workflow instance.

## 7. Phase 6

> Yes, do phase 6

Result: Llama 3.3 report synthesis with evidence-only prompt and deterministic fallback (`src/report.ts`), live per-step progress and evidence merged into agent state, workflow error handling (`onWorkflowError`), mock deploy dates made relative to today.

## 8. Phase 7

> Yes, start phase 7

Result: Vite + React UI in `ui/` (builds into `public/`): chat pane, live investigation panel (timeline, health table, runbooks, similar incidents, report), "Mark resolved" form wired to the agent's `resolveIncident` RPC. Verified in the browser pane, including the resolve-then-precedent loop.

## 9. Fix issues, write README

> Fix the encountered issues, then write a detailed README with architecture diagram as well as local dev/test instructions.

Result: incident history moved into a shared `IncidentHistory` Durable Object (shared across sessions); readable incident ids and labels; workflow health calls go through a `SELF` service binding with request-origin fallback; react-markdown lazy-loaded; `public/` git-ignored; UI tolerates older saved state; test transform fixed for decorators; `npm run smoke` end-to-end script; `README.md` with Mermaid diagrams.

## 10. Git, push, deploy

> Init git and push current work to remote https://github.com/joshuajohnsonjj/cloudflare-incident-response-agent.git

> Yes, deploy

Result: repository initialised and pushed; Worker deployed to Cloudflare and smoke-tested against the public URL.

## 11. Admin auth and /health

> We need to auth protect the admin routes. Correct /health endpoint to return expected json payload.

Result: `/admin/*` requires `Authorization: Bearer <ADMIN_TOKEN>` (constant-time compare, fails closed with 503 if unset, checked before routing); `ADMIN_TOKEN` set as a Worker secret and in git-ignored `.dev.vars`; `/health` added to `run_worker_first` so it returns JSON instead of the SPA fallback; auth/routing tests; README updated.

## 12. History reset route

> Yes, add it (an authenticated route to clear the leftover smoke-test incidents from the deployed history)

Result: `POST /admin/history/reset` (bearer-token protected) deletes all incidents and restores the 10 seed incidents; `IncidentHistory.reset()` plus `resetHistory()` in `src/history.ts`; store and auth tests; README endpoint table updated.

## 13. Rate limiting, resilience, prompt-injection protection, security audit

> For our public (chat and investigation) endpoints add per-IP rate limiting on Cloudflare's Rate Limiting binding, cap message size at 8KB, and return 429 with a clear message. Add error handling such as reasonable timeouts on AI model calls, stream interruption handling, reasonable retries, and useful error messages on failures. Steps in the workflow should have retry and backoff logic. We need some prompt injection protection on raw code that may be inserted into the prompt. Furthermore do a basic security audit to identify any glaring vulnerabilities. Get back to me with a plan for these 3 areas before proceeding.

> Continue with the proposed order of work. For audit fixes just fix prompt injection and audit items 1 & 2. The remainder just note in the README as known limitations for now.

Result: plan reviewed first, then implemented. `src/ai.ts` (timeouts, retries with backoff, safe error messages), stream interruption handling and per-step workflow policies, `src/limits.ts` plus `ratelimits` bindings (per-IP 429s on `/agents/*` and `/mock/*`, per-message limit and 8 KB cap in the agent, UI error banner and byte counter), `src/prompt-safety.ts` (sanitizing, untrusted delimiters, report validation), incident ownership and input cleaning for the shared history. Remaining audit findings are documented as known limitations in the README.

## 14. Data audit and richer seed data

> Let's think through the seed data in our endpoints and our mock runbooks. The goal is adequate variety and detail to demonstrate a legitimately functioning MVP. Audit that data, then let me know the various categories we are able to classify.

Result: audit found static health data that contradicted most incident types, no relevance cutoff on runbook retrieval, runbook gaps, classifier/seed category mismatches, and thin seed data.

> Yes, implement the recommended runbook improvements and new additions. Add a minimum score cutoff. Make mock health vary by incident with richer field data relevant to the situation. Expand the seed incidents to have at least 2 per category and service. Then add to the smoke script or a new test script a test that runs through each potential category and ensures proper matching.

Result: 5 new runbooks (12 total); minimum score cutoff 0.65 calibrated on 24 relevant and 5 unrelated queries; mock health scenario per runbook with situation-specific metrics, chosen from the matched runbook; 22 seed incidents (every category and service at least twice) with timelines and runbook links, synced on startup without wiping real history; classifier category guidance; `npm run test:categories` (15 cases) plus unit tests for coverage, scenarios and the cutoff.

## 15. Document categories and the test, push, final deploy

> Add info to the README about our available categories and this test, and then push all commits to the remote.

Result: README gained an "Incident categories" section (categories, runbooks and mock scenarios per category, severities, services, how to add a category) and a rewritten "Category matching test" section with the full case table; all commits pushed to GitHub.

> Deploy these updates and then make sure PROMPTS.md is up to date and push the final commit to GitHub.

Result: Worker redeployed and verified (`/health`, admin auth, mock scenarios); `PROMPTS.md` brought up to date through this step.
