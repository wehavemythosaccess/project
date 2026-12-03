"use client";

import { Edges, Grid, OrbitControls, useTexture } from "@react-three/drei";
import { Canvas, useFrame } from "@react-three/fiber";
import { Suspense, useMemo, useRef } from "react";
import {
  AdditiveBlending,
  BackSide,
  Color,
  type Material,
  type Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  RepeatWrapping,
  SRGBColorSpace,
} from "three";
import { lineIdOf, sizeOf } from "@/lib/board";
import type { Placement } from "@/lib/types";

export type PartState = "pending" | "sourced" | "late";

/** Rendered board artwork and the board's rectangle in placement coordinates (mm). */
export interface BoardArt {
  top: string;
  bottom: string;
  x: number;
  y: number;
  width: number;
  height: number;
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
function Artwork({ art }: { art: BoardArt }) {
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
    const order = placements.map((p) => {
      const id = lineIdOf(p);
      const n = seen.get(id) ?? 0;
      seen.set(id, n + 1);
      return n;
    });
    return {
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      w: maxX - minX,
      d: maxY - minY,
      order,
    };
  }, [placements, art]);

  const reach = Math.max(layout.w, layout.d);

  return (
    <Canvas
      frameloop={paused ? "never" : "always"}
      dpr={[1, 1.5]}
      camera={{ position: [0, reach * 1.2, reach * 1.45], fov: 32, near: 1, far: 4000 }}
    >
      <ambientLight intensity={0.6} />
      <directionalLight position={[40, 80, 30]} intensity={2.2} />
      <directionalLight position={[-30, -60, -20]} intensity={0.8} color="#7fe3d6" />
      <Grid
        position={[0, -6, 0]}
        args={[10, 10]}
        cellSize={2.5}
        sectionSize={12.5}
        cellColor="#0f3033"
        sectionColor="#1f6a6c"
        fadeDistance={reach * 4}
        fadeStrength={2}
        infiniteGrid
      />
      <mesh>
        <boxGeometry args={[layout.w, BOARD_THICKNESS, layout.d]} />
        <meshStandardMaterial color="#06181a" roughness={0.5} transparent opacity={0.85} />
        <Edges color="#3fb8ad" />
      </mesh>
      {art && (
        <Suspense fallback={null}>
          <Artwork art={art} />
        </Suspense>
      )}
      {placements.map((p, i) => {
        const id = lineIdOf(p);
        return (
          <Part
            key={p.ref}
            placement={p}
            position={[p.x - layout.cx, -(p.y - layout.cy)]}
            state={states[id] ?? "pending"}
            hovered={hover === id}
            order={layout.order[i]}
            materials={materials}
          />
        );
      })}
      {scanning && <Scan width={layout.w} depth={layout.d} material={scanMaterial} />}
      <OrbitControls enableZoom={false} enablePan={false} autoRotate autoRotateSpeed={0.6} />
    </Canvas>
  );
}
