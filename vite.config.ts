import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The UI lives in ui/ and builds into public/, which the Worker serves as static assets.
// In dev, run `wrangler dev` (port 8787) and `npm run dev:ui`; Vite proxies the agent WebSocket.
export default defineConfig({
	root: "ui",
	plugins: [react()],
	// The agents + AI SDK client dominates the main chunk; react-markdown is split out and lazy-loaded.
	build: { outDir: "../public", emptyOutDir: true, chunkSizeWarningLimit: 650 },
	server: {
		port: 5173,
		proxy: {
			"/agents": { target: "http://localhost:8787", ws: true },
			"/mock": "http://localhost:8787",
		},
	},
});
