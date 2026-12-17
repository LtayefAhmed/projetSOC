import { useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Html, Line, OrbitControls } from '@react-three/drei';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import * as THREE from 'three';
import { NIGHT, PROTO_HEX, useReducedMotion } from './env';

export type ServiceNode = { name: string; protocol: string | null; up: boolean; instances: number };

// Colour key per protocol; plain HTTP (the simulator's control API) borrows the REST colour.
const LABEL_PROTO: Record<string, string> = { rest: 'REST', soap: 'SOAP', graphql: 'GraphQL', grpc: 'gRPC', http: 'REST' };
// Text shown under the orb, matching the Services table.
const SHOWN_PROTO: Record<string, string> = { ...LABEL_PROTO, http: 'HTTP' };

function Orb({ n, pos, calm }: { n: ServiceNode; pos: THREE.Vector3; calm: boolean }) {
  const colorKey = LABEL_PROTO[n.protocol ?? ''] ?? 'REST';
  const proto = SHOWN_PROTO[n.protocol ?? ''] ?? 'REST';
  const color = n.up ? PROTO_HEX[colorKey] : '#ff2d3d';
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  const halo = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    if (mat.current) mat.current.emissiveIntensity = n.up ? 1.4 + Math.sin(t * 1.5 + pos.x) * 0.3 : (Math.sin(t * 14) > 0 ? 2.5 : 0.3);
    if (halo.current && !calm) halo.current.rotation.z = t * 0.5;
  });
  return (
    <group position={pos}>
      <mesh>
        <icosahedronGeometry args={[0.55, 2]} />
        <meshStandardMaterial ref={mat} color={color} emissive={color} emissiveIntensity={1.4} toneMapped={false} flatShading />
      </mesh>
      <mesh ref={halo} rotation={[Math.PI / 2.4, 0, 0]}>
        <torusGeometry args={[0.85, 0.02, 8, 64]} />
        <meshBasicMaterial color={color} transparent opacity={0.6} toneMapped={false} />
      </mesh>
      <Html position={[0, -1.05, 0]} center distanceFactor={12} style={{ pointerEvents: 'none' }}>
        <div className="text-center whitespace-nowrap leading-tight">
          <div className="text-[13px] font-bold text-white">{n.name}</div>
          <div className="text-[11px]" style={{ color }}>{n.up ? `${proto}, ${n.instances} up` : 'DOWN'}</div>
        </div>
      </Html>
    </group>
  );
}

function Flows({ points, colors, calm }: { points: THREE.Vector3[]; colors: string[]; calm: boolean }) {
  const PER = 4;
  const ref = useRef<THREE.Points>(null);
  const pos = useMemo(() => new Float32Array(points.length * PER * 3), [points.length]);
  const col = useMemo(() => {
    const c = new Float32Array(points.length * PER * 3);
    colors.forEach((hex, i) => { const cc = new THREE.Color(hex); for (let k = 0; k < PER; k++) cc.toArray(c, (i * PER + k) * 3); });
    return c;
  }, [colors]);
  useFrame(({ clock }) => {
    if (!ref.current) return;
    const t = calm ? 0.25 : clock.elapsedTime;
    const v = new THREE.Vector3();
    points.forEach((p, i) => {
      for (let k = 0; k < PER; k++) {
        const f = (t * 0.45 + k / PER + i * 0.13) % 1;
        // alternate direction: requests in, responses out
        v.copy(p).multiplyScalar(k % 2 ? f : 1 - f);
        v.toArray(pos, (i * PER + k) * 3);
      }
    });
    ref.current.geometry.attributes.position.needsUpdate = true;
  });
  return (
    <points ref={ref}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[pos, 3]} />
        <bufferAttribute attach="attributes-color" args={[col, 3]} />
      </bufferGeometry>
      <pointsMaterial size={0.14} vertexColors toneMapped={false} />
    </points>
  );
}

