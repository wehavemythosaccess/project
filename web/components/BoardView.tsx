"use client";

import { OrbitControls } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { useMemo } from "react";
import { DoubleSide, MeshStandardMaterial } from "three";
import { lineIdOf, sizeOf } from "@/lib/board";
import type { Placement } from "@/lib/types";

export type PartState = "pending" | "sourced" | "late";

const BOARD_THICKNESS = 1.6;

export default function BoardView({
  placements,
  states,
  hover,
}: {
  placements: Placement[];
  states: Record<string, PartState>;
  hover: string | null;
}) {
  const materials = useMemo(
    () => ({
      pending: new MeshStandardMaterial({
        color: "#ffffff",
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
        side: DoubleSide,
      }),
      sourced: new MeshStandardMaterial({ color: "#e8efed", roughness: 0.45 }),
      late: new MeshStandardMaterial({ color: "#ff5a36", roughness: 0.45 }),
      hover: new MeshStandardMaterial({
        color: "#ffffff",
        emissive: "#7fe3d6",
        emissiveIntensity: 0.9,
      }),
    }),
    [],
  );

  const layout = useMemo(() => {
    const xs = placements.map((p) => p.x);
    const ys = placements.map((p) => p.y);
    const minX = Math.min(...xs) - 3;
    const maxX = Math.max(...xs) + 3;
    const minY = Math.min(...ys) - 3;
    const maxY = Math.max(...ys) + 3;
    return {
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      w: maxX - minX,
      d: maxY - minY,
    };
  }, [placements]);

  const reach = Math.max(layout.w, layout.d);

  return (
    <Canvas
      dpr={[1, 2]}
      camera={{ position: [0, reach * 1.35, reach * 1.6], fov: 32, near: 1, far: 2000 }}
    >
      <ambientLight intensity={0.7} />
      <directionalLight position={[40, 80, 30]} intensity={2.2} />
      <directionalLight position={[-30, -60, -20]} intensity={0.8} />
      <mesh>
        <boxGeometry args={[layout.w, BOARD_THICKNESS, layout.d]} />
        <meshStandardMaterial color="#0b2c30" roughness={0.6} transparent opacity={0.92} />
      </mesh>
      {placements.map((p) => {
        const [l, w, h] = sizeOf(p);
        const id = lineIdOf(p);
        const lift = (BOARD_THICKNESS + h) / 2;
        return (
          <mesh
            key={p.ref}
            position={[p.x - layout.cx, p.side === "top" ? lift : -lift, -(p.y - layout.cy)]}
            rotation={[0, (p.rot * Math.PI) / 180, 0]}
            material={hover === id ? materials.hover : materials[states[id] ?? "pending"]}
          >
            <boxGeometry args={[l, h, w]} />
          </mesh>
        );
      })}
      <OrbitControls enableZoom={false} enablePan={false} autoRotate autoRotateSpeed={0.6} />
    </Canvas>
  );
}
