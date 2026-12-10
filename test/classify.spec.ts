import { describe, expect, it } from "vitest";
import { FALLBACK, extractJson, parseClassification } from "../src/classify";

const good = {
	isIncident: true,
	category: "database",
	severity: "SEV2",
	services: ["orders-db", "made-up-svc"],
	summary: "Connection pool exhausted",
};

describe("parseClassification", () => {
	it("accepts an object and drops unknown services", () => {
		expect(parseClassification(good)?.services).toEqual(["orders-db"]);
	});
	it("accepts JSON wrapped in fences/prose", () => {
		const raw = "Here you go:\n```json\n" + JSON.stringify(good) + "\n```";
		expect(parseClassification(raw)?.category).toBe("database");
	});
	it("rejects invalid enum values", () => {
		expect(parseClassification({ ...good, severity: "SEV9" })).toBeUndefined();
	});
	it("rejects garbage", () => {
		expect(parseClassification("not json")).toBeUndefined();
		expect(parseClassification(undefined)).toBeUndefined();
	});
});

describe("helpers", () => {
	it("extractJson returns undefined for malformed JSON", () => {
		expect(extractJson("{oops")).toBeUndefined();
	});
	it("FALLBACK is unknown/SEV3 and truncates", () => {
		const f = FALLBACK("x".repeat(500));
		expect(f.category).toBe("unknown");
		expect(f.summary).toHaveLength(200);
	});
});

import { parseSseLine } from "../src/chat-stream";

describe("parseSseLine", () => {
	it("reads one field only, so doubled-field chunks are not doubled", () => {
		const both = JSON.stringify({ response: "Hi", choices: [{ delta: { content: "Hi" } }] });
		expect(parseSseLine("data: " + both)).toBe("Hi");
	});
	it("handles OpenAI-style and ignores [DONE]/blank", () => {
		expect(parseSseLine('data: {"choices":[{"delta":{"content":"yo"}}]}')).toBe("yo");
		expect(parseSseLine("data: [DONE]")).toBe("");
		expect(parseSseLine("")).toBe("");
	});
});
