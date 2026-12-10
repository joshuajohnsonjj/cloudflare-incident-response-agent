import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: "./wrangler.jsonc" },
		}),
	],
	// The test pool loads the Worker entry, which imports src/agent.ts and its standard
	// `@callable()` decorator. The test transformer can't emit standard decorators, so it
	// uses the legacy form here. This only affects tests; wrangler's bundler is unchanged.
	oxc: { decorator: { legacy: true } },
});
