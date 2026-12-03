// PCB Studio: view and manipulate the parts of a KiCad GLB export.
// KiCad's GLB puts every footprint's 3D model in a node named by its reference
// designator (C41, U5, ...). Board body, copper, mask and silk are unnamed
// nodes ("=>[0:1:1:N]") directly under the root; we tell them apart by colour.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutlinePass } from 'three/addons/postprocessing/OutlinePass.js';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const $ = (id) => document.getElementById(id);
const viewport = $('viewport');
const status = $('status');

// ---------- renderer, scene, camera ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
viewport.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0e1113);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
const sun = new THREE.DirectionalLight(0xffffff, 1.2);
sun.position.set(1, 2, 1.5);
scene.add(sun, new THREE.HemisphereLight(0xffffff, 0x223344, 0.4));

// KiCad exports in metres: the board is ~0.1 units wide.
const camera = new THREE.PerspectiveCamera(40, 1, 0.002, 5);
camera.position.set(0.3, 0.3, 0.3);

const orbit = new OrbitControls(camera, renderer.domElement);
orbit.enableDamping = true;
orbit.screenSpacePanning = true;
orbit.minDistance = 0.006;
orbit.maxDistance = 1.5;

const gizmo = new TransformControls(camera, renderer.domElement);
gizmo.setSize(0.8);
scene.add(gizmo.getHelper());
let gizmoDragged = false;
gizmo.addEventListener('dragging-changed', (e) => {
  orbit.enabled = !e.value;
  if (e.value) gizmoDragged = true;
});

const grid = new THREE.GridHelper(0.4, 40, 0x3a4248, 0x252b30);
grid.visible = false;
scene.add(grid);

// ---------- post-processing ----------
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const outline = new OutlinePass(new THREE.Vector2(1, 1), scene, camera);
outline.visibleEdgeColor.set(0xe0a63a);
outline.hiddenEdgeColor.set(0x6b4f1c);
outline.edgeStrength = 5;
outline.edgeThickness = 1;
composer.addPass(outline);
const bokeh = new BokehPass(scene, camera, { focus: 0.2, aperture: 0.3, maxblur: 0.01 });
bokeh.enabled = false;
composer.addPass(bokeh);
composer.addPass(new OutputPass());

new ResizeObserver(() => {
  const { clientWidth: w, clientHeight: h } = viewport;
  if (!w || !h) return;
  renderer.setSize(w, h);
  composer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}).observe(viewport);

// ---------- model state ----------
const LAYER_COLORS = [ // KiCad 10 defaults as written to the GLB
  ['body', [0.42, 0.45, 0.29, 1]],
  ['copper', [0.7, 0.61, 0.0, 1]],
  ['copper', [0.5, 0.5, 0.5, 1]],
  ['silk', [1, 1, 1, 0.9]],
  ['mask', [0.08, 0.2, 0.14, 0.83]],
];
const LAYER_ORDER = ['body', 'copper', 'mask', 'silk'];

let model = null;           // root Object3D of the loaded GLB
const parts = new Map();    // name -> part state
const groups = new Map();   // prefix -> [part]
const layers = new Map();   // kind -> [Object3D]
let selected = null;
const view = { dim: true, dimLevel: 0.15, dof: false, aperture: 6 };

function classifyLayer(obj) {
  let mat = null;
  obj.traverse((o) => { if (!mat && o.isMesh) mat = o.material; });
  if (!mat) return 'other';
  const c = [mat.color.r, mat.color.g, mat.color.b, mat.opacity];
  let best = 'other', bestD = Infinity;
  for (const [kind, ref] of LAYER_COLORS) {
    const d = ref.reduce((s, v, i) => s + (v - c[i]) ** 2, 0);
    if (d < bestD) { bestD = d; best = kind; }
  }
  return best;
}

// Layer nodes hold thousands of primitives (one per pad/silk shape). Merge them
// per material so the board costs a handful of draw calls instead of ~15k.
function mergeLayer(node) {
  node.updateWorldMatrix(true, true);
  const inv = node.matrixWorld.clone().invert();
  const buckets = new Map();
  node.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    if (!g.attributes.normal) g.computeVertexNormals();
    const key = o.material.uuid;
    if (!buckets.has(key)) buckets.set(key, { mat: o.material, geos: [] });
    buckets.get(key).geos.push(g);
  });
  const merged = [];
  for (const { mat, geos } of buckets.values()) {
    const g = mergeGeometries(geos, false);
    if (!g) return; // leave it unmerged if anything is odd
    merged.push(new THREE.Mesh(g, mat));
  }
  for (const c of [...node.children]) node.remove(c);
  if (node.isMesh) { // single-primitive node: swap geometry in place
    node.geometry = merged[0].geometry;
  } else {
    node.add(...merged);
  }
}

