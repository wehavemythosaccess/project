// Builds the sandbox image the fit check starts from (POST /api/fit-check): Ubuntu with KiCad 9
// and pdftotext, saved on Boat as a snapshot. Run it once, and again to move to a newer KiCad:
//
//   BOAT_API_KEY=boat_... node web/scripts/boat-image.mjs [snapshot-name]
//
// It starts a sandbox, installs the packages (about 5 minutes), saves the snapshot under the name
// (default "sourcery-kicad", the route's default for BOAT_SNAPSHOT) and deletes the sandbox.

const BASE = (process.env.BOAT_API_BASE || "https://boat.dev/api/v1").replace(/\/$/, "");
const KEY = process.env.BOAT_API_KEY;
const NAME = process.argv[2] || "sourcery-kicad";
if (!KEY) {
  console.error("Set BOAT_API_KEY.");
  process.exit(1);
}

async function call(method, path, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.ok === false) throw new Error(`${method} ${path}: ${res.status} ${data?.code ?? ""} ${data?.message ?? ""}`);
  return data;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sh(id, command, timeoutSeconds = 600) {
  console.log(`$ ${command}`);
  const r = await call("POST", `/sandboxes/${id}/commands`, { command, user: "root", timeoutSeconds });
  if (r.stdout?.trim()) console.log(r.stdout.trim().split("\n").slice(-6).join("\n"));
  if (r.exitCode !== 0) throw new Error(`exit ${r.exitCode}${r.timedOut ? " (timed out)" : ""}: ${(r.stderr ?? "").slice(-800)}`);
}

const { sandbox } = await call("POST", "/sandboxes", { ttlSeconds: 3600, name: "fit-check-image" });
const id = sandbox.id;
console.log(`sandbox ${id}`);
try {
  for (;;) {
    const state = (await call("GET", `/sandboxes/${id}`)).sandbox.state;
    if (["ready", "idle", "running"].includes(state)) break;
    if (["error", "cancelled", "archived"].includes(state)) throw new Error(`sandbox is ${state}`);
    await sleep(1500);
  }
  const apt = "DEBIAN_FRONTEND=noninteractive apt-get -y -q";
  await sh(id, `${apt} update && ${apt} install software-properties-common`);
  await sh(id, `add-apt-repository -y ppa:kicad/kicad-9.0-releases && ${apt} update`);
  // Without the recommended packages: no symbol, footprint or 3D libraries, which the check does not read.
  await sh(id, `${apt} install --no-install-recommends kicad poppler-utils unzip`);
  await sh(id, `kicad-cli version && python3 -c "import pcbnew; print('pcbnew', pcbnew.Version())" && pdftotext -v 2>&1 | head -1`, 120);

  await call("POST", "/saved-snapshots", { sandboxId: id, name: NAME });
  for (;;) {
    await sleep(5000);
    const { snapshot } = await call("GET", `/saved-snapshots/${NAME}`);
    console.log(`snapshot ${NAME}: ${snapshot.status}`);
    if (snapshot.status === "ready") break;
    if (snapshot.status === "failed") throw new Error(`snapshot failed: ${snapshot.error}`);
  }
  console.log(`Done. Sandboxes can now start from "${NAME}".`);
} finally {
  await call("DELETE", `/sandboxes/${id}`, undefined, { "X-Ascii-Confirm-Delete": id }).catch((e) => console.error(String(e)));
}
