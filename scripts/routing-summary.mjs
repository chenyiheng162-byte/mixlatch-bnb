// Turns docs/measurements.json (written by `npm run report`) into a Markdown summary and
// exits 1 unless the run really showed the routing: a different source IP through the mixnet,
// every deliberate bypass attempt refused, and at least three flows answered through it.
import { readFileSync } from 'node:fs';

const d = JSON.parse(readFileSync(process.argv[2] ?? 'docs/measurements.json'));
const median = (a) => { const s = a.filter((x) => x.ok).map((x) => x.ms).sort((x, y) => x - y); const m = s.length >> 1; return !s.length ? '-' : s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
const flows = Object.entries(d.flows);
const answered = flows.filter(([, f]) => f.mix.some((x) => x.ok)).length;
const problems = [
  !d.mixIp && 'the IP echo never answered through the mixnet',
  d.sameIp === true && 'the source IP was the same with and without the mixnet',
  (!d.bypass.length || d.bypass.some((b) => !b.blocked)) && 'a deliberate bypass attempt was not refused',
  answered < 3 && `only ${answered} flow(s) answered through the mixnet`,
].filter(Boolean);

console.log([
  `## Routing check, ${d.at}`,
  '',
  `Source IP seen by api.ipify.org: direct ${d.clearIp}; through the mixnet ${d.mixIp ?? '(no answer)'}. Tunnel setup ${d.setupMs} ms.`,
  '',
  '| Flow | Direct median ms | Mixnet median ms (all requests) | Mixnet answered |',
  '|---|---|---|---|',
  ...flows.map(([name, f]) => `| ${name} | ${median(f.clear)} | ${median(f.mix)} | ${f.mix.filter((x) => x.ok).length}/${f.mix.length} |`),
  '',
  `Bypass attempts with the tunnel up: ${d.bypass.map((b) => `${b.label} ${b.blocked ? 'refused' : 'NOT REFUSED'}`).join(', ')}.`,
  '',
  'TCP connections by phase (main thread): ' + Object.entries(d.sockets ?? {}).map(([k, n]) => `${k} x${n}`).join(', '),
  '',
  problems.length ? `FAILED: ${problems.join('; ')}.` : 'PASSED.',
].join('\n'));
process.exit(problems.length ? 1 : 0);
