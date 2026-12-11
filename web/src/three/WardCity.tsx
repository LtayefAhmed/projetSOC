import { useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, type ThreeEvent } from '@react-three/fiber';
import { Html, Line, OrbitControls } from '@react-three/drei';
import { Bloom, EffectComposer, Vignette } from '@react-three/postprocessing';
import * as THREE from 'three';
import { NIGHT, RISK_HEX, hash01, useReducedMotion } from './env';

export type CityHome = {
  id: string;
  label: string;          // e.g. "Mohamed B., bed 1"
  risk: string;           // LOW | LOW_MEDIUM | MEDIUM | HIGH | UNKNOWN
  news2: number | null;
  alertLevel: number;     // 0 none, 1..3 open escalation level
};

type Placed = CityHome & { pos: THREE.Vector3; angle: number };

function layout(homes: CityHome[]): Placed[] {
  const n = Math.max(homes.length, 1);
  return homes.map((h, i) => {
    const angle = (i / n) * Math.PI * 2 + hash01(h.id) * 0.5;
    const r = 5.2 + hash01(`${h.id}r`) * 2.6 + (i % 2) * 0.9;
    return { ...h, angle, pos: new THREE.Vector3(Math.cos(angle) * r, 0, Math.sin(angle) * r) };
  });
}

/* ---------------------------------------------------------------- hospital */
function Hospital({ calm }: { calm: boolean }) {
  const cross = useRef<THREE.MeshStandardMaterial>(null);
  useFrame(({ clock }) => {
    if (cross.current && !calm) cross.current.emissiveIntensity = 2.2 + Math.sin(clock.elapsedTime * 2) * 0.6;
  });
  return (
    <group>
      <mesh position={[0, 1.4, 0]} castShadow>
        <boxGeometry args={[2.2, 2.8, 2.2]} />
        <meshStandardMaterial color={NIGHT.building} roughness={0.6} metalness={0.2} />
      </mesh>
      <mesh position={[0, 3.05, 0]}>
        <boxGeometry args={[1.4, 0.5, 1.4]} />
        <meshStandardMaterial color="#24404f" />
      </mesh>
      {/* window bands */}
      {[0.7, 1.4, 2.1].map((y) => (
        <mesh key={y} position={[0, y, 1.105]}>
          <planeGeometry args={[1.8, 0.18]} />
          <meshStandardMaterial color={NIGHT.glass} emissive={NIGHT.glass} emissiveIntensity={0.9} />
        </mesh>
      ))}
      <group position={[0, 3.8, 0]}>
        <mesh><boxGeometry args={[0.9, 0.26, 0.26]} /><meshStandardMaterial ref={cross} color="#ffffff" emissive="#ff3344" emissiveIntensity={2.4} /></mesh>
        <mesh><boxGeometry args={[0.26, 0.9, 0.26]} /><meshStandardMaterial color="#ffffff" emissive="#ff3344" emissiveIntensity={2.4} /></mesh>
      </group>
    </group>
  );
}

