/** Abuse limits for the public endpoints: per-IP rate limiting (Cloudflare Rate Limiting binding) and a message size cap. */

export const MAX_MESSAGE_BYTES = 8 * 1024;
export const RATE_LIMIT_WINDOW_SECONDS = 60;

const encoder = new TextEncoder();
export const byteLength = (s: string): number => encoder.encode(s).length;

export const SIZE_ERROR = `Message too large. Messages are limited to ${MAX_MESSAGE_BYTES / 1024} KB; trim the paste to the relevant lines (the error and a few lines around it) and send again.`;
export const RATE_ERROR = `Rate limit exceeded: too many requests from your IP address. Wait about ${RATE_LIMIT_WINDOW_SECONDS} seconds and try again.`;

/**
 * The caller's IP as set by Cloudflare's edge. Absent for internal calls (service bindings,
 * Workflows) and local dev; those are not rate limited per IP.
 */
export function clientIp(request: Request): string | undefined {
	return request.headers.get("cf-connecting-ip") ?? undefined;
}

/**
 * True when the request is allowed. The Rate Limiting binding is approximate and per-location, and it fails
 * open: a missing binding or an error from it never blocks a legitimate engineer.
 */
export async function allow(limiter: RateLimit | undefined, key: string | undefined): Promise<boolean> {
	if (!limiter || !key) return true;
	try {
		const { success } = await limiter.limit({ key });
		return success;
	} catch (e) {
		console.error("rate limiter error (failing open)", e);
		return true;
	}
}

/** HTTP 429 with a clear JSON message and Retry-After. */
export function tooManyRequests(message = RATE_ERROR): Response {
	return Response.json(
		{ error: "rate_limited", message, retryAfterSeconds: RATE_LIMIT_WINDOW_SECONDS },
		{ status: 429, headers: { "Retry-After": String(RATE_LIMIT_WINDOW_SECONDS) } },
	);
}
