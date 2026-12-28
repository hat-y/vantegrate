import type { NextConfig } from "next";
import { CHAT_API_PATHS } from "./src/core/security/chatWeb";
import { securityHeaders } from "./src/core/security/headers";

const nextConfig: NextConfig = {
  // output: 'standalone' ships a minimal .next/standalone tree the
  // Dockerfile expects; run with `node server.js`.
  output: "standalone",
  headers: async () => securityHeaders(process.env.NODE_ENV === "production"),
  // In production Caddy sends the public chat API straight to the API, so this is for `next dev`
  // only (a plain rewrite would change the Host, which names the company).
  rewrites: async () =>
    process.env.NODE_ENV === "development"
      ? CHAT_API_PATHS.map((source) => ({ source, destination: source.replace("/api/chat/", "/chat-web/dev-api/") }))
      : [],
  experimental: {
    // Upgrades come from Dependabot and the advisory check, not from text Next writes in AGENTS.md.
    agentUpgrade: false,
    // The middleware (proxy) buffers request bodies up to 10 MB by default. Arconte uploads
    // several invoices in one multipart request (API limit: 8 files x 4 MB), so allow the
    // BFF's own cap (33 MB) through; the BFF and the API keep enforcing their limits.
    proxyClientMaxBodySize: "34mb",
  },
  // cacheComponents: enables PPR + `use cache` + Activity-based navigation.
  // Disabled: requires removing legacy `dynamic`/`runtime` segment configs
  // from api routes whose changes we don't own yet. Re-enable in a
  // dedicated change that touches those api routes at the same time.
  // cacheComponents: true,
};

export default nextConfig;
