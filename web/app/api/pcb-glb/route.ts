// Proxy to the KiCad export service on Verda (studio/server, contract in the docstring of
// export_server.py). The browser cannot call it directly: the key must stay server-side
// and Verda's gateway answers the CORS preflight with 404.
//
// Body: a .kicad_pcb, or a zip of the project (the board plus its 3D/ folder).
// Returns the board's GLB with slim=1: board body and parts, meshopt-compressed.
//
// Signed-in customers only, at most EXPORTS_PER_HOUR exports each: every export runs on a paid GPU host.
//
// Env: VERDA_PCB_EXPORT_URL, VERDA_INFERENCE_KEY. Without them the route answers 503.

import { getCustomer, unauthorized } from "@/lib/account";
import { withinLimit } from "@/lib/db";

export const maxDuration = 180;
const EXPORTS_PER_HOUR = 12;

// Vercel functions take at most 4.5 MB per request body; the client zips the board first.
const MAX_BYTES = 4_400_000;

export async function POST(request: Request) {
  const customer = await getCustomer();
  if (!customer) return unauthorized();
  const declared = Number(request.headers.get("content-length"));
  if (declared > MAX_BYTES) return Response.json({ error: "Send a board of up to 4.4 MB." }, { status: 413 });
  const base = process.env.VERDA_PCB_EXPORT_URL;
  const key = process.env.VERDA_INFERENCE_KEY;
  if (!base || !key) {
    return Response.json({ error: "The 3D export service is not configured." }, { status: 503 });
  }

  const body = await request.arrayBuffer();
  if (body.byteLength === 0 || body.byteLength > MAX_BYTES) {
    return Response.json({ error: "Send a board of up to 4.4 MB." }, { status: 413 });
  }
  if (!(await withinLimit(customer.id, "pcb-glb", EXPORTS_PER_HOUR, 3_600_000))) {
    return Response.json({ error: `At most ${EXPORTS_PER_HOUR} 3D exports per hour. Try again later.` }, { status: 429 });
  }

  const upstream = await fetch(`${base.replace(/\/$/, "")}/export?slim=1`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/octet-stream" },
    body,
  }).catch(() => null);
  if (!upstream) {
    return Response.json({ error: "The 3D export service is unreachable." }, { status: 502 });
  }
  if (!upstream.ok) {
    const detail = await upstream.json().catch(() => ({ error: upstream.statusText }));
    return Response.json(detail, { status: upstream.status });
  }
  return new Response(upstream.body, {
    headers: {
      "Content-Type": "model/gltf-binary",
      "Cache-Control": "no-store",
    },
  });
}
