// Health endpoint used by the Docker HEALTHCHECK and the deploy
// script's smoke test. Returns 200 with a JSON body.

export function GET() {
  return new Response(
    JSON.stringify({ status: "ok", at: new Date().toISOString() }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}