function setupModel(root) {
  if (model) {
    scene.remove(model);
    parts.clear(); groups.clear(); layers.clear();
    select(null);
  }
  model = root;
  scene.add(model);

  // KiCad's root is a single unnamed node holding parts and layers.
  let holder = model;
  while (holder.children.length === 1 && !holder.children[0].isMesh) holder = holder.children[0];

  for (const node of holder.children) {
    if (node.name.startsWith('=>') || node.name === '') {
      mergeLayer(node);
      const kind = classifyLayer(node);
      node.userData.layer = kind;
      // KiCad writes its sRGB layer colours into glTF's linear colour slot,
      // which washes the board out. Convert them back.
      node.traverse((o) => { if (o.isMesh && !o.material.userData.fixed) { o.material.color.convertSRGBToLinear(); o.material.userData.fixed = true; } });
      if (!layers.has(kind)) layers.set(kind, []);
      layers.get(kind).push(node);
      continue;
    }
    const meshes = [];
    node.traverse((o) => {
      if (!o.isMesh) return;
      o.material = o.material.clone(); // materials are shared between parts
      o.userData.base = { color: o.material.color.clone(), opacity: o.material.opacity, transparent: o.material.transparent };
      meshes.push(o);
    });
    const prefix = (node.name.match(/^[A-Za-z_]+/) || ['?'])[0].toUpperCase();
    const part = {
      name: node.name, obj: node, meshes, prefix,
      visible: true, color: null, opacity: 1,
      home: { p: node.position.clone(), q: node.quaternion.clone(), s: node.scale.clone() },
    };
    node.userData.part = part;
    parts.set(part.name, part);
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix).push(part);
  }
  const natural = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
  for (const list of groups.values()) list.sort(natural);

  buildTree();
  buildLayerToggles();
  fitTo(model, false);
  $('count').textContent = `${parts.size} parts`;
  status.hidden = true;
  notifyParent({ type: 'pcb-studio:loaded', parts: parts.size });
}

// ---------- appearance ----------
function applyAppearance(part) {
  part.obj.visible = part.visible;
  const dimmed = view.dim && selected && selected !== part;
  for (const m of part.meshes) {
    const b = m.userData.base, mat = m.material;
    mat.color.copy(part.color ? new THREE.Color(part.color) : b.color);
    const o = b.opacity * part.opacity * (dimmed ? view.dimLevel : 1);
    mat.opacity = o;
    mat.transparent = b.transparent || o < 0.999;
    mat.depthWrite = o >= 0.999;
  }
}
const applyAll = () => parts.forEach(applyAppearance);

// ---------- selection ----------
function select(part, { focus = false, scroll = true } = {}) {
  selected = part;
  outline.selectedObjects = part && $('outline').checked ? [part.obj] : [];
  syncGizmo();
  applyAll();
  syncInspector();
  syncTree();
  if (part && scroll) {
    const row = document.querySelector(`.part[data-name="${CSS.escape(part.name)}"]`);
    if (row) { row.closest('details').open = true; row.scrollIntoView({ block: 'nearest' }); }
  }
  if (part && focus) fitTo(part.obj, true);
}

let gizmoMode = 'translate';
function syncGizmo() {
  if (selected && selected.visible && gizmoMode !== 'off') {
    gizmo.setMode(gizmoMode);
    gizmo.attach(selected.obj);
  } else {
    gizmo.detach();
  }
  for (const b of document.querySelectorAll('#mode button')) b.classList.toggle('on', b.dataset.mode === gizmoMode);
}

function syncInspector() {
  const p = selected;
  $('sel-controls').disabled = !p;
  $('isolate').disabled = !p;
  $('sel-name').textContent = p ? p.name : 'No selection';
  if (!p) { $('sel-meta').textContent = 'Click a part in the scene or the list.'; return; }
  const w = new THREE.Vector3(); p.obj.getWorldPosition(w);
  const box = new THREE.Box3().setFromObject(p.obj), size = box.getSize(new THREE.Vector3());
  $('sel-meta').textContent = `group ${p.prefix} · at ${(w.x * 1e3).toFixed(2)}, ${(w.z * 1e3).toFixed(2)} mm · ${(size.x * 1e3).toFixed(1)}×${(size.z * 1e3).toFixed(1)}×${(size.y * 1e3).toFixed(1)} mm`;
  const c = p.color ? new THREE.Color(p.color) : p.meshes[0]?.userData.base.color ?? new THREE.Color(0xcccccc);
  $('sel-color').value = '#' + c.getHexString();
  $('sel-opacity').value = p.opacity;
  $('sel-opacity-out').value = p.opacity;
  $('sel-hide').textContent = p.visible ? 'Hide' : 'Show';
}

