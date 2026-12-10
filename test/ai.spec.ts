import { describe, expect, it, vi } from "vitest";
import { AiError, backoffDelay, publicErrorMessage, toAiError, withRetries, withTimeout } from "../src/ai";

const noSleep = async () => {};

describe("toAiError", () => {
	it("classifies common failures", () => {
		expect(toAiError(new Error("request timed out"), "x").kind).toBe("timeout");
		expect(toAiError(new Error("429 Too Many Requests"), "x").kind).toBe("rate_limited");
		expect(toAiError(new Error("503 Service Unavailable"), "x").kind).toBe("unavailable");
		expect(toAiError(new Error("400 Bad Request: invalid input"), "x").kind).toBe("invalid");
		expect(toAiError("weird", "x").kind).toBe("unknown");
	});
	it("never exposes the raw error in the user message", () => {
		const e = toAiError(new Error("secret internal stack at /srv/app.js:12 token=abc"), "x");
		expect(e.userMessage).not.toContain("secret");
		expect(publicErrorMessage(new Error("secret"))).not.toContain("secret");
	});
});

describe("withTimeout", () => {
	it("rejects with a timeout AiError when the call hangs", async () => {
		await expect(withTimeout(new Promise(() => {}), 10, "slow")).rejects.toMatchObject({ kind: "timeout" });
	});
	it("passes through a fast result", async () => {
		await expect(withTimeout(Promise.resolve(7), 50, "fast")).resolves.toBe(7);
	});
});

describe("withRetries", () => {
	it("retries transient failures and then succeeds", async () => {
		const op = vi.fn().mockRejectedValueOnce(new Error("503 unavailable")).mockRejectedValueOnce(new Error("timeout")).mockResolvedValue("ok");
		const sleep = vi.fn(noSleep);
		await expect(withRetries(op, { label: "t", timeoutMs: 100, retries: 2, sleep })).resolves.toBe("ok");
		expect(op).toHaveBeenCalledTimes(3);
		expect(sleep).toHaveBeenCalledTimes(2);
	});
	it("gives up after the retry budget with a typed error", async () => {
		const op = vi.fn().mockRejectedValue(new Error("503 unavailable"));
		const err = await withRetries(op, { label: "t", timeoutMs: 100, retries: 1, sleep: noSleep }).catch((e) => e);
		expect(err).toBeInstanceOf(AiError);
		expect(op).toHaveBeenCalledTimes(2);
	});
	it("does not retry non-transient (invalid) errors", async () => {
		const op = vi.fn().mockRejectedValue(new Error("400 bad request"));
		await expect(withRetries(op, { label: "t", timeoutMs: 100, retries: 3, sleep: noSleep })).rejects.toMatchObject({ kind: "invalid" });
		expect(op).toHaveBeenCalledTimes(1);
	});
	it("times out a hung attempt and retries it", async () => {
		const op = vi.fn().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue("ok");
		await expect(withRetries(op, { label: "t", timeoutMs: 10, retries: 1, sleep: noSleep })).resolves.toBe("ok");
	});
});

describe("backoffDelay", () => {
	it("grows exponentially with bounded jitter", () => {
		expect(backoffDelay(0, 500, 0)).toBe(500);
		expect(backoffDelay(1, 500, 0)).toBe(1000);
		expect(backoffDelay(2, 500, 0)).toBe(2000);
		expect(backoffDelay(1, 500, 1)).toBe(1250);
	});
});