/* ---------------------------------------------------------------- one home */
function Home({ h, selected, hovered, onPick, onHover, calm, labels }: {
  h: Placed; selected: boolean; hovered: boolean; calm: boolean; labels: boolean;
  onPick: (id: string) => void; onHover: (id: string | null) => void;
}) {
  const color = RISK_HEX[h.risk] ?? RISK_HEX.UNKNOWN;
  const beacon = useRef<THREE.Mesh>(null);
  const beaconMat = useRef<THREE.MeshStandardMaterial>(null);
  const ripple = useRef<THREE.Mesh>(null);
  const rippleMat = useRef<THREE.MeshBasicMaterial>(null);
  const height = 0.35 + Math.min(h.news2 ?? 0, 14) * 0.28;
  const face = -h.angle + Math.PI / 2;
  const phase = hash01(h.id) * 6;

  useFrame(({ clock }, dt) => {
    const t = clock.elapsedTime + phase;
    if (beacon.current) {
      // ease the column towards the current score
      const cur = beacon.current.scale.y;
      beacon.current.scale.y = cur + (height - cur) * Math.min(1, dt * 3);
      beacon.current.position.y = 1.25 + beacon.current.scale.y / 2;
    }
    if (beaconMat.current) {
      const beat = h.risk === 'HIGH' ? 1.6 : h.risk === 'MEDIUM' ? 1.1 : 0.8; // faster heart for sicker patients
      beaconMat.current.emissiveIntensity = calm ? 1.4 : 1.2 + Math.max(0, Math.sin(t * Math.PI * beat)) ** 6 * 2.2;
    }
    if (ripple.current && rippleMat.current) {
      const p = calm ? 0.5 : (t * 0.6) % 1;
      ripple.current.scale.setScalar(0.6 + p * 3.2);
      rippleMat.current.opacity = h.alertLevel > 0 ? (1 - p) * 0.75 : 0;
    }
  });

  const over = (e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); onHover(h.id); document.body.style.cursor = 'pointer'; };
  const out = () => { onHover(null); document.body.style.cursor = ''; };

  return (
    <group position={h.pos} rotation={[0, face, 0]}>
      {/* plot */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 0]}>
        <circleGeometry args={[1.05, 40]} />
        <meshStandardMaterial color={selected ? '#2a4a5c' : '#14303d'} />
      </mesh>
      <mesh ref={ripple} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]}>
        <ringGeometry args={[0.92, 1, 48]} />
        <meshBasicMaterial ref={rippleMat} color={color} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      {/* house: body + roof */}
      <group onClick={(e) => { e.stopPropagation(); onPick(h.id); }} onPointerOver={over} onPointerOut={out}
        scale={hovered || selected ? 1.12 : 1}>
        <mesh position={[0, 0.4, 0]} castShadow>
          <boxGeometry args={[0.95, 0.8, 0.8]} />
          <meshStandardMaterial color="#d9e4e8" roughness={0.8} />
        </mesh>
        <mesh position={[0, 1.0, 0]} rotation={[0, Math.PI / 4, 0]} castShadow>
          <coneGeometry args={[0.78, 0.5, 4]} />
          <meshStandardMaterial color={NIGHT.building} roughness={0.7} />
        </mesh>
        <mesh position={[0.2, 0.42, 0.401]}>
          <planeGeometry args={[0.26, 0.24]} />
          <meshStandardMaterial color="#ffd89a" emissive="#ffb547" emissiveIntensity={1.3} />
        </mesh>
      </group>
      {/* NEWS2 beacon */}
      <mesh ref={beacon} position={[0, 1.6, 0]} scale={[1, 0.4, 1]}>
        <cylinderGeometry args={[0.09, 0.09, 1, 16]} />
        <meshStandardMaterial ref={beaconMat} color={color} emissive={color} emissiveIntensity={1.4} toneMapped={false} />
      </mesh>
      {labels && (hovered || selected || h.alertLevel > 0) && (
        <Html position={[0, 1.6 + height + 0.35, 0]} center distanceFactor={11} zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
          <div className="whitespace-nowrap rounded-sm bg-[#0d1b24]/85 px-2 py-1 text-[13px] leading-tight text-white ring-1 ring-white/15">
            <span className="num mr-1.5 text-base font-bold" style={{ color }}>{h.news2 ?? '–'}</span>{h.label}
            {h.alertLevel > 0 && <span className="ml-1.5 text-white/70">L{h.alertLevel}</span>}
          </div>
        </Html>
      )}
    </group>
  );
}

/* ------------------------------------------- telemetry arcs and ambulance */
function curveFor(p: THREE.Vector3) {
  const mid = p.clone().multiplyScalar(0.5).setY(2.6 + p.length() * 0.12);
  return new THREE.QuadraticBezierCurve3(new THREE.Vector3(p.x, 1.2, p.z), mid, new THREE.Vector3(0, 2.6, 0));
}

function Streams({ homes, calm }: { homes: Placed[]; calm: boolean }) {
  const PER = 3;
  const curves = useMemo(() => homes.map((h) => curveFor(h.pos)), [homes]);
  const pts = useRef<THREE.Points>(null);
  const positions = useMemo(() => new Float32Array(homes.length * PER * 3), [homes.length]);
  const colors = useMemo(() => {
    const c = new Float32Array(homes.length * PER * 3);
    homes.forEach((h, i) => {
      const col = new THREE.Color(RISK_HEX[h.risk] ?? RISK_HEX.UNKNOWN).lerp(new THREE.Color('#9fd3ff'), 0.45);
      for (let k = 0; k < PER; k++) col.toArray(c, (i * PER + k) * 3);
    });
    return c;
  }, [homes]);
  useFrame(({ clock }) => {
    if (!pts.current) return;
    const t = calm ? 0.33 : clock.elapsedTime;
    const v = new THREE.Vector3();
    curves.forEach((cv, i) => {
      for (let k = 0; k < PER; k++) {
        cv.getPoint(((t * 0.35 + k / PER + hash01(String(i)) ) % 1), v);
        v.toArray(positions, (i * PER + k) * 3);
      }
    });
    pts.current.geometry.attributes.position.needsUpdate = true;
  });
  return (
    <group>
      {curves.map((cv, i) => (
        <Line key={i} points={cv.getPoints(40)} color="#3d6e85" lineWidth={1} transparent opacity={0.45} />
      ))}
      <points ref={pts}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[positions, 3]} />
          <bufferAttribute attach="attributes-color" args={[colors, 3]} />
        </bufferGeometry>
        <pointsMaterial size={0.16} vertexColors transparent opacity={0.95} toneMapped={false} sizeAttenuation />
      </points>
    </group>
  );
}

