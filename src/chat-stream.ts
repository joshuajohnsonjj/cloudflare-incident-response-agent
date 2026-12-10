import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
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
export function streamLlamaReply(ai: Ai, messages: ChatTurn[]): Response {
	const stream = createUIMessageStream({
		execute: async ({ writer }) => {
			const sse = (await ai.run(CLASSIFY_MODEL, { messages, stream: true, max_tokens: 600 })) as ReadableStream<Uint8Array>;
			const id = crypto.randomUUID();
			writer.write({ type: "text-start", id });

			const reader = sse.pipeThrough(new TextDecoderStream()).getReader();
			let buf = "";
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				buf += value;
				let nl: number;
				while ((nl = buf.indexOf("\n")) !== -1) {
					const line = buf.slice(0, nl).trim();
					buf = buf.slice(nl + 1);
					const delta = parseSseLine(line);
					if (delta) writer.write({ type: "text-delta", id, delta });
				}
			}
			const tail = parseSseLine(buf.trim());
			if (tail) writer.write({ type: "text-delta", id, delta: tail });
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
