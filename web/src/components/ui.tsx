import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { ApiError } from '../api';

export function Button({ variant = 'primary', className = '', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'quiet' | 'danger' }) {
  const v = variant === 'primary' ? 'bg-ink text-white hover:bg-[#2c3d4a]'
    : variant === 'danger' ? 'bg-risk-high text-white hover:bg-[#9e0f19]'
    : 'bg-panel text-ink border border-rule hover:bg-hover';
  return <button {...p} className={`px-3 py-1.5 rounded-sm font-bold text-sm whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed ${v} ${className}`} />;
}

export function Panel({ title, aside, children, className = '' }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`bg-panel border border-rule ${className}`}>
      {title && (
        <header className="flex items-baseline justify-between gap-3 px-4 pt-3 pb-2 border-b border-rule">
          <h2 className="font-bold text-base">{title}</h2>
          {aside && <div className="text-sm text-muted">{aside}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error as Partial<ApiError> & { message?: string };
  const status = e instanceof ApiError ? e.status : undefined;
  const hint = status === 401 ? 'Your session has expired. Sign in again.'
    : status === 403 ? 'Your role does not have access to this.'
    : status === 0 ? 'Check that the stack is running (docker compose up).'
    : undefined;
  return (
    <div role="alert" className="border-l-4 border-risk-high bg-[#fdf0f1] px-3 py-2 text-sm">
      <p className="font-bold">{e.message ?? 'Request failed'}</p>
      {hint && <p>{hint}</p>}
      {e instanceof ApiError && e.requestId && <p className="text-muted">Request ID {e.requestId}</p>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-6 text-muted">{children}</p>;
}
