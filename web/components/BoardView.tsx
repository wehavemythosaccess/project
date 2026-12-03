"use client";

import { Edges, Html, OrbitControls, useGLTF, useTexture } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Suspense, useEffect, useMemo, useRef } from "react";
import {
  AdditiveBlending,
  BackSide,
  Box3,
  BoxGeometry,
  Color,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  PMREMGenerator,
  RepeatWrapping,
  SRGBColorSpace,
  Vector3,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { lineIdOf, sizeOf } from "@/lib/board";
import type { Placement } from "@/lib/types";

export type PartState = "pending" | "sourced" | "late";

/** Rendered board artwork and the board's rectangle in placement coordinates (mm). */
export interface BoardArt {
  /** Top and bottom renders of the Gerbers. Without them only the outline is known. */
  top?: string;
  bottom?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** KiCad GLB export of the same board (scripts/export-board-glb.sh). Parts found in it
   *  are drawn with their real 3D models instead of boxes. */
  model?: string;
}

const BOARD_THICKNESS = 1.6;
const GLOW = new Color("#7fe3d6");
const SOLID = new Color("#e8efed");
/** Seconds a part takes to materialise once its BOM line is found. */
const ARRIVE = 1.1;
/** Delay between parts of the same line, so a line cascades across the board. */
const STAGGER = 0.025;
/** Only the first parts of a line get a light column, to keep the view readable. */
const MAX_BEAMS = 8;
/** Seconds between two parts of the KiCad model arriving: they stream in one at a time. */
const QUEUE_GAP = 0.035;

type Materials = Record<PartState | "hover", Material> & { beam: Material };

function Part({
  placement,
  position,
  state,
  hovered,
  order,
  materials,
}: {
  placement: Placement;
  position: [number, number];
  state: PartState;
  hovered: boolean;
  order: number;
  materials: Materials;
}) {
  const mesh = useRef<Mesh>(null);
  const beam = useRef<Mesh>(null);
  const previous = useRef(state);
  const arriving = useRef<number | null>(null);
  const [l, w, h] = sizeOf(placement);
  const side = placement.side === "top" ? 1 : -1;
  const rest = (side * (BOARD_THICKNESS + h)) / 2;
  const own = useMemo(
    () =>
      new MeshStandardMaterial({
        color: GLOW,
        emissive: GLOW,
        transparent: true,
        toneMapped: false,
      }),
    [],
  );

  useFrame(({ clock }) => {
    const m = mesh.current;
    if (!m) return;
    if (previous.current === "pending" && state !== "pending") {
      arriving.current = clock.elapsedTime + order * STAGGER;
    }
    previous.current = state;

    const start = arriving.current;
    const t = start === null ? 1 : (clock.elapsedTime - start) / ARRIVE;
    if (start !== null && t < 0) {
      m.material = materials.pending;
      return;
    }
    if (t >= 1) {
      arriving.current = null;
      m.position.y = rest;
      m.scale.set(1, 1, 1);
      m.material = hovered ? materials.hover : materials[state];
      if (beam.current) beam.current.visible = false;
      return;
    }

    // Materialise: drop in from above as a stretched glowing ghost, settle solid.
    const eased = 1 - Math.pow(1 - t, 4);
    const left = 1 - eased;
    own.color.lerpColors(GLOW, SOLID, eased);
    own.emissiveIntensity = 3.5 * left;
    own.opacity = 0.25 + 0.75 * eased;
    m.material = own;
    m.position.y = rest + side * left * 12;
    m.scale.set(1 + left * 0.8, 1 + left * 5, 1 + left * 0.8);
    if (beam.current) {
      beam.current.visible = true;
      beam.current.scale.set(left, 1, left);
    }
  });

  return (
    <group position={[position[0], 0, position[1]]}>
      <mesh
        ref={mesh}
        position={[0, rest, 0]}
        rotation={[0, (placement.rot * Math.PI) / 180, 0]}
        material={materials.pending}
      >
        <boxGeometry args={[l, h, w]} />
      </mesh>
      {order < MAX_BEAMS && (
        <mesh ref={beam} position={[0, side * 22, 0]} material={materials.beam} visible={false}>
          <boxGeometry args={[0.35, 44, 0.35]} />
        </mesh>
      )}
    </group>
  );
}

/** The real board: copper, solder mask and silkscreen rendered from its Gerbers. */
function Artwork({ art }: { art: BoardArt & { top: string; bottom: string } }) {
  const [top, bottom] = useTexture([art.top, art.bottom]);
  useMemo(() => {
    for (const texture of [top, bottom]) {
      texture.colorSpace = SRGBColorSpace;
      texture.anisotropy = 8;
    }
    // The bottom render is drawn as seen from below; mirror it back onto the underside.
    bottom.wrapS = RepeatWrapping;
    bottom.repeat.x = -1;
    bottom.offset.x = 1;
  }, [top, bottom]);
  const y = BOARD_THICKNESS / 2 + 0.02;
  return (
    <>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, y, 0]}>
        <planeGeometry args={[art.width, art.height]} />
        <meshStandardMaterial map={top} transparent alphaTest={0.4} roughness={0.5} metalness={0.2} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -y, 0]}>
        <planeGeometry args={[art.width, art.height]} />
        <meshStandardMaterial
          map={bottom}
          transparent
          alphaTest={0.4}
          roughness={0.5}
          metalness={0.2}
          side={BackSide}
        />
      </mesh>
    </>
  );
}

