/**
 * Resilient Workers AI calls: per-attempt timeout, bounded retries with exponential backoff + jitter,
 * and errors mapped to messages that are safe to show to the engineer (raw errors stay in logs).
 */

export type AiErrorKind = "timeout" | "rate_limited" | "unavailable" | "invalid" | "unknown";

const USER_MESSAGES: Record<AiErrorKind, string> = {
	timeout: "The AI model took too long to respond. Please try again.",
	rate_limited: "The AI model is busy right now. Please try again in a moment.",
	unavailable: "The AI model is temporarily unavailable. Please try again shortly.",
	invalid: "The AI model returned an unusable response. Please try again.",
	unknown: "Something went wrong while contacting the AI model. Please try again.",
};

export class AiError extends Error {
	constructor(
		readonly kind: AiErrorKind,
		readonly label: string,
		options?: { cause?: unknown },
	) {
		super(`${label}: ${kind}`, options);
		this.name = "AiError";
	}
	get retryable(): boolean {
		return this.kind === "timeout" || this.kind === "rate_limited" || this.kind === "unavailable" || this.kind === "unknown";
	}
	/** Safe to show to the end user. */
	get userMessage(): string {
		return USER_MESSAGES[this.kind];
	}
}

/** Map any thrown value to an AiError. */
export function toAiError(e: unknown, label: string): AiError {
	if (e instanceof AiError) return e;
	const msg = e instanceof Error ? `${e.name} ${e.message}` : String(e);
	let kind: AiErrorKind = "unknown";
	if (/timeout|timed out|abort/i.test(msg)) kind = "timeout";
	else if (/\b429\b|rate.?limit|too many requests|capacity|overloaded|3040/i.test(msg)) kind = "rate_limited";
	else if (/\b5\d\d\b|unavailable|internal error|network|connection|fetch failed/i.test(msg)) kind = "unavailable";
	else if (/\b400\b|\b422\b|invalid|bad request|validation/i.test(msg)) kind = "invalid";
	return new AiError(kind, label, { cause: e });
}

/** Message safe to show a user for any error. */
export function publicErrorMessage(e: unknown): string {
	return e instanceof AiError ? e.userMessage : USER_MESSAGES.unknown;
}

export interface RunOptions {
	label: string;
	/** Per-attempt timeout. */
	timeoutMs: number;
	/** Retries after the first attempt. Default 2. */
	retries?: number;
	/** Base backoff; attempt n waits base * 2^n plus up to 25% jitter. Default 500ms. */
	baseDelayMs?: number;
	/** Injected for tests. */
	sleep?: (ms: number) => Promise<void>;
}

/** Race a promise against a timeout. The underlying call cannot be cancelled, but its result is ignored. */
export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout>;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new AiError("timeout", label)), ms);
	});
	p.catch(() => {}); // avoid an unhandled rejection if the timeout wins
	return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export function backoffDelay(attempt: number, baseMs: number, rand = Math.random()): number {
	const exp = baseMs * 2 ** attempt;
	return Math.round(exp + exp * 0.25 * rand);
}

/** Run an async operation with a timeout per attempt and retries on transient failures. */
export async function withRetries<T>(op: () => Promise<T>, o: RunOptions): Promise<T> {
	const retries = o.retries ?? 2;
	const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	let last: AiError | undefined;
	for (let attempt = 0; attempt <= retries; attempt++) {
		try {
			return await withTimeout(op(), o.timeoutMs, o.label);
		} catch (e) {
			last = toAiError(e, o.label);
			console.warn(`${o.label} attempt ${attempt + 1}/${retries + 1} failed (${last.kind})`, e);
			if (!last.retryable || attempt === retries) break;
			await sleep(backoffDelay(attempt, o.baseDelayMs ?? 500));
		}
	}
	throw last!;
}

/** `ai.run` with timeout and retries. */
export function runAi<T = unknown>(ai: Ai, model: string, inputs: Record<string, unknown>, o: RunOptions): Promise<T> {
	const run = (ai as unknown as { run: (m: string, i: unknown) => Promise<T> }).run.bind(ai);
	return withRetries(() => run(model, inputs), o);
}
