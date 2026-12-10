export const dynamic = "force-dynamic";

const headers = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "cache-control": "no-store",
};

export function OPTIONS() {
  return new Response(null, { status: 204, headers });
}

export function POST() {
  return new Response(null, { status: 204, headers });
}
