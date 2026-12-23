// The numbers quoted for a recorded watch run, computed from its log.
//   node scripts/watch-summary.mjs [docs/watch-run.txt]
import { readFileSync } from 'node:fs';

const log = readFileSync(process.argv[2] ?? 'docs/watch-run.txt', 'utf8').split('\n');
const ok = log.map((l) => l.match(/ (\S+Z) poll \d+: ok, block \d+ \((\d+) ms/)).filter(Boolean);
const ms = ok.map((m) => Number(m[2])).sort((a, b) => a - b);
const half = ms.length >> 1;
const count = (re) => log.filter((l) => re.test(l)).length;
const times = log.map((l) => l.match(/^\[(?:mixguard|probe)\] (\S+Z)/)?.[1]).filter(Boolean);
console.log(JSON.stringify({
  minutes: Math.round((Date.parse(times.at(-1)) - Date.parse(times[0])) / 60_000),
  pollsOk: ms.length,
  pollsFailed: count(/ poll \d+: failed/),
  tunnelsOpened: count(/ opening mixnet tunnel/),
  medianMs: ms.length % 2 ? ms[half] : Math.round((ms[half - 1] + ms[half]) / 2),
  slowestMs: ms.at(-1),
  failedAttempts: count(/ via mixnet [^ ]+: (?!ok)/),
  // every TCP connection logged by scripts/watch-probe.mjs, apart from the Nym API and gateways (port 9001)
  otherConnections: log.filter((l) => / TCP connection to /.test(l) && !/to validator\.nymtech\.net:443$|:900[01]$/.test(l)).length,
  blockedAttempts: Math.max(0, ...log.map((l) => Number(l.match(/clearnet attempts blocked: (\d+)/)?.[1] ?? 0))),
}, null, 2));