// ---------- visibility ----------
function setVisible(part, v) {
  part.visible = v;
  applyAppearance(part);
  if (part === selected) { syncGizmo(); syncInspector(); }
}
function showAll() {
  parts.forEach((p) => setVisible(p, true));
  layers.forEach((list) => list.forEach((n) => (n.visible = true)));
  for (const cb of document.querySelectorAll('#layer-toggles input')) cb.checked = true;
  syncTree();
}
function isolate() {
  if (!selected) return;
  parts.forEach((p) => setVisible(p, p === selected));
  syncTree();
}
function resetPart(p) {
  p.obj.position.copy(p.home.p);
  p.obj.quaternion.copy(p.home.q);
  p.obj.scale.copy(p.home.s);
  p.color = null; p.opacity = 1; p.visible = true;
  applyAppearance(p);
}
function resetAll() {
  parts.forEach(resetPart);
  showAll();
  select(null);
  fitTo(model, true);
}

// ---------- component list ----------
const tree = $('tree');
function buildTree() {
  tree.replaceChildren();
  const keys = [...groups.keys()].sort();
  for (const prefix of keys) {
    const list = groups.get(prefix);
    const det = document.createElement('details');
    det.className = 'group';
    det.dataset.prefix = prefix;
    det.innerHTML = `<summary><span class="label">${prefix}</span><span class="muted n">${list.length}</span><button class="eye" title="Show/hide group">●</button></summary>`;
    det.querySelector('.eye').addEventListener('click', (e) => {
      e.preventDefault();
      const anyVisible = list.some((p) => p.visible);
      list.forEach((p) => setVisible(p, !anyVisible));
      syncTree();
    });
    for (const p of list) {
      const row = document.createElement('div');
      row.className = 'part';
      row.dataset.name = p.name;
      row.innerHTML = `<span class="label"></span><button class="eye" title="Show/hide">●</button>`;
      row.querySelector('.label').textContent = p.name;
      row.addEventListener('click', (e) => {
        if (e.target.classList.contains('eye')) { setVisible(p, !p.visible); syncTree(); return; }
        select(p, { scroll: false });
      });
      row.addEventListener('dblclick', () => select(p, { focus: true, scroll: false }));
      det.append(row);
    }
    tree.append(det);
  }
  syncTree();
  applyFilter();
}
function syncTree() {
  for (const row of tree.querySelectorAll('.part')) {
    const p = parts.get(row.dataset.name);
    row.classList.toggle('sel', p === selected);
    row.classList.toggle('hidden', !p.visible);
    row.querySelector('.eye').textContent = p.visible ? '●' : '○';
  }
  for (const det of tree.querySelectorAll('.group')) {
    const list = groups.get(det.dataset.prefix);
    const anyVisible = list.some((p) => p.visible);
    det.classList.toggle('hidden', !anyVisible);
    det.querySelector('summary .eye').textContent = anyVisible ? '●' : '○';
  }
}
function applyFilter() {
  const q = $('search').value.trim();
  let test = () => true;
  if (q) {
    const re = q.includes('*')
      ? new RegExp('^' + q.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i')
      : null;
    test = re ? (n) => re.test(n) : (n) => n.toLowerCase().includes(q.toLowerCase());
  }
  for (const det of tree.querySelectorAll('.group')) {
    let n = 0;
    for (const row of det.querySelectorAll('.part')) {
      const ok = test(row.dataset.name);
      row.hidden = !ok;
      n += ok;
    }
    det.hidden = n === 0;
    det.querySelector('.n').textContent = q ? `${n}/${groups.get(det.dataset.prefix).length}` : groups.get(det.dataset.prefix).length;
    if (q) det.open = true;
  }
}
$('search').addEventListener('input', applyFilter);

function buildLayerToggles() {
  const box = $('layer-toggles');
  box.replaceChildren();
  const kinds = [...layers.keys()].sort((a, b) => LAYER_ORDER.indexOf(a) - LAYER_ORDER.indexOf(b));
  for (const kind of kinds) {
    const label = document.createElement('label');
    label.innerHTML = `<input type="checkbox" checked> ${kind}`;
    label.querySelector('input').addEventListener('change', (e) => {
      layers.get(kind).forEach((n) => (n.visible = e.target.checked));
    });
    box.append(label);
  }
}

// ---------- camera ----------
const fly = { t: 1, fromP: new THREE.Vector3(), toP: new THREE.Vector3(), fromT: new THREE.Vector3(), toT: new THREE.Vector3() };
function fitTo(obj, animate) {
  const box = new THREE.Box3().setFromObject(obj);
  if (box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 0.004);
  const dist = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.1;
  const dir = camera.position.clone().sub(orbit.target);
  if (obj === model || dir.lengthSq() === 0) dir.set(0, 1, 0.75);
  const toP = center.clone().add(dir.normalize().multiplyScalar(dist));
  if (!animate) {
    camera.position.copy(toP); orbit.target.copy(center); orbit.update();
    fly.t = 1;
    return;
  }
  Object.assign(fly, { t: 0 });
  fly.fromP.copy(camera.position); fly.toP.copy(toP);
  fly.fromT.copy(orbit.target); fly.toT.copy(center);
}
function stepFly(dt) {
  if (fly.t >= 1) return;
  fly.t = Math.min(1, fly.t + dt / 0.35);
  const k = 1 - (1 - fly.t) ** 3;
  camera.position.lerpVectors(fly.fromP, fly.toP, k);
  orbit.target.lerpVectors(fly.fromT, fly.toT, k);
}

// ---------- picking ----------
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function visibleChain(o) { for (; o; o = o.parent) if (!o.visible) return false; return true; }
function pick(ev) {
  if (!model) return null;
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  for (const hit of raycaster.intersectObject(model, true)) {
    if (!visibleChain(hit.object)) continue;
    let o = hit.object;
    while (o && !o.userData.part && !o.userData.layer) o = o.parent;
    if (!o) continue;
    return o.userData.part ?? 'board';
  }
  return null;
}

const down = { x: 0, y: 0 };
renderer.domElement.addEventListener('pointerdown', (e) => {
  down.x = e.clientX; down.y = e.clientY;
  down.onGizmo = gizmo.axis !== null;
  gizmoDragged = false;
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (down.onGizmo || gizmoDragged) { if (selected) syncInspector(); return; }
  if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
  const hit = pick(e);
  select(hit && hit !== 'board' ? hit : null);
});
renderer.domElement.addEventListener('dblclick', (e) => {
  const hit = pick(e);
  if (hit && hit !== 'board') select(hit, { focus: true });
  else if (model) fitTo(model, true);
});

const hoverLabel = $('hover-label');
let hoverEv = null;
renderer.domElement.addEventListener('pointermove', (e) => { hoverEv = e; });
renderer.domElement.addEventListener('pointerleave', () => { hoverEv = null; hoverLabel.hidden = true; });
function updateHover() {
  if (!hoverEv) return;
  const e = hoverEv; hoverEv = null;
  if (gizmo.dragging || e.buttons) { hoverLabel.hidden = true; return; }
  const hit = pick(e);
  if (hit && hit !== 'board') {
    const r = viewport.getBoundingClientRect();
    hoverLabel.textContent = hit.name;
    hoverLabel.style.left = `${e.clientX - r.left}px`;
    hoverLabel.style.top = `${e.clientY - r.top}px`;
    hoverLabel.hidden = false;
  } else hoverLabel.hidden = true;
}

// ---------- inspector wiring ----------
for (const b of document.querySelectorAll('#mode button')) {
  b.addEventListener('click', () => { gizmoMode = b.dataset.mode; syncGizmo(); });
}
$('sel-color').addEventListener('input', (e) => { if (selected) { selected.color = e.target.value; applyAppearance(selected); } });
$('sel-opacity').addEventListener('input', (e) => {
  if (!selected) return;
  selected.opacity = +e.target.value; $('sel-opacity-out').value = e.target.value;
  applyAppearance(selected);
});
$('sel-hide').addEventListener('click', () => { if (selected) { setVisible(selected, !selected.visible); syncTree(); } });
$('sel-focus').addEventListener('click', () => selected && fitTo(selected.obj, true));
$('sel-reset').addEventListener('click', () => { if (selected) { resetPart(selected); syncInspector(); syncTree(); } });
$('show-all').addEventListener('click', showAll);
$('isolate').addEventListener('click', isolate);
$('fit').addEventListener('click', () => model && fitTo(model, true));
$('reset-all').addEventListener('click', resetAll);

$('dim').addEventListener('change', (e) => { view.dim = e.target.checked; applyAll(); });
$('dim-level').addEventListener('input', (e) => { view.dimLevel = +e.target.value; $('dim-level-out').value = e.target.value; applyAll(); });
$('dof').addEventListener('change', (e) => { view.dof = bokeh.enabled = e.target.checked; });
$('dof-aperture').addEventListener('input', (e) => { view.aperture = +e.target.value; $('dof-aperture-out').value = e.target.value; });
$('outline').addEventListener('change', () => { outline.selectedObjects = selected && $('outline').checked ? [selected.obj] : []; });
$('grid').addEventListener('change', (e) => { grid.visible = e.target.checked; });

addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea') || e.metaKey || e.ctrlKey) return;
  const k = e.key.toLowerCase();
  const modes = { w: 'translate', e: 'rotate', r: 'scale' };
  if (modes[k]) { gizmoMode = modes[k]; syncGizmo(); }
  else if (k === 'escape') select(null);
  else if (k === 'f') selected ? fitTo(selected.obj, true) : model && fitTo(model, true);
  else if (k === 'h' && selected) { setVisible(selected, !selected.visible); syncTree(); }
  else if (k === 'i') isolate();
  else return;
  e.preventDefault();
});

