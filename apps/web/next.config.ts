import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // output: 'standalone' ships a minimal .next/standalone tree the
  // Dockerfile expects; run with `node server.js`.
  output: "standalone",
  // cacheComponents: enables PPR + `use cache` + Activity-based navigation.
  // Disabled: requires removing legacy `dynamic`/`runtime` segment configs
  // from api routes whose changes we don't own yet. Re-enable in a
  // dedicated change that touches those api routes at the same time.
  // cacheComponents: true,
};

export default nextConfig;
