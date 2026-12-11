import { lazy, useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { useAuth } from '../auth';
import { config } from '../config';
import { PERSONAS } from '../roles';
import { Stage } from '../three/Stage';
import type { CityHome } from '../three/WardCity';

const WardCity = lazy(() => import('../three/WardCity').then((m) => ({ default: m.WardCity })));

/* A synthetic evening on the ward: no patient data before sign-in, only a story of what the product watches. */
const NAMES = ['Amel', 'Hedi', 'Sonia', 'Karim', 'Leila', 'Nabil', 'Rim', 'Fethi', 'Ines', 'Walid', 'Olfa', 'Sami'];
const RISKS: [string, number][] = [['LOW', 1], ['LOW', 2], ['LOW_MEDIUM', 3], ['MEDIUM', 5], ['HIGH', 8]];
function seed(): CityHome[] {
  return NAMES.map((n, i) => ({ id: `demo-${i}`, label: `${n}, bed ${i + 1}`, risk: 'LOW', news2: (i % 3), alertLevel: 0 }));
}
function useStory(): CityHome[] {
  const [homes, setHomes] = useState(seed);
  const calm = useReducedMotion();
  useEffect(() => {
    if (calm) return;
    let tick = 0;
    const t = setInterval(() => {
      tick++;
      setHomes((hs) => hs.map((h, i) => {
        // one patient (Hedi) slowly deteriorates to an ambulance, then recovers; others drift
        if (i === 1) {
          const phase = tick % 12;
          const [risk, news2] = RISKS[Math.min(4, Math.floor(phase / 2))] ?? RISKS[0];
          return phase >= 10 ? { ...h, risk: 'LOW', news2: 1, alertLevel: 0 } : { ...h, risk, news2, alertLevel: phase >= 8 ? 3 : phase >= 6 ? 2 : phase >= 4 ? 1 : 0 };
        }
        if ((i + tick) % 7 === 0) {
          const [risk, news2] = RISKS[(i + tick) % 4];
          return { ...h, risk, news2, alertLevel: risk === 'MEDIUM' ? 1 : 0 };
        }
        return h;
      }));
    }, 1800);
    return () => clearInterval(t);
  }, [calm]);
  return homes;
}

export function SignIn() {
  const { signIn } = useAuth();
  const dev = config.authMode === 'dev';
  const homes = useStory();
  const calm = useReducedMotion();
  const rise = (d: number) => (calm ? {} : { initial: { opacity: 0, y: 18 }, animate: { opacity: 1, y: 0 }, transition: { delay: d, duration: 0.7, ease: [0.22, 1, 0.36, 1] as const } });

  return (
    <div className="min-h-screen grid lg:grid-cols-[1.35fr_1fr] bg-ground">
      <section className="relative bg-night text-white min-h-[62vh] lg:min-h-screen overflow-hidden">
        <div className="absolute inset-y-0 left-0 lg:left-[18%] -right-[8%]">
          <Stage className="h-full w-full bg-night" note="">
            <WardCity homes={homes} interactive={false} labels={false} distance={1.3} className="h-full w-full"
              ariaLabel="Animated illustration: homes around a hospital, one patient's warning score rises until an ambulance is sent, then recovers." />
          </Stage>
        </div>
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-night via-night/55 to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-night to-transparent" />
        <div className="relative z-10 h-full flex flex-col justify-between p-7 sm:p-10 lg:p-14 pointer-events-none">
          <motion.p {...rise(0.05)} className="text-white/70 text-sm">Hospitalisation at home, as one ward</motion.p>
          <div className="mt-auto">
            <motion.h1 {...rise(0.15)} className="text-[clamp(2.75rem,7vw,5.5rem)] font-bold leading-[0.92] tracking-tight">
              HAD<br />Connect
            </motion.h1>
            <motion.p {...rise(0.3)} className="mt-5 max-w-[38ch] text-base sm:text-lg text-white/85">
              Every house is a hospital bed. Vital signs stream in, the early-warning score rises as a beacon, and the escalation
              ladder reaches a nurse, a doctor, then an ambulance before it is too late.
            </motion.p>
            <motion.ol {...rise(0.45)} className="mt-7 flex flex-wrap gap-x-5 gap-y-2 text-sm" aria-label="Risk scale">
              {[['#2fd47a', 'Low'], ['#ffd02a', 'One parameter in red'], ['#ff7a1a', 'Medium'], ['#ff2d3d', 'High']].map(([c, l]) => (
                <li key={l} className="flex items-center gap-2"><span className="w-2.5 h-2.5 rounded-full" style={{ background: c, boxShadow: `0 0 12px ${c}` }} />{l}</li>
              ))}
            </motion.ol>
          </div>
        </div>
      </section>

      <section className="p-7 sm:p-10 lg:p-14 flex flex-col justify-center">
        <motion.div {...rise(0.25)} className="max-w-xl w-full">
          <h2 className="text-2xl font-bold">Sign in</h2>
          {dev ? (
            <p className="mt-2 text-muted">Development mode: pick a seeded user. Requests carry their identity in headers instead of a token.</p>
          ) : (
            <p className="mt-2 text-muted">You will sign in with Keycloak. Every seeded account uses the password <code className="text-ink">Passw0rd!</code></p>
          )}
          <ul className="mt-6 grid gap-2">
            {PERSONAS.map((p, i) => (
              <motion.li key={p.username} {...(calm ? {} : { initial: { opacity: 0, x: 16 }, animate: { opacity: 1, x: 0 }, transition: { delay: 0.35 + i * 0.06 } })}>
                <button onClick={() => void signIn(p.username)}
                  className="group w-full text-left rounded-lg border border-rule bg-panel px-4 py-3 flex items-baseline gap-4 transition hover:border-ink hover:-translate-y-0.5 hover:shadow-[0_10px_30px_-18px_rgba(13,27,36,.8)]">
                  <span className="font-bold w-28 shrink-0">{p.username}</span>
                  <span className="min-w-0"><span className="font-bold">{p.title}.</span> <span className="text-muted">{p.does}</span></span>
                </button>
              </motion.li>
            ))}
          </ul>
          {!dev && (
            <button onClick={() => void signIn()} className="mt-6 underline underline-offset-4">Sign in with another account</button>
          )}
        </motion.div>
      </section>
    </div>
  );
}