// ---------- loading ----------
// Embedding: ?embed=1 hides the side panels. ?glb=<url> loads a GLB; without it an
// embedded studio waits for a postMessage { type: 'pcb-studio:load', glb: ArrayBuffer } or
// { type: 'pcb-studio:load', url }. It answers 'pcb-studio:ready', ':loaded' and ':error'.
const params = new URLSearchParams(location.search);
const embedded = params.has('embed');
if (embedded) document.body.classList.add('embed');
const loader = new GLTFLoader();
function notifyParent(msg) { if (window.parent !== window) window.parent.postMessage(msg, '*'); }
function fail(text, html) {
  status.hidden = false;
  if (html) status.innerHTML = html; else status.textContent = text;
  notifyParent({ type: 'pcb-studio:error', error: text });
}
function load(url) {
  status.hidden = false;
  status.textContent = `Loading ${url}…`;
  loader.load(url, (gltf) => setupModel(gltf.scene),
    (p) => { if (p.total) status.textContent = `Loading ${url}… ${Math.round((p.loaded / p.total) * 100)}%`; },
    () => fail(`Could not load ${url}`, embedded ? null : `Could not load <code>${url}</code>.<br><br>Generate it with <code>studio/export-glb.sh</code>,
        serve the folder with <code>python3 -m http.server -d studio 8000</code>,<br>or drop a KiCad <code>.glb</code> file here.`));
}
function loadBuffer(buffer, name = 'board') {
  status.hidden = false; status.textContent = `Loading ${name}…`;
  loader.parse(buffer, '', (gltf) => setupModel(gltf.scene), (err) => fail(String(err)));
}
viewport.addEventListener('dragover', (e) => e.preventDefault());
viewport.addEventListener('drop', async (e) => {
  e.preventDefault();
  const file = e.dataTransfer.files[0];
  if (file) loadBuffer(await file.arrayBuffer(), file.name);
});
window.addEventListener('message', (e) => {
  const d = e.data;
  if (!d || d.type !== 'pcb-studio:load') return;
  if (d.glb instanceof ArrayBuffer) loadBuffer(d.glb);
  else if (typeof d.url === 'string') load(d.url);
});
if (params.get('glb') || !embedded) load(params.get('glb') || 'board.glb');
else { status.hidden = false; status.textContent = 'Waiting for a board…'; }
notifyParent({ type: 'pcb-studio:ready' });

// ---------- loop ----------
const clock = new THREE.Clock();
const tmp = new THREE.Vector3();
renderer.setAnimationLoop(() => {
  stepFly(clock.getDelta());
  orbit.update();
  updateHover();
  if (bokeh.enabled) {
    const focusPoint = selected ? new THREE.Box3().setFromObject(selected.obj).getCenter(tmp) : orbit.target;
    bokeh.uniforms.focus.value = camera.position.distanceTo(focusPoint);
    bokeh.uniforms.aperture.value = view.aperture * 0.05;
  }
  composer.render();
});

// Handle for debugging and scripted checks.
window.studio = { THREE, load, loadBuffer, scene, camera, orbit, gizmo, parts, groups, layers, select, setVisible, showAll, isolate, resetAll, fitTo, get selected() { return selected; } };