/** One footprint of the KiCad GLB and the animation state that drives it. */
interface ModelPart {
  obj: Object3D;
  rest: Vector3;
  side: 1 | -1;
  /** Per-part copies of the part's materials, so emissive and opacity can animate per part. */
  meshes: { mesh: Mesh; own: MeshStandardMaterial[] }[];
  beam?: Mesh;
  lineId: string;
  order: number;
  previous: PartState;
  arriving: number | null;
  shown: string;
}


const NO_EMISSIVE = new Color(0, 0, 0);
const LATE = new Color("#ff5a36");

function setLook(part: ModelPart, look: string, ghost: Material) {
  if (part.shown === look) return;
  part.shown = look;
  for (const { mesh, own } of part.meshes) {
    if (look === "pending") {
      mesh.material = ghost;
      continue;
    }
    mesh.material = own.length === 1 ? own[0] : own;
    for (const m of own) {
      const hover = look === "hover";
      m.emissive.copy(hover ? GLOW : look === "late" ? LATE : NO_EMISSIVE);
      m.emissiveIntensity = hover ? 1.6 : look === "late" ? 0.6 : 1;
      m.toneMapped = !hover;
      m.opacity = m.userData.opacity;
      m.transparent = m.userData.transparent;
      m.needsUpdate = true;
    }
  }
}

/**
 * The board as KiCad exports it: real outline and real part models, in metres, with
 * footprints named by reference. Placed so the board sits where the box view would be.
 */
