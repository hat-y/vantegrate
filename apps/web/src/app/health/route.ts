// Health endpoint used by the deploy smoke (not by Docker HEALTHCHECK,
// which hits /api/health inside the container — that one works because
// it's loopback).
//
// /health (not /api/health) because Caddy's @api matcher would otherwise
// strip_prefix /api and route this to the back, which would not actually
// exercise the front.

export function GET() {
  return new Response(
    JSON.stringify({ status: "ok", at: new Date().toISOString() }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}