function Core({ calm }: { calm: boolean }) {
  const ref = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => { if (ref.current && !calm) { ref.current.rotation.y = clock.elapsedTime * 0.4; ref.current.rotation.x = clock.elapsedTime * 0.2; } });
  return (
    <group>
      <mesh ref={ref}>
        <octahedronGeometry args={[0.9, 0]} />
        <meshStandardMaterial color="#e8f4ff" emissive="#9fd3ff" emissiveIntensity={1.6} toneMapped={false} wireframe />
      </mesh>
      <mesh><sphereGeometry args={[0.35, 24, 24]} /><meshStandardMaterial color="#ffffff" emissive="#ffffff" emissiveIntensity={2} toneMapped={false} /></mesh>
      <Html position={[0, -1.35, 0]} center distanceFactor={12} style={{ pointerEvents: 'none' }}>
        <div className="text-center whitespace-nowrap leading-tight"><div className="text-[13px] font-bold text-white">Kong gateway</div><div className="text-[11px] text-white/60">:8000, one entry point</div></div>
      </Html>
    </group>
  );
}

/** Keep the whole ring (radius ~5.5 with labels) in frame on wide and narrow canvases. */
function FitCamera() {
  const { camera, size } = useThree();
  useEffect(() => {
    const aspect = size.width / Math.max(size.height, 1);
    const halfFov = ((camera as THREE.PerspectiveCamera).fov * Math.PI) / 360;
    const needV = 6.4 / Math.tan(halfFov);
    const needH = 6.4 / (Math.tan(halfFov) * aspect);
    const d = Math.max(needV, needH) * 0.95;
    camera.position.set(0, d * 0.55, d * 0.83);
    camera.lookAt(0, -0.4, 0);
  }, [camera, size]);
  return null;
}

export function ServiceConstellation({ services, className = '' }: { services: ServiceNode[]; className?: string }) {
  const calm = useReducedMotion();
  const placed = useMemo(() => services.map((s, i) => {
    const a = (i / services.length) * Math.PI * 2 - Math.PI / 2;
    return { s, pos: new THREE.Vector3(Math.cos(a) * 4.6, Math.sin(i * 1.7) * 0.6, Math.sin(a) * 4.6) };
  }), [services]);
  const ring = useMemo(() => new THREE.EllipseCurve(0, 0, 4.6, 4.6).getPoints(128).map((p) => new THREE.Vector3(p.x, 0, p.y)), []);
  const up = services.filter((s) => s.up).length;
  return (
    <div className={className} role="img" aria-label={`Service map: ${up} of ${services.length} services up`}>
      <Canvas dpr={[1, 1.75]} camera={{ position: [0, 6.5, 10], fov: 45 }} frameloop={calm ? 'demand' : 'always'}>
        <FitCamera />
        <color attach="background" args={[NIGHT.bg]} />
        <fog attach="fog" args={[NIGHT.fog, 16, 34]} />
        <ambientLight intensity={0.6} />
        <Core calm={calm} />
        {/* Consul registry ring */}
        <Line points={ring} color="#7b5cff" lineWidth={1.5} transparent opacity={0.55} dashed dashSize={0.3} gapSize={0.15} />
        <Html position={[4.9, 0.2, 2.6]} distanceFactor={12} style={{ pointerEvents: 'none' }}>
          <div className="text-[11px] text-[#b9a8ff] whitespace-nowrap">Consul registry</div>
        </Html>
        {placed.map(({ s, pos }) => (
          <group key={s.name}>
            <Line points={[new THREE.Vector3(0, 0, 0), pos]} color={s.up ? '#2f5a6e' : '#5a1c22'} lineWidth={1} transparent opacity={0.8} />
            <Orb n={s} pos={pos} calm={calm} />
          </group>
        ))}
        <Flows points={placed.filter((p) => p.s.up).map((p) => p.pos)}
          colors={placed.filter((p) => p.s.up).map((p) => PROTO_HEX[LABEL_PROTO[p.s.protocol ?? ''] ?? 'REST'])} calm={calm} />
        <OrbitControls enablePan={false} autoRotate={!calm} autoRotateSpeed={0.5} minDistance={7} maxDistance={30} />
        <EffectComposer><Bloom intensity={1.2} luminanceThreshold={0.45} mipmapBlur /></EffectComposer>
      </Canvas>
    </div>
  );
}