function ModelBoard({
  url,
  placements,
  states,
  hover,
  order,
  materials,
  boxes,
}: {
  url: string;
  placements: Placement[];
  states: Record<string, PartState>;
  hover: string | null;
  order: Map<string, number>;
  materials: Materials;
  /** Draws placements the GLB has no model for, as boxes. */
  boxes: (placements: Placement[]) => React.ReactNode;
}) {
  const gltf = useGLTF(url);
  const { scene, parts, offset, missing } = useMemo(() => {
    const scene = gltf.scene.clone(true);
    scene.updateMatrixWorld(true);
    const byRef = new Map(placements.map((p) => [p.ref, p]));
    const parts: ModelPart[] = [];
    let offset = new Vector3();
    const root = scene.children.length === 1 && !scene.children[0].name ? scene.children[0] : scene;
    for (const obj of [...root.children]) {
      if (obj.name === "Board") {
        offset = new Box3().setFromObject(obj).getCenter(new Vector3()).negate();
        obj.traverse((o) => {
          if (!(o instanceof Mesh)) return;
          o.material = new MeshStandardMaterial({
            color: "#06181a",
            roughness: 0.5,
            transparent: true,
            opacity: 0.85,
          });
          o.add(new LineSegments(new EdgesGeometry(o.geometry, 40), new LineBasicMaterial({ color: "#3fb8ad" })));
        });
        continue;
      }
      const placement = byRef.get(obj.name);
      if (!placement) {
        obj.visible = false;
        continue;
      }
      const meshes: ModelPart["meshes"] = [];
      obj.traverse((o) => {
        if (!(o instanceof Mesh)) return;
        const list = (Array.isArray(o.material) ? o.material : [o.material]) as MeshStandardMaterial[];
        const own = list.map((m) => {
          const c = m.clone();
          c.userData = { opacity: c.opacity, transparent: c.transparent };
          return c;
        });
        meshes.push({ mesh: o, own });
      });
      const lineId = lineIdOf(placement);
      parts.push({
        obj,
        rest: obj.position.clone(),
        side: placement.side === "top" ? 1 : -1,
        meshes,
        lineId,
        order: order.get(placement.ref) ?? 0,
        previous: "pending",
        arriving: null,
        shown: "",
      });
    }
    const found = new Set(parts.map((p) => p.obj.name));
    const missing = placements.filter((p) => !found.has(p.ref));
    return { scene, parts, offset, missing };
  }, [gltf, placements, order]);

  // Light columns live in the scene's metre space, next to their part.
  useEffect(() => {
    const beams: Mesh[] = [];
    for (const part of parts) {
      const beam = new Mesh(BEAM, materials.beam);
      beam.position.copy(part.rest).setY(part.rest.y + part.side * 0.022);
      beam.visible = false;
      part.obj.parent?.add(beam);
      part.beam = beam;
      beams.push(beam);
    }
    return () => beams.forEach((b) => b.removeFromParent());
  }, [parts, materials]);

  // When the next part may start arriving. Parts queue up in the order their lines are found.
  const queue = useRef(0);
  useFrame(({ clock }) => {
    const now = clock.elapsedTime;
    for (const part of parts) {
      const state = states[part.lineId] ?? "pending";
      if (part.previous === "pending" && state !== "pending") {
        part.arriving = Math.max(now, queue.current);
        queue.current = part.arriving + QUEUE_GAP;
      }
      part.previous = state;

      const t = part.arriving === null ? 1 : (now - part.arriving) / ARRIVE;
      if (t < 0) {
        setLook(part, "pending", materials.pending);
        continue;
      }
      if (t >= 1) {
        part.arriving = null;
        part.obj.position.copy(part.rest);
        part.obj.scale.set(1, 1, 1);
        setLook(part, state === "pending" ? "pending" : hover === part.lineId ? "hover" : state, materials.pending);
        if (part.beam) part.beam.visible = false;
        continue;
      }

      // Materialise: drop in from above as a stretched glowing ghost, settle in true colour.
      const eased = 1 - Math.pow(1 - t, 4);
      const left = 1 - eased;
      setLook(part, "arriving", materials.pending);
      for (const { own } of part.meshes) {
        for (const m of own) {
          m.emissive.copy(GLOW);
          m.emissiveIntensity = 3.5 * left;
          m.transparent = true;
          m.opacity = (0.25 + 0.75 * eased) * m.userData.opacity;
        }
      }
      part.obj.position.copy(part.rest).setY(part.rest.y + part.side * left * 0.012);
      part.obj.scale.set(1 + left * 0.8, 1 + left * 5, 1 + left * 0.8);
      if (part.beam) {
        part.beam.visible = true;
        part.beam.scale.set(left, 1, left);
      }
    }
  });

  return (
    <>
      <group scale={1000}>
        <primitive object={scene} position={offset} />
      </group>
      {boxes(missing)}
    </>
  );
}

const BEAM = new BoxGeometry(0.00035, 0.044, 0.00035);

/** Reflections for the metal and plastic of the real part models. */
function RoomLight() {
  const { gl, scene } = useThree();
  useEffect(() => {
    const pmrem = new PMREMGenerator(gl);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    scene.environmentIntensity = 0.5;
    return () => {
      scene.environment = null;
      env.dispose();
      pmrem.dispose();
    };
  }, [gl, scene]);
  return null;
}

/** Light curtain that sweeps the board while sourcing runs. */
function Scan({ width, depth, material }: { width: number; depth: number; material: Material }) {
  const mesh = useRef<Mesh>(null);
  useFrame(({ clock }) => {
    if (mesh.current) mesh.current.position.x = (Math.sin(clock.elapsedTime * 1.4) * width) / 2;
  });
  return (
    <mesh ref={mesh} material={material}>
      <boxGeometry args={[0.2, 16, depth + 6]} />
    </mesh>
  );
}

