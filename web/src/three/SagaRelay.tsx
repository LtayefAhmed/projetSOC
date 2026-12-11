import { useEffect, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import * as THREE from 'three';
import { NIGHT, PROTO_HEX, useReducedMotion } from './env';

export type RelayStation = { key: string; protocol: string; short: string; state: 'pending' | 'running' | 'done' | 'failed' | 'compensated' };

const SPACING = 2.6;

/** Fit the whole row of pylons in view whatever the canvas shape (wide desktop strip or narrow phone). */
function FitCamera({ width }: { width: number }) {
  const { camera, size } = useThree();
  useEffect(() => {
    const aspect = size.width / Math.max(size.height, 1);
    const halfFov = ((camera as THREE.PerspectiveCamera).fov * Math.PI) / 360;
    const d = Math.max(5.5, width / 2 / (Math.tan(halfFov) * aspect));
    camera.position.set(0, 1.6 + d * 0.18, d);
    camera.lookAt(0, 0.9, 0);
  }, [camera, size, width]);
  return null;
}

/** A pylon per saga step; a light packet hops forward as steps complete and runs back through rolled-back steps. */
function Pylon({ s, x, calm }: { s: RelayStation; x: number; calm: boolean }) {
  const color = s.state === 'failed' ? '#ff2d3d' : PROTO_HEX[s.protocol] ?? '#8a9aa5';
  const lit = s.state === 'done' || s.state === 'running' || s.state === 'failed';
  const ring = useRef<THREE.Mesh>(null);
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  useFrame(({ clock }) => {
    if (ring.current) ring.current.rotation.z = calm ? 0 : clock.elapsedTime * (s.state === 'running' ? 3 : 0.6);
    if (mat.current && s.state === 'running' && !calm) mat.current.emissiveIntensity = 1.5 + Math.sin(clock.elapsedTime * 8) * 1.2;
  });
  return (
    <group position={[x, 0, 0]}>
      <mesh position={[0, 0.5, 0]}>
        <cylinderGeometry args={[0.32, 0.42, 1, 6]} />
        <meshStandardMaterial ref={mat} color={lit ? color : '#203744'} emissive={color}
          emissiveIntensity={s.state === 'pending' ? 0 : s.state === 'compensated' ? 0.25 : 1.6} toneMapped={false} roughness={0.4} />
      </mesh>
      <mesh ref={ring} position={[0, 1.25, 0]} rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.42, 0.035, 8, 48, s.state === 'pending' ? Math.PI * 0.6 : Math.PI * 2]} />
        <meshBasicMaterial color={color} transparent opacity={s.state === 'pending' ? 0.35 : 0.9} toneMapped={false} />
      </mesh>
    </group>
  );
}

function Packet({ stations, calm }: { stations: RelayStation[]; calm: boolean }) {
  const ref = useRef<THREE.Mesh>(null);
  const trail = useRef<THREE.Mesh>(null);
  const xs = stations.map((_, i) => (i - (stations.length - 1) / 2) * SPACING);
  // where the packet should be: the running step, the failure, or the end
  const failedAt = stations.findIndex((s) => s.state === 'failed');
  const runningAt = stations.findIndex((s) => s.state === 'running');
  const lastDone = stations.map((s) => s.state).lastIndexOf('done');
  const anyComp = stations.some((s) => s.state === 'compensated');
  const target = runningAt >= 0 ? runningAt : failedAt >= 0 ? (anyComp ? 0 : failedAt) : Math.max(lastDone, 0);
  const color = failedAt >= 0 ? '#ff2d3d' : '#ffffff';
  const pos = useRef(xs[0] ?? 0);
  useFrame(({ clock }, dt) => {
    const goal = xs[target] ?? 0;
    pos.current += (goal - pos.current) * Math.min(1, dt * (calm ? 50 : 2.2));
    const bob = calm ? 0 : Math.sin(clock.elapsedTime * 4) * 0.08;
    ref.current?.position.set(pos.current, 1.95 + bob, 0);
    if (trail.current) {
      const from = xs[0] ?? 0;
      const w = Math.max(0.01, pos.current - from);
      trail.current.scale.x = w;
      trail.current.position.x = from + w / 2;
    }
  });
  return (
    <group>
      <mesh ref={trail} position={[0, 1.95, 0]}>
        <boxGeometry args={[1, 0.03, 0.03]} />
        <meshBasicMaterial color={color} transparent opacity={0.5} toneMapped={false} />
      </mesh>
      <mesh ref={ref}>
        <sphereGeometry args={[0.16, 24, 24]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={3} toneMapped={false} />
      </mesh>
    </group>
  );
}

export function SagaRelay({ stations, className = '' }: { stations: RelayStation[]; className?: string }) {
  const calm = useReducedMotion();
  const width = stations.length * SPACING;
  return (
    <div role="img" aria-label={`Workflow relay: ${stations.map((s) => `${s.short} ${s.state}`).join(', ')}`}>
    <div className={className}>
      <Canvas dpr={[1, 1.75]} camera={{ position: [0, 3, 10], fov: 36 }} frameloop={calm ? 'demand' : 'always'}>
        <FitCamera width={width} />
        <color attach="background" args={[NIGHT.bg]} />
        <ambientLight intensity={0.5} />
        <directionalLight position={[3, 6, 5]} intensity={0.8} />
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]}>
          <planeGeometry args={[width + 4, 4]} />
          <meshStandardMaterial color={NIGHT.ground} />
        </mesh>
        <group position={[0, 0, 0]}>
          {stations.map((s, i) => <Pylon key={s.key} s={s} x={(i - (stations.length - 1) / 2) * SPACING} calm={calm} />)}
          <Packet stations={stations} calm={calm} />
        </group>
        <EffectComposer>
          <Bloom intensity={0.9} luminanceThreshold={0.5} mipmapBlur />
        </EffectComposer>
      </Canvas>
    </div>
    <ol className="grid px-2 pt-1.5 pb-2 text-center leading-tight" style={{ gridTemplateColumns: `repeat(${stations.length}, minmax(0, 1fr))` }} aria-hidden>
      {stations.map((s) => {
        const c = s.state === 'failed' ? '#ff2d3d' : PROTO_HEX[s.protocol] ?? '#8a9aa5';
        return (
          <li key={s.key} className="min-w-0">
            <div className="text-[11px] font-bold" style={{ color: c }}>{s.protocol}</div>
            <div className={`text-xs sm:text-sm truncate ${s.state === 'pending' ? 'text-white/40' : 'text-white/90'}`}>{s.short}</div>
            {s.state === 'compensated' && <div className="text-[11px] text-white/60">rolled back</div>}
            {s.state === 'failed' && <div className="text-[11px] text-[#ff8a94]">failed</div>}
          </li>
        );
      })}
    </ol>
    </div>
  );
}
