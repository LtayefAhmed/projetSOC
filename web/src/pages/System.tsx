import { lazy } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Stage } from '../three/Stage';
import { apiFetch } from '../api';
import { config } from '../config';
import { ErrorNote, Panel } from '../components/ui';

type Health = { service: string; status: string; protocol: string | null; instances: number };
const ROLE: Record<string, string> = {
  'cnam-soap': 'CNAM coverage and prior authorisation', 'care-portal': 'Patients, visits, medication, interventions',
  'ward-command': 'Virtual ward command center', telemetry: 'Device streams, NEWS2 and alerts',
  orchestrator: 'Admission and escalation workflows', 'device-simulator': 'Simulated home devices',
};

const ServiceConstellation = lazy(() => import('../three/ServiceConstellation').then((m) => ({ default: m.ServiceConstellation })));

export default function System() {
  const h = useQuery({ queryKey: ['health'], queryFn: () => apiFetch<Health[]>('/api/v1/system/health'), refetchInterval: 5000 });
  const links: [string, string][] = [
    ['Consul service registry', 'http://localhost:8500/ui/'],
    ['Keycloak administration', 'http://localhost:8081/admin/master/console/#/had-connect'],
    ['Care portal API (OpenAPI)', `${config.apiUrl}/api/v1/docs`],
    ['CNAM WSDL', `${config.apiUrl}/soap/cnam.wsdl`],
  ];
  const nodes = (h.data ?? []).map((s) => ({ name: s.service, protocol: s.protocol, up: s.status === 'UP', instances: s.instances }));
  const down = nodes.filter((n) => !n.up).length;
  return (
    <div className="space-y-4">
    {nodes.length > 0 && (
      <section className="relative rounded-xl overflow-hidden bg-night text-white" aria-labelledby="constellation-title">
        <Stage className="h-[320px] sm:h-[420px] w-full bg-night">
          <ServiceConstellation services={nodes} className="h-[320px] sm:h-[420px] w-full" />
        </Stage>
        <div className="pointer-events-none absolute top-0 inset-x-0 p-4 sm:p-5 bg-gradient-to-b from-night/90 to-transparent">
          <h2 id="constellation-title" className="text-lg sm:text-xl font-bold">Every call goes through one gateway</h2>
          <p className="text-sm text-white/70">
            {down ? `${down} of ${nodes.length} services down` : `All ${nodes.length} services up`}, found through Consul. Packets are coloured by protocol.
          </p>
        </div>
      </section>
    )}
    <div className="grid lg:grid-cols-[1fr_20rem] gap-4 items-start">
      <Panel title="Services" aside="From Consul health checks, refreshed every 5 seconds">
        {h.error && <div className="p-4"><ErrorNote error={h.error} /></div>}
        <table className="w-full text-left">
          <thead className="text-sm text-muted"><tr><th className="px-4 py-2 font-normal">Service</th><th className="font-normal">Protocol</th><th className="font-normal">Instances</th><th className="font-normal pr-4">Status</th></tr></thead>
          <tbody className="divide-y divide-rule">
            {(h.data ?? []).map((s) => (
              <tr key={s.service}>
                <td className="px-4 py-2"><span className="font-bold">{s.service}</span><span className="block text-sm text-muted">{ROLE[s.service]}</span></td>
                <td>{s.protocol ? s.protocol.toUpperCase().replace('GRAPHQL', 'GraphQL').replace('GRPC', 'gRPC') : '–'}</td>
                <td className="num text-lg">{s.instances}</td>
                <td className="pr-4"><span className={`inline-flex items-center gap-2 font-bold ${s.status === 'UP' ? '' : 'text-risk-high'}`}>
                  <span className={`w-2.5 h-2.5 rounded-full ${s.status === 'UP' ? 'bg-risk-low' : 'bg-risk-high'}`} />{s.status === 'UP' ? 'Up' : s.status === 'DOWN' ? 'Down' : 'Unknown'}
                </span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
      <Panel title="Consoles and contracts">
        <ul className="p-4 space-y-2">
          {links.map(([l, u]) => <li key={u}><a href={u} target="_blank" rel="noreferrer" className="underline underline-offset-4">{l}</a></li>)}
        </ul>
      </Panel>
    </div>
    </div>
  );
}
