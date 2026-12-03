# Board → 3D model API (frontend guide)

How a website turns a KiCad board into a 3D model and shows it. There are three pieces:

1. **Export service.** `kicad-cli` in a container on Verda (`studio/server/`). It turns a `.kicad_pcb` into a GLB.
2. **Proxy route** on our own backend. It adds the API key. The browser can't call Verda directly (see "Why a proxy").
3. **Viewer.** Either the studio embedded in an iframe (`studio/`), or your own three.js scene.

```
browser ──POST board──▶ /api/pcb-glb (our backend, adds key) ──▶ Verda pcb-export ──▶ kicad-cli
browser ◀──── GLB ─────────────────────────────────────────────────────────────────────┘
   └─ postMessage(GLB) ─▶ <iframe src="studio/?embed">
```

## 1. Export service (server to server only)

| | |
|---|---|
| Base URL | `https://containers.datacrunch.io/pcb-export` (env `VERDA_PCB_EXPORT_URL`) |
| Auth | `Authorization: Bearer <key>`, env `VERDA_INFERENCE_KEY`. Without it the response is `404 page not found`. |
| Where the values are | `studio/server/.env` (gitignored). Ask Lorin, or create a new key in the Verda console under Inference API Keys. |
| Replicas | 1 always warm, scales to 2. KiCad 10.0.8 with the stock 3D models. |

### `GET /health`

`200 {"ok": true, "kicad": "10.0.8"}`

### `POST /export?copper=<level>`

**Request body:** the raw file bytes, not multipart. Send one of:

- **A `.kicad_pcb` file.** Parts using KiCad's stock 3D models get bodies. Parts whose models live in the project's `3D/` folder come out without one.
- **A `.zip` of the project folder.** This is recommended when the project has its own models. The server uses the `.kicad_pcb` with the shortest path in the zip, and `${KIPRJMOD}` points at that file's folder, so `${KIPRJMOD}/3D/foo.step` resolves.

The server tells the two formats apart by content (a zip starts with `PK`). Any `Content-Type` works; `application/octet-stream` is fine.

**Query `copper`:**

| value | includes | typical GLB size |
|---|---|---|
| `pads` (default) | pads only | ~14 MB |
| `tracks` | pads and tracks | ~41 MB |
| `full` | pads, tracks and zones | ~46 MB |
| `none` | no copper | ~4 MB |

Sizes are for the uDriver board.

**Query `slim=1`** (for web pages): only the board body and the parts, quantized and meshopt-compressed. `copper` is ignored. The body is the node named `Board`; each part is still a node named by its reference designator. The uDriver comes out at 0.9 MB instead of 14 MB, which also fits a Vercel function's 4.5 MB response limit. Load it with a meshopt-aware loader: drei's `useGLTF` decodes it by default, and with plain three.js you call `GLTFLoader.setMeshoptDecoder(MeshoptDecoder)` from `three/addons/libs/meshopt_decoder.module.js`.

**Limits:**
- Body up to 100 MB; a zip may unpack to at most 600 MB.
- An export must finish within 170 s. The uDriver takes about 8–11 s.

**Responses:**

| status | body |
|---|---|
| 200 | `Content-Type: model/gltf-binary`, the GLB. Header `X-Cache: hit\|miss`. |
| 400 | `{"error": "..."}`: not a board or zip, no `.kicad_pcb` in the zip, or a bad `copper` value |
| 413 | `{"error": "..."}`: body too large |
| 500 | `{"error": "kicad-cli failed", "detail": "<stderr tail>"}` |
| 504 | `{"error": "export took longer than 170s"}` |

Gerber files are not supported yet. KiCad can't import them from the command line, and they contain no parts.

```bash
source studio/server/.env
curl -X POST "$VERDA_PCB_EXPORT_URL/export?copper=pads" \
  -H "Authorization: Bearer $VERDA_INFERENCE_KEY" \
  --data-binary @test-subject/source/omodri_laas.kicad_pcb -o board.glb
```

## 2. Proxy route

### Why a proxy

- The key must not ship to the browser.
- Verda's gateway answers the CORS preflight (`OPTIONS`) with 404, so `fetch()` from a web page fails even with the key.

The proxy streams the upload through and streams the GLB back.

### Next.js (App Router), e.g. `web/app/api/pcb-glb/route.ts`

```ts
export const runtime = 'nodejs';
export const maxDuration = 180; // exports can take a while on big boards

const COPPER = new Set(['pads', 'tracks', 'full', 'none']);

export async function POST(req: Request) {
  const copper = new URL(req.url).searchParams.get('copper') ?? 'pads';
  if (!COPPER.has(copper)) return Response.json({ error: 'bad copper' }, { status: 400 });

  const upstream = await fetch(`${process.env.VERDA_PCB_EXPORT_URL}/export?copper=${copper}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.VERDA_INFERENCE_KEY}`,
      'Content-Type': 'application/octet-stream',
    },
    body: req.body,
    // @ts-expect-error Node fetch needs this to stream a request body
    duplex: 'half',
  });

  return new Response(upstream.body, {
    status: upstream.status,
    headers: { 'Content-Type': upstream.headers.get('Content-Type') ?? 'application/octet-stream' },
  });
}
```

