/**
 * Bearer-token auth for /admin/* routes.
 *
 * The token is the `ADMIN_TOKEN` secret (`wrangler secret put ADMIN_TOKEN` in production,
 * `.dev.vars` locally). If it is not configured, admin routes are disabled (fail closed)
 * rather than left open.
 */

const enc = new TextEncoder();

/** Constant-time string compare. Hashing first makes both inputs the same length. */
async function safeEqual(a: string, b: string): Promise<boolean> {
	const [ha, hb] = await Promise.all([
		crypto.subtle.digest("SHA-256", enc.encode(a)),
		crypto.subtle.digest("SHA-256", enc.encode(b)),
	]);
	return crypto.subtle.timingSafeEqual(ha, hb);
}

export function isAdminPath(pathname: string): boolean {
	return pathname === "/admin" || pathname.startsWith("/admin/");
}

/** Returns an error Response if the request may not use admin routes, or undefined if it may. */
export async function requireAdmin(request: Request, env: { ADMIN_TOKEN?: string }): Promise<Response | undefined> {
	const expected = env.ADMIN_TOKEN;
	if (!expected) {
		return Response.json({ error: "admin routes are disabled: ADMIN_TOKEN is not configured" }, { status: 503 });
	}
	const header = request.headers.get("Authorization") ?? "";
	const match = header.match(/^Bearer\s+(.+)$/i);
	if (!match || !(await safeEqual(match[1].trim(), expected))) {
		return Response.json(
			{ error: "unauthorized" },
			{ status: 401, headers: { "WWW-Authenticate": 'Bearer realm="admin"' } },
		);
	}
	return undefined;
}
