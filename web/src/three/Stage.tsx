import { Component, Suspense, type ReactNode } from 'react';

/** WebGL can be missing (old GPU, remote desktop, privacy mode): the page must still work without the scene. */
class WebGLBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

export function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch { return false; }
}

/** Night-panel frame for a lazily loaded 3D scene: same box while loading, plain note if WebGL fails. */
export function Stage({ className = '', children, note = '3D view unavailable on this device.' }: {
  className?: string; children: ReactNode; note?: string;
}) {
  const fallback = <div className={`${className} grid place-items-center text-sm text-white/60`}>{note}</div>;
  if (typeof window !== 'undefined' && !webglAvailable()) return fallback;
  return (
    <WebGLBoundary fallback={fallback}>
      <Suspense fallback={<div className={`${className} animate-pulse`} aria-hidden />}>{children}</Suspense>
    </WebGLBoundary>
  );
}
