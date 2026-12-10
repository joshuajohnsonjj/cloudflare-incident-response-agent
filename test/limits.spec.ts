import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { MAX_MESSAGE_BYTES, allow, byteLength, clientIp, tooManyRequests } from "../src/limits";

const denyAll = { limit: async () => ({ success: false }) } as unknown as RateLimit;
const allowAll = { limit: async () => ({ success: true }) } as unknown as RateLimit;

describe("allow()", () => {
	it("allows when under the limit and blocks when over", async () => {
		expect(await allow(allowAll, "1.2.3.4")).toBe(true);
		expect(await allow(denyAll, "1.2.3.4")).toBe(false);
	});
	it("keys the limiter by the given key", async () => {
		const limit = vi.fn(async () => ({ success: true }));
		await allow({ limit } as unknown as RateLimit, "9.9.9.9");
		expect(limit).toHaveBeenCalledWith({ key: "9.9.9.9" });
	});
	it("fails open when the binding is missing, the IP is unknown, or the limiter throws", async () => {
		expect(await allow(undefined, "1.1.1.1")).toBe(true);
		expect(await allow(denyAll, undefined)).toBe(true);
		const boom = { limit: async () => { throw new Error("down"); } } as unknown as RateLimit;
		expect(await allow(boom, "1.1.1.1")).toBe(true);
	});
});

describe("429 response", () => {
	it("is JSON with a clear message and Retry-After", async () => {
		const res = tooManyRequests();
		expect(res.status).toBe(429);
		expect(res.headers.get("Retry-After")).toBe("60");
		const body = (await res.json()) as { error: string; message: string };
		expect(body.error).toBe("rate_limited");
		expect(body.message).toMatch(/rate limit/i);
	});
});

describe("size helpers", () => {
	it("counts bytes, not characters", () => {
		expect(byteLength("abc")).toBe(3);
		expect(byteLength("é")).toBe(2);
		expect(MAX_MESSAGE_BYTES).toBe(8192);
	});
	it("reads the client IP from Cloudflare's header", () => {
		expect(clientIp(new Request("http://x", { headers: { "cf-connecting-ip": "5.6.7.8" } }))).toBe("5.6.7.8");
		expect(clientIp(new Request("http://x"))).toBeUndefined();
	});
});

describe("worker routing", () => {
	const withLimiters = (l: RateLimit) => ({ ...env, CONNECT_LIMITER: l, MOCK_LIMITER: l }) as typeof env;
	const ip = { headers: { "cf-connecting-ip": "5.6.7.8" } };

	it("returns 429 on /agents/* and /mock/* when the IP is over its limit", async () => {
		for (const path of ["/agents/triage-agent/s1", "/mock/services"]) {
			const res = await worker.fetch(new Request(`http://localhost${path}`, ip), withLimiters(denyAll));
			expect(res.status).toBe(429);
			expect(res.headers.get("Retry-After")).toBe("60");
		}
	});
	it("serves /mock/* normally when under the limit", async () => {
		expect((await worker.fetch(new Request("http://localhost/mock/services", ip), withLimiters(allowAll))).status).toBe(200);
	});
	it("does not rate limit /health or token-protected admin routes", async () => {
		expect((await worker.fetch(new Request("http://localhost/health", ip), withLimiters(denyAll))).status).toBe(200);
		expect((await worker.fetch(new Request("http://localhost/admin/seed", { ...ip, method: "POST" }), withLimiters(denyAll))).status).not.toBe(429);
	});
});
