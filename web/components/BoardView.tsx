"use client";

import { Edges, Html, OrbitControls, useGLTF, useProgress, useTexture } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Suspense, useEffect, useMemo, useRef } from "react";
import {
  BackSide,
  Box3,
  Color,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  type Material,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  PMREMGenerator,
  RepeatWrapping,
  SRGBColorSpace,
  Vector3,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import BoardLoader from "./BoardLoader";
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
/** Part geometry may reach this far past the board's outline before it counts as stray, in m. */
const STRAY_MARGIN = 0.025;
const GLOW = new Color("#7fe3d6");
const SOLID = new Color("#e8efed");
/** Seconds a part takes to fade in once its BOM line is found. */
const ARRIVE = 0.6;
/** How far a part settles while it fades in, in mm. */
const SETTLE = 1.5;
/** Delay between parts of the same line, so a line cascades across the board. */
const STAGGER = 0.025;
/** Seconds between two parts of the KiCad model arriving: they stream in one at a time. */
const QUEUE_GAP = 0.035;

/** Seconds a part takes to drop in and come to rest with the "drop" entrance. */
const DROP = 0.85;
/** Share of DROP spent falling; the rest is the landing: a short bounce while the glow dies down. */
const IMPACT = 0.62;

/** How parts arrive: "calm" fades them in place, "drop" lets them fall onto the board from above. */
export type Entrance = "calm" | "drop";

/**
 * An arriving part at progress t (0..1). `lift` is its distance from rest, 1 for the full
 * arrival height; `stretch` scales it along the fall; `glow` is the emissive intensity.
 */
function arrival(t: number, drop: boolean) {
  if (!drop) {
    const eased = 1 - Math.pow(1 - t, 3);
    return { lift: 1 - eased, stretch: 1, opacity: eased, glow: 0 };
  }
  if (t < IMPACT) {
    // Falling: it accelerates, stretched along its path, and lights up on the way down.
    const p = t / IMPACT;
    return { lift: 1 - p * p, stretch: 1 + 1.4 * p, opacity: Math.min(1, p * 2.5), glow: 0.6 + 1.8 * p };
  }
  // Landed: squashes, bounces once and cools down.
  const q = (t - IMPACT) / (1 - IMPACT);
  const bounce = Math.sin(Math.PI * q) * (1 - q);
  return { lift: 0.06 * bounce, stretch: 1 - 0.3 * (1 - q) * (1 - q) + 0.2 * bounce, opacity: 1, glow: 2.4 * (1 - q) * (1 - q) };
}

type Materials = Record<Exclude<PartState, "pending"> | "hover", Material>;

function Part({
  placement,
  position,
  state,
  hovered,
  order,
  materials,
  drop,
}: {
  placement: Placement;
  position: [number, number];
  state: PartState;
  hovered: boolean;
  order: number;
  materials: Materials;
  /** Height the part falls from, in mm; 0 fades it in place. */
  drop: number;
}) {
  const mesh = useRef<Mesh>(null);
  const previous = useRef(state);
  const arriving = useRef<number | null>(null);
  const [l, w, h] = sizeOf(placement);
  const side = placement.side === "top" ? 1 : -1;
  const rest = (side * (BOARD_THICKNESS + h)) / 2;
  const own = useMemo(
    () =>
      new MeshStandardMaterial({
        color: SOLID,
        emissive: GLOW,
        emissiveIntensity: 0,
        roughness: 0.35,
        metalness: 0.2,
        transparent: true,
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
    const t = start === null ? 1 : (clock.elapsedTime - start) / (drop ? DROP : ARRIVE);
    // Not found yet: the part is simply not there.
    m.visible = state !== "pending" && !(start !== null && t < 0);
    if (!m.visible) return;
    if (t >= 1) {
      arriving.current = null;
      m.position.y = rest;
      m.scale.y = 1;
      m.material = hovered ? materials.hover : materials[state as Exclude<PartState, "pending">];
      return;
    }

    // Arriving: fade in and settle the last millimetre or two into place, or drop in from above.
    const a = arrival(t, drop > 0);
    own.opacity = a.opacity;
    own.emissiveIntensity = a.glow;
    m.material = own;
    // The box is centred on its middle: shift it so the stretch trails behind, away from the board.
    m.scale.y = a.stretch;
    m.position.y = rest + side * (a.lift * (drop || SETTLE) + ((a.stretch - 1) * h) / 2);
  });

  return (
    <group position={[position[0], 0, position[1]]}>
      <mesh
        ref={mesh}
        position={[0, rest, 0]}
        rotation={[0, (placement.rot * Math.PI) / 180, 0]}
        visible={false}
      >
        <boxGeometry args={[l, h, w]} />
      </mesh>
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
  /** The part's own axis that points along the board's normal, and its scale there; the
   *  drop entrance stretches the part along it. */
  up: "x" | "y" | "z";
  restScale: number;
  side: 1 | -1;
  /** Per-part copies of the part's materials, so emissive and opacity can animate per part. */
  meshes: { mesh: Mesh; own: MeshStandardMaterial[] }[];
  lineId: string;
  order: number;
  previous: PartState;
  arriving: number | null;
  shown: string;
}


const NO_EMISSIVE = new Color(0, 0, 0);
const LATE = new Color("#ff5a36");

function setLook(part: ModelPart, look: string) {
  if (part.shown === look) return;
  part.shown = look;
  for (const { mesh, own } of part.meshes) {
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
  drop,
}: {
  url: string;
  placements: Placement[];
  states: Record<string, PartState>;
  hover: string | null;
  order: Map<string, number>;
  materials: Materials;
  /** Draws placements the GLB has no model for, as boxes. */
  boxes: (placements: Placement[]) => React.ReactNode;
  /** Height parts fall from, in mm; 0 fades them in place. */
  drop: number;
}) {
  const gltf = useGLTF(url);
  const { scene, parts, offset, missing } = useMemo(() => {
    const scene = gltf.scene.clone(true);
    scene.updateMatrixWorld(true);
    const byRef = new Map(placements.map((p) => [p.ref, p]));
    const parts: ModelPart[] = [];
    let offset = new Vector3();
    const root = scene.children.length === 1 && !scene.children[0].name ? scene.children[0] : scene;
    // Stock KiCad models sometimes carry stray geometry far off the part (a mis-scaled pin-1
    // disc, huge flat planes). Anything that leaves the board's own space is hidden.
    const boardObj = root.children.find((o) => o.name === "Board");
    const space = boardObj ? new Box3().setFromObject(boardObj).expandByScalar(STRAY_MARGIN) : null;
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
        if (space && !space.containsBox(new Box3().setFromObject(o))) {
          o.visible = false;
          return;
        }
        const list = (Array.isArray(o.material) ? o.material : [o.material]) as MeshStandardMaterial[];
        const own = list.map((m) => {
          const c = m.clone();
          c.userData = { opacity: c.opacity, transparent: c.transparent };
          return c;
        });
        meshes.push({ mesh: o, own });
      });
      const lineId = lineIdOf(placement);
      // Footprints are rotated and flipped freely: find the local axis that ends up vertical.
      const up = (["x", "y", "z"] as const).reduce((best, axis) => {
        const lean = (a: "x" | "y" | "z") =>
          Math.abs(new Vector3().setComponent("xyz".indexOf(a), 1).applyQuaternion(obj.quaternion).y);
        return lean(axis) > lean(best) ? axis : best;
      });
      parts.push({
        obj,
        rest: obj.position.clone(),
        up,
        restScale: obj.scale[up],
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

      const t = part.arriving === null ? 1 : (now - part.arriving) / (drop ? DROP : ARRIVE);
      // Not found yet: the part is simply not there.
      part.obj.visible = state !== "pending" && t >= 0;
      if (!part.obj.visible) continue;
      if (t >= 1) {
        part.arriving = null;
        part.obj.position.copy(part.rest);
        part.obj.scale[part.up] = part.restScale;
        setLook(part, hover === part.lineId ? "hover" : state);
        continue;
      }

      // Arriving: fade in and settle the last millimetre or two into place, or drop in from
      // above (scene is in metres).
      const a = arrival(t, drop > 0);
      setLook(part, "arriving");
      for (const { own } of part.meshes) {
        for (const m of own) {
          m.transparent = true;
          m.opacity = a.opacity * m.userData.opacity;
          if (drop) {
            m.emissive.copy(GLOW);
            m.emissiveIntensity = a.glow;
          }
        }
      }
      part.obj.scale[part.up] = part.restScale * a.stretch;
      part.obj.position.copy(part.rest).setY(part.rest.y + part.side * a.lift * (drop || SETTLE) * 0.001);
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

/** Shown while the part models download, with how much has arrived. */
function ModelLoading({ aspect }: { aspect: number }) {
  const { progress } = useProgress();
  return <BoardLoader label="Loading 3D model" progress={progress} aspect={aspect} />;
}

export default function BoardView({
  placements,
  states,
  hover,
  art,
  paused,
  entrance = "calm",
}: {
  placements: Placement[];
  art?: BoardArt;
  paused: boolean;
  entrance?: Entrance;
  states: Record<string, PartState>;
  hover: string | null;
}) {
  const materials = useMemo<Materials>(
    () => ({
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
  // Parts fall from well above the board, a height that scales with it. Visitors who asked
  // for reduced motion keep the calm fade.
  const drop = useMemo(
    () =>
      entrance === "drop" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? Math.max(20, reach * 0.4)
        : 0,
    [entrance, reach],
  );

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
          drop={drop}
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
              <ModelLoading aspect={layout.w / layout.d} />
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
            drop={drop}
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