Put `VERDA_PCB_EXPORT_URL` and `VERDA_INFERENCE_KEY` in the web app's server env, without a `NEXT_PUBLIC_` prefix.

**Hosting caveat:** Vercel functions cap request and response bodies at about 4.5 MB, and a GLB is 4–46 MB. On Vercel, use the Cloudflare Worker below instead, or run Next.js on a Node host.

### Cloudflare Worker (same contract, no body cap that matters here)

```js
export default {
  async fetch(req, env) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'POST') return new Response('POST only', { status: 405, headers: cors });
    const copper = new URL(req.url).searchParams.get('copper') ?? 'pads';
    const r = await fetch(`${env.VERDA_PCB_EXPORT_URL}/export?copper=${encodeURIComponent(copper)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.VERDA_INFERENCE_KEY}` },
      body: req.body,
    });
    return new Response(r.body, {
      status: r.status,
      headers: { ...cors, 'Content-Type': r.headers.get('Content-Type') ?? 'application/octet-stream' },
    });
  },
};
```

Set the key with `wrangler secret put VERDA_INFERENCE_KEY`.

## 3. Frontend: get the GLB

```ts
/** Upload a .kicad_pcb or project .zip, get the GLB back as an ArrayBuffer. */
export async function boardToGlb(file: File, copper: 'pads' | 'tracks' | 'full' | 'none' = 'pads'): Promise<ArrayBuffer> {
  const res = await fetch(`/api/pcb-glb?copper=${copper}`, { method: 'POST', body: file });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.detail ? `${err.error}: ${err.detail}` : err.error);
  }
  return res.arrayBuffer();
}
```

```html
<input type="file" accept=".kicad_pcb,.zip" onchange="upload(this.files[0])">
```

Show a spinner: the export takes about 10 s plus download time.

## 4. Frontend: show it

### Option A: embed the studio (all features, no code)

Host the `studio/` folder statically, for example at `/studio/`. It's plain HTML and JS, and three.js comes from jsDelivr. Then:

```html
<iframe id="pcb" src="/studio/?embed" style="width:100%;height:600px;border:0"></iframe>
```

```ts
const frame = document.getElementById('pcb') as HTMLIFrameElement;
const studioOrigin = new URL(frame.src, location.href).origin;
let ready = false;

window.addEventListener('message', (e) => {
  if (e.origin !== studioOrigin) return;
  if (e.data?.type === 'pcb-studio:ready') ready = true;
  if (e.data?.type === 'pcb-studio:loaded') console.log('parts:', e.data.parts);
  if (e.data?.type === 'pcb-studio:error') console.error(e.data.error);
});

async function show(file: File) {
  const glb = await boardToGlb(file);
  // Transfer the buffer instead of copying it. The iframe must have sent 'pcb-studio:ready' first.
  frame.contentWindow!.postMessage({ type: 'pcb-studio:load', glb }, studioOrigin, [glb]);
}
```

**Embed contract:**

| | |
|---|---|
| `?embed` | hides the side panels and help line, leaving only the 3D viewport. Without `?glb`, it waits for a message. |
| `?glb=<url>` | loads a GLB from a URL. It works with or without `?embed`, and the URL must allow CORS from the studio's origin. |
| → iframe | `{type: 'pcb-studio:load', glb: ArrayBuffer}` or `{type: 'pcb-studio:load', url: string}` |
| iframe → parent | `{type: 'pcb-studio:ready'}` on start, `{type: 'pcb-studio:loaded', parts: number}`, `{type: 'pcb-studio:error', error: string}` |

Loading a new board replaces the current one. Mouse and keys work as in the full studio: click selects, double-click focuses, `W`/`E`/`R` switch the gizmo, `H` hides, `I` isolates, `F` fits.

Without `?embed` you get the full studio with the parts list and inspector. The same messages work there too.

### Option B: your own three.js scene

```ts
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const gltf = await new GLTFLoader().parseAsync(glb, '');
scene.add(gltf.scene);
```

Things to know about KiCad's GLB (the studio handles all of these, see `studio/studio.js` `setupModel`):

- **Parts:** each footprint is a top-level node named by its reference designator (`R12`, `U3`, …).
- **Board layers:** body, copper, mask and silkscreen are unnamed nodes, `=>[0:1:1:N]`, which three.js turns into `=>0111…`. Tell them apart by material colour.
- **Colour:** KiCad writes sRGB colours into the linear slot. Call `material.color.convertSRGBToLinear()` on the layer materials, or the board looks washed out.
- **Performance:** the layer nodes hold thousands of primitives. Merge them per material (`BufferGeometryUtils.mergeGeometries`), or the frame rate drops.
- **Units:** metres. A board is about 0.1 m across, so set the camera near plane around `0.002`.