export default function BoardView({
  placements,
  states,
  hover,
  scanning,
  art,
  paused,
}: {
  placements: Placement[];
  art?: BoardArt;
  paused: boolean;
  states: Record<string, PartState>;
  hover: string | null;
  scanning: boolean;
}) {
  const materials = useMemo<Materials>(
    () => ({
      pending: new MeshBasicMaterial({
        color: GLOW,
        wireframe: true,
        transparent: true,
        opacity: 0.22,
      }),
      sourced: new MeshStandardMaterial({ color: SOLID, roughness: 0.35, metalness: 0.2 }),
      late: new MeshStandardMaterial({
        color: "#ff5a36",
        emissive: "#ff5a36",
        emissiveIntensity: 0.6,
      }),
      hover: new MeshStandardMaterial({
        color: "#ffffff",
        emissive: GLOW,
        emissiveIntensity: 1.6,
        toneMapped: false,
      }),
      beam: new MeshBasicMaterial({
        color: GLOW,
        transparent: true,
        opacity: 0.55,
        blending: AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }),
    }),
    [],
  );
  const scanMaterial = useMemo(
    () =>
      new MeshBasicMaterial({
        color: GLOW,
        transparent: true,
        opacity: 0.16,
        blending: AdditiveBlending,
        depthWrite: false,
      }),
    [],
  );

  const layout = useMemo(() => {
    // Without artwork the outline is unknown: approximate it from the placements.
    const xs = placements.map((p) => p.x);
    const ys = placements.map((p) => p.y);
    const minX = art ? art.x : Math.min(...xs) - 3;
    const maxX = art ? art.x + art.width : Math.max(...xs) + 3;
    const minY = art ? art.y : Math.min(...ys) - 3;
    const maxY = art ? art.y + art.height : Math.max(...ys) + 3;
    const seen = new Map<string, number>();
    const order = new Map<string, number>();
    for (const p of placements) {
      const id = lineIdOf(p);
      const n = seen.get(id) ?? 0;
      seen.set(id, n + 1);
      order.set(p.ref, n);
    }
    return {
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      w: maxX - minX,
      d: maxY - minY,
      order,
    };
  }, [placements, art]);

  const reach = Math.max(layout.w, layout.d);

  const plainBoard = (
    <mesh>
      <boxGeometry args={[layout.w, BOARD_THICKNESS, layout.d]} />
      <meshStandardMaterial color="#06181a" roughness={0.5} transparent opacity={0.85} />
      <Edges color="#3fb8ad" />
    </mesh>
  );
  const boxes = (list: Placement[]) =>
    list.map((p) => {
      const id = lineIdOf(p);
      return (
        <Part
          key={p.ref}
          placement={p}
          position={[p.x - layout.cx, -(p.y - layout.cy)]}
          state={states[id] ?? "pending"}
          hovered={hover === id}
          order={layout.order.get(p.ref) ?? 0}
          materials={materials}
        />
      );
    });

  return (
    <Canvas
      frameloop={paused ? "never" : "always"}
      dpr={[1, 1.5]}
      camera={{ position: [0, reach * 1.2, reach * 1.45], fov: 32, near: 1, far: 4000 }}
    >
      <color attach="background" args={["#000000"]} />
      <ambientLight intensity={0.6} />
      <directionalLight position={[40, 80, 30]} intensity={2.2} />
      <directionalLight position={[-30, -60, -20]} intensity={0.8} color="#7fe3d6" />
      {art?.model ? (
        <Suspense
          fallback={
            <Html center>
              <div className="spinner" role="status" aria-label="Loading the 3D model" />
            </Html>
          }
        >
          <ModelBoard
            url={art.model}
            placements={placements}
            states={states}
            hover={hover}
            order={layout.order}
            materials={materials}
            boxes={boxes}
          />
        </Suspense>
      ) : (
        <>
          {plainBoard}
          {boxes(placements)}
        </>
      )}
      {art?.top && art.bottom && (
        <Suspense fallback={null}>
          <Artwork art={{ ...art, top: art.top, bottom: art.bottom }} />
        </Suspense>
      )}
      {art?.model && <RoomLight />}
      {scanning && <Scan width={layout.w} depth={layout.d} material={scanMaterial} />}
      <OrbitControls
        makeDefault
        enableDamping
        enablePan={false}
        minDistance={reach * 0.4}
        maxDistance={reach * 4}
        autoRotate
        autoRotateSpeed={0.6}
      />
    </Canvas>
  );
}
