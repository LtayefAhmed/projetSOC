import { useEffect, useState } from 'react';

/** Risk palette shared by the 2D board and the 3D scenes (same hues, emissive-friendly). */
export const RISK_HEX: Record<string, string> = {
  HIGH: '#ff2d3d', MEDIUM: '#ff7a1a', LOW_MEDIUM: '#ffd02a', LOW: '#2fd47a', UNKNOWN: '#8a9aa5',
};
export const PROTO_HEX: Record<string, string> = { SOAP: '#f0a52b', REST: '#4b9bff', GraphQL: '#ff4fa3', gRPC: '#3ddc84' };
export const NIGHT = { bg: '#0d1b24', fog: '#0d1b24', ground: '#10222d', line: '#1d3a48', building: '#1c3240', glass: '#9fd3ff' };

export function useReducedMotion(): boolean {
  const q = '(prefers-reduced-motion: reduce)';
  const [r, setR] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setR(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return r;
}

/** Deterministic 0..1 from a string (stable layout across renders and reloads). */
export function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10000) / 10000;
}
