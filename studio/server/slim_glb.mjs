// Keeps the board body and the parts of a KiCad GLB, drops the copper, mask and silkscreen
// layers (the 3D view draws those from the Gerber artwork instead), then compresses it.
// Usage: node slim_glb.mjs <in.glb> <out.glb>   (packages installed in the image, see Dockerfile)
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, join, meshopt, prune, quantize, weld } from "@gltf-transform/functions";
import { MeshoptEncoder } from "meshoptimizer";

const [input, output] = process.argv.slice(2);
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.encoder": MeshoptEncoder });
const doc = await io.read(input);

const LAYERS = new Set(["_export_pad", "_export_silkscreen", "_export_soldermask"]);
for (const node of doc.getRoot().listNodes()) {
  const mesh = node.getMesh();
  if (mesh && LAYERS.has(mesh.getName())) node.dispose();
}
for (const node of doc.getRoot().listNodes()) {
  if (node.getMesh()?.getName() === "_export_PCB") node.setName("Board");
}
await doc.transform(prune(), dedup(), weld(), join({ keepNamed: true }), quantize(), meshopt({ encoder: MeshoptEncoder, level: "high" }));
await io.write(output, doc);
