import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
import { publicErrorMessage, withRetries, withTimeout } from "./ai";
import { CLASSIFY_MODEL } from "./classify";

export interface ChatTurn {
	role: "system" | "user" | "assistant";
	content: string;
}

/**
 * Stream a Llama 3.3 reply as an AI SDK UI message stream.
 *
 * We call Workers AI directly instead of going through workers-ai-provider's streamText:
 * Llama 3.3's SSE chunks carry the same text in both `response` and `choices[0].delta.content`,
 * and the provider (4.0.1) emits a text-delta for each, so every token was doubled.
 * Reading exactly one field per chunk avoids that.
 */
/** A reply that only carries an error message (shown to the engineer as an error, not as chat text). */
export function errorReply(message: string): Response {
	return createUIMessageStreamResponse({
		stream: createUIMessageStream({ execute: ({ writer }) => void writer.write({ type: "error", errorText: message }) }),
	});
}

export const STREAM_FIRST_TOKEN_TIMEOUT_MS = 30_000;
export const STREAM_IDLE_TIMEOUT_MS = 20_000;
export const INTERRUPTED_NOTE = "\n\n_(Response interrupted. Please resend your message to try again.)_";

interface StreamOpts {
	firstTokenTimeoutMs?: number;
	idleTimeoutMs?: number;
	retries?: number;
	sleep?: (ms: number) => Promise<void>;
}

/** Incremental SSE reader: feed text, get the deltas completed so far. */
function makeSseParser() {
	let buf = "";
	return {
		push(chunk: string): string[] {
			buf += chunk;
			const out: string[] = [];
			let nl: number;
			while ((nl = buf.indexOf("\n")) !== -1) {
				const delta = parseSseLine(buf.slice(0, nl).trim());
				buf = buf.slice(nl + 1);
				if (delta) out.push(delta);
			}
			return out;
		},
		flush(): string[] {
			const tail = parseSseLine(buf.trim());
			buf = "";
			return tail ? [tail] : [];
		},
	};
}

export function streamLlamaReply(ai: Ai, messages: ChatTurn[], opts: StreamOpts = {}): Response {
	const firstTokenTimeoutMs = opts.firstTokenTimeoutMs ?? STREAM_FIRST_TOKEN_TIMEOUT_MS;
	const idleTimeoutMs = opts.idleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS;

	const stream = createUIMessageStream({
		// Never leak raw errors to the client; show a safe message instead.
		onError: (e) => {
			console.error("chat stream error", e);
			return publicErrorMessage(e);
		},
		execute: async ({ writer }) => {
			// Opening the stream and getting the first token is retried: nothing has been shown to the user yet.
			const opened = await withRetries(
				async () => {
					const sse = (await ai.run(CLASSIFY_MODEL, { messages, stream: true, max_tokens: 600 })) as ReadableStream<Uint8Array>;
					const reader = sse.pipeThrough(new TextDecoderStream()).getReader();
					const parser = makeSseParser();
					try {
						for (;;) {
							const { value, done } = await reader.read();
							if (done) return { reader, parser, first: parser.flush(), done: true };
							const first = parser.push(value);
							if (first.length) return { reader, parser, first, done: false };
						}
					} catch (e) {
						reader.cancel().catch(() => {});
						throw e;
					}
				},
				{ label: "chat", timeoutMs: firstTokenTimeoutMs, retries: opts.retries ?? 1, sleep: opts.sleep },
			);

			const id = crypto.randomUUID();
			writer.write({ type: "text-start", id });
			for (const delta of opened.first) writer.write({ type: "text-delta", id, delta });

			try {
				while (!opened.done) {
					const { value, done } = await withTimeout(opened.reader.read(), idleTimeoutMs, "chat-stream");
					if (done) break;
					for (const delta of opened.parser.push(value)) writer.write({ type: "text-delta", id, delta });
				}
				for (const delta of opened.parser.flush()) writer.write({ type: "text-delta", id, delta });
			} catch (e) {
				// Mid-stream failure: keep what the user already saw and mark it as interrupted.
				console.error("chat stream interrupted", e);
				opened.reader.cancel().catch(() => {});
				writer.write({ type: "text-delta", id, delta: INTERRUPTED_NOTE });
			}
			writer.write({ type: "text-end", id });
		},
	});
	return createUIMessageStreamResponse({ stream });
}

/** Extract the text token from one SSE line, or "" for [DONE]/usage/blank lines. */
export function parseSseLine(line: string): string {
	if (!line.startsWith("data:")) return "";
	const payload = line.slice(5).trim();
	if (!payload || payload === "[DONE]") return "";
	try {
		const chunk = JSON.parse(payload) as { response?: unknown; choices?: { delta?: { content?: unknown } }[] };
		const text = chunk.response ?? chunk.choices?.[0]?.delta?.content;
		return typeof text === "string" ? text : "";
	} catch {
		return "";
	}
}
