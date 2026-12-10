import { describe, expect, it, vi } from "vitest";
import { INTERRUPTED_NOTE, errorReply, streamLlamaReply } from "../src/chat-stream";

const enc = new TextEncoder();
const sse = (t: string) => enc.encode(`data: ${JSON.stringify({ response: t })}\n\n`);
// Pull-based so each chunk is delivered before the stream errors/stalls (controller.error() would discard queued chunks).
const stream = (chunks: Uint8Array[], then?: "error" | "hang") => {
	let i = 0;
	return new ReadableStream<Uint8Array>({
		pull(c) {
			if (i < chunks.length) return void c.enqueue(chunks[i++]);
			if (then === "error") return void c.error(new Error("connection reset"));
			if (then === "hang") return new Promise<void>(() => {});
			c.close();
		},
	});
};
const fakeAi = (...runs: (() => unknown)[]) => {
	const run = vi.fn();
	runs.forEach((r) => run.mockImplementationOnce(async () => r()));
	return { run } as unknown as Ai & { run: ReturnType<typeof vi.fn> };
};
const body = (res: Response) => res.text();
const noSleep = async () => {};

describe("streamLlamaReply resilience", () => {
	it("streams a normal reply", async () => {
		const text = await body(streamLlamaReply(fakeAi(() => stream([sse("Hello"), sse(" world")])), [], { sleep: noSleep }));
		expect(text).toContain("Hello");
		expect(text).toContain(" world");
		expect(text).not.toContain("interrupted");
	});

	it("keeps partial text and marks the reply interrupted when the stream breaks mid-way", async () => {
		const text = await body(streamLlamaReply(fakeAi(() => stream([sse("Partial answer")], "error")), [], { sleep: noSleep }));
		expect(text).toContain("Partial answer");
		expect(text).toContain(JSON.stringify(INTERRUPTED_NOTE).slice(1, -1));
	});

	it("marks the reply interrupted when the stream stalls past the idle timeout", async () => {
		const text = await body(streamLlamaReply(fakeAi(() => stream([sse("Start")], "hang")), [], { idleTimeoutMs: 20, sleep: noSleep }));
		expect(text).toContain("Start");
		expect(text).toContain("interrupted");
	});

	it("retries when the model call fails before any token, then succeeds", async () => {
		const ai = fakeAi(() => { throw new Error("503 unavailable"); }, () => stream([sse("Recovered")]));
		const text = await body(streamLlamaReply(ai, [], { sleep: noSleep }));
		expect(text).toContain("Recovered");
		expect(ai.run).toHaveBeenCalledTimes(2);
	});

	it("times out waiting for the first token and then reports a safe error (no raw error text)", async () => {
		const ai = fakeAi(() => stream([], "hang"), () => stream([], "hang"));
		const text = await body(streamLlamaReply(ai, [], { firstTokenTimeoutMs: 20, sleep: noSleep }));
		expect(text).toContain('"type":"error"');
		expect(text).toMatch(/too long to respond/i);
	});

	it("never leaks raw upstream error details", async () => {
		const ai = fakeAi(() => { throw new Error("400 invalid secret-token-abc at /srv/x.js"); });
		const text = await body(streamLlamaReply(ai, [], { sleep: noSleep }));
		expect(text).not.toContain("secret-token-abc");
		expect(text).toContain('"type":"error"');
	});
});

describe("errorReply", () => {
	it("emits an error chunk with the message", async () => {
		const text = await body(errorReply("Rate limit exceeded"));
		expect(text).toContain('"type":"error"');
		expect(text).toContain("Rate limit exceeded");
	});
});