function Ambulance({ to, calm }: { to: THREE.Vector3; calm: boolean }) {
  const ref = useRef<THREE.Group>(null);
  const light = useRef<THREE.MeshStandardMaterial>(null);
  const road = useMemo(() => {
    const out = to.clone().setY(0.25);
    const side = new THREE.Vector3(-to.z, 0, to.x).normalize().multiplyScalar(1.6);
    return new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0.25, 0).add(to.clone().normalize().multiplyScalar(1.6)), to.clone().multiplyScalar(0.5).add(side).setY(0.25), out.sub(to.clone().normalize().multiplyScalar(1.1))]);
  }, [to]);
  useFrame(({ clock }) => {
    const t = calm ? 0.6 : (clock.elapsedTime * 0.18) % 1;
    const p = road.getPoint(t), q = road.getPoint(Math.min(t + 0.01, 1));
    ref.current?.position.copy(p);
    ref.current?.lookAt(q);
    if (light.current) light.current.emissive.set(Math.floor(clock.elapsedTime * 6) % 2 ? '#ff2d3d' : '#3d7bff');
  });
  return (
    <group>
      <Line points={road.getPoints(48)} color="#ff6b75" lineWidth={2} dashed dashSize={0.25} gapSize={0.18} transparent opacity={0.8} />
      <group ref={ref}>
        <mesh><boxGeometry args={[0.32, 0.26, 0.6]} /><meshStandardMaterial color="#ffffff" emissive="#ffffff" emissiveIntensity={0.4} /></mesh>
        <mesh position={[0, 0.2, 0]}><boxGeometry args={[0.18, 0.08, 0.12]} /><meshStandardMaterial ref={light} color="#ffffff" emissive="#ff2d3d" emissiveIntensity={4} toneMapped={false} /></mesh>
      </group>
    </group>
  );
}

function Ground() {
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <circleGeometry args={[14, 96]} />
        <meshStandardMaterial color={NIGHT.ground} roughness={1} />
      </mesh>
      <gridHelper args={[28, 28, NIGHT.line, NIGHT.line]} position={[0, 0.005, 0]} />
      {[4, 7.5, 11].map((r) => (
        <mesh key={r} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.008, 0]}>
          <ringGeometry args={[r - 0.02, r + 0.02, 128]} />
          <meshBasicMaterial color="#24485a" transparent opacity={0.6} />
        </mesh>
      ))}
    </group>
  );
}

/* ------------------------------------------------------------------ scene */
export function WardCity({ homes, selectedId, onSelect, interactive = true, labels = true, distance = 1, className = '', ariaLabel }: {
  homes: CityHome[]; selectedId?: string | null; onSelect?: (id: string) => void;
  interactive?: boolean; labels?: boolean; distance?: number; className?: string; ariaLabel: string;
}) {
  const calm = useReducedMotion();
  const placed = useMemo(() => layout(homes), [homes]);
  const [hover, setHover] = useState<string | null>(null);
  const ambulances = placed.filter((h) => h.alertLevel >= 3);

  return (
    <div className={`relative ${className}`} role="img" aria-label={ariaLabel}>
      <Canvas shadows dpr={[1, 1.75]} camera={{ position: [11 * distance, 10 * distance, 13 * distance], fov: 42 }} frameloop={calm ? 'demand' : 'always'}
        gl={{ antialias: true, powerPreference: 'high-performance' }}>
        <color attach="background" args={[NIGHT.bg]} />
        <fog attach="fog" args={[NIGHT.fog, 18, 40]} />
        <ambientLight intensity={0.35} />
        <hemisphereLight args={['#9fd3ff', '#0d1b24', 0.45]} />
        <directionalLight position={[8, 14, 6]} intensity={0.9} castShadow shadow-mapSize={[1024, 1024]} />
        <pointLight position={[0, 4.2, 0]} color="#ff3344" intensity={6} distance={9} />
        <Ground />
        <Hospital calm={calm} />
        <Streams homes={placed} calm={calm} />
        {placed.map((h) => (
          <Home key={h.id} h={h} calm={calm} labels={labels} selected={selectedId === h.id} hovered={hover === h.id}
            onHover={interactive ? setHover : () => undefined} onPick={(id) => interactive && onSelect?.(id)} />
        ))}
        {ambulances.map((h) => <Ambulance key={`amb-${h.id}`} to={h.pos} calm={calm} />)}
        <OrbitControls enablePan={false} enableZoom={interactive} enableRotate={interactive} autoRotate={!calm} autoRotateSpeed={0.35}
          minPolarAngle={0.5} maxPolarAngle={1.25} minDistance={10} maxDistance={Math.max(26, 21 * distance)} />
        <EffectComposer>
          <Bloom intensity={1.1} luminanceThreshold={0.55} luminanceSmoothing={0.2} mipmapBlur />
          <Vignette offset={0.25} darkness={0.7} />
        </EffectComposer>
      </Canvas>
    </div>
  );
}
