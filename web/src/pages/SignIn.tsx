import { useAuth } from '../auth';
import { config } from '../config';
import { PERSONAS } from '../roles';

export function SignIn() {
  const { signIn } = useAuth();
  const dev = config.authMode === 'dev';
  return (
    <div className="min-h-screen grid md:grid-cols-[1fr_1.1fr]">
      <div className="bg-ink text-white p-10 flex flex-col justify-between">
        <div>
          <p className="text-white/70">Hospitalisation at home</p>
          <h1 className="text-5xl font-bold tracking-tight mt-2">HAD Connect</h1>
          <p className="mt-6 max-w-[34ch] text-lg text-white/85">
            One virtual ward for patients recovering at home: live vital signs, early-warning scores and an escalation ladder that
            reaches the right person in time.
          </p>
        </div>
        <ol className="mt-10 space-y-2 text-sm" aria-label="Risk scale">
          {[['bg-risk-low', 'Low'], ['bg-risk-lowmed', 'One parameter in red'], ['bg-risk-med', 'Medium'], ['bg-risk-high', 'High']].map(([c, l]) => (
            <li key={l} className="flex items-center gap-3"><span className={`w-8 h-3 ${c}`} />{l}</li>
          ))}
        </ol>
      </div>
      <div className="p-10 flex flex-col justify-center max-w-xl">
        <h2 className="text-2xl font-bold">Sign in</h2>
        {dev ? (
          <p className="mt-2 text-muted">Development mode: pick a seeded user. Requests carry their identity in headers instead of a token.</p>
        ) : (
          <p className="mt-2 text-muted">You will sign in with Keycloak. Every seeded account uses the password <code className="text-ink">Passw0rd!</code></p>
        )}
        <ul className="mt-6 divide-y divide-rule border-y border-rule">
          {PERSONAS.map((p) => (
            <li key={p.username}>
              <button onClick={() => void signIn(p.username)} className="w-full text-left py-3 px-2 hover:bg-panel flex items-baseline gap-4">
                <span className="font-bold w-32 shrink-0">{p.username}</span>
                <span><span className="font-bold">{p.title}.</span> <span className="text-muted">{p.does}</span></span>
              </button>
            </li>
          ))}
        </ul>
        {!dev && (
          <button onClick={() => void signIn()} className="mt-6 self-start underline underline-offset-4">Sign in with another account</button>
        )}
      </div>
    </div>
  );
}
