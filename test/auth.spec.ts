import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { isAdminPath, requireAdmin } from "../src/auth";

const TOKEN = "test-token-123";
const env = { ADMIN_TOKEN: TOKEN } as Env;
const req = (path: string, init?: RequestInit) => new Request(`http://example.com${path}`, init);
const bearer = (t: string) => ({ headers: { Authorization: `Bearer ${t}` } });

describe("isAdminPath", () => {
	it("matches /admin and anything under it, nothing else", () => {
		for (const p of ["/admin", "/admin/", "/admin/seed", "/admin/anything/else"]) expect(isAdminPath(p)).toBe(true);
		for (const p of ["/administrator", "/health", "/mock/services", "/agents/x", "/"]) expect(isAdminPath(p)).toBe(false);
	});
});

describe("requireAdmin", () => {
	it("allows the correct bearer token", async () => {
		expect(await requireAdmin(req("/admin/seed", bearer(TOKEN)), env)).toBeUndefined();
		expect(await requireAdmin(req("/admin/seed", { headers: { Authorization: `bearer ${TOKEN}` } }), env)).toBeUndefined();
	});
	it("rejects missing, wrong, and non-bearer credentials with 401", async () => {
		for (const init of [undefined, bearer("wrong"), bearer(""), { headers: { Authorization: TOKEN } }, { headers: { Authorization: `Basic ${TOKEN}` } }]) {
			const res = await requireAdmin(req("/admin/seed", init), env);
			expect(res?.status).toBe(401);
			expect(res?.headers.get("WWW-Authenticate")).toContain("Bearer");
		}
	});
	it("fails closed when no token is configured", async () => {
		for (const e of [{}, { ADMIN_TOKEN: "" }]) {
			expect((await requireAdmin(req("/admin/seed", bearer("anything")), e))?.status).toBe(503);
		}
	});
});

describe("worker routing", () => {
	it("GET /health returns the JSON payload", async () => {
		const res = await worker.fetch(req("/health"), env);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("application/json");
		expect(await res.json()).toEqual({ ok: true });
	});

	it("every admin route is 401 without a token, including unknown subpaths and other methods", async () => {
		const cases: [string, string][] = [
			["POST", "/admin/seed"],
			["GET", "/admin/runbooks?q=x"],
			["POST", "/admin/classify"],
			["POST", "/admin/history/reset"],
			["GET", "/admin/does-not-exist"],
			["DELETE", "/admin/seed"],
		];
		for (const [method, path] of cases) {
			const res = await worker.fetch(req(path, { method }), env);
			expect(res.status, `${method} ${path}`).toBe(401);
		}
	});

	it("a wrong token is 401 and a correct token gets past auth", async () => {
		expect((await worker.fetch(req("/admin/runbooks?q=x", bearer("nope")), env)).status).toBe(401);
		// Authorized, but the required `q` is missing: reaches the route (400) without touching Vectorize or AI.
		const res = await worker.fetch(req("/admin/runbooks", bearer(TOKEN)), env);
		expect(res.status).toBe(400);
	});

	it("public routes need no token", async () => {
		expect((await worker.fetch(req("/mock/services"), env)).status).toBe(200);
	});
});
