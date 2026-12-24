// Node bypass guard. Arm it AFTER the mixnet tunnel is up: the gateway socket
// already exists, so from then on the process has no reason to open another one.
// Every new TCP connection, DNS query or UDP send is refused and recorded,
// except to the suffixes the Nym client needs for topology refresh. Child
// processes, worker threads and native addons would run outside these patches,
// so starting them is refused too. It is not an operating-system firewall:
// see scripts/bypass.mjs for what gets through.
import net from 'node:net';
import dns from 'node:dns';
import dgram from 'node:dgram';
import childProcess from 'node:child_process';
import workerThreads from 'node:worker_threads';
import { syncBuiltinESMExports } from 'node:module';

export function armGuard({ allowSuffixes = ['.nymtech.net'] } = {}) {
  const blocked = [];
  const allowed = [];
  const allowedIps = new Set();
  const ok = (host) => allowSuffixes.some((s) => host === s.slice(1) || host.endsWith(s));
  const record = (kind, target) => {
    blocked.push({ kind, target, at: new Date().toISOString() });
    return Object.assign(new Error(`mixlatch: blocked clearnet ${kind} to ${target}`), { code: 'EMIXLATCH' });
  };

  const connect = net.Socket.prototype.connect;
  const lookup = dns.lookup;
  const resolvers = dns.promises.lookup;
  const udpSend = dgram.Socket.prototype.send;
  const undo = [];
  const patch = (target, key, value) => {
    const original = target[key];
    undo.push(() => { target[key] = original; });
    target[key] = value;
  };
  const refuse = (kind, what) => function () { throw record(kind, what(...arguments)); };

  // dns.resolve*, reverse and both Resolver classes send their own queries,
  // without going through dns.lookup.
  for (const [target, promised] of [[dns, false], [dns.Resolver.prototype, false], [dns.promises, true], [dns.promises.Resolver.prototype, true]]) {
    for (const key of Object.getOwnPropertyNames(target).filter((k) => /^(resolve\w*|reverse|lookupService)$/.test(k))) {
      const original = target[key];
      patch(target, key, function (host, ...rest) {
        if (ok(String(host))) return original.call(this, host, ...rest);
        const err = record('dns', String(host));
        if (promised) return Promise.reject(err);
        const done = rest.at(-1);
        if (typeof done !== 'function') throw err;
        process.nextTick(done, err);
      });
    }
  }
  patch(childProcess.ChildProcess.prototype, 'spawn', refuse('child process', (o) => String(o?.file)));
  for (const key of ['spawnSync', 'execSync', 'execFileSync']) patch(childProcess, key, refuse('child process', (file) => String(file)));
  patch(workerThreads, 'Worker', class { constructor(file) { throw record('worker thread', String(file).slice(0, 80)); } });
  // replaces this process, patches and all, with another program (newer Node only)
  if (process.execve) patch(process, 'execve', refuse('child process', (file) => String(file)));
  patch(process, 'dlopen', refuse('native addon', (_, file) => String(file)));

  net.Socket.prototype.connect = function (...args) {
    // Node passes either (options, cb), ([options, cb]) or (port, host, cb).
    let a = args[0];
    if (Array.isArray(a)) a = a[0];
    const o = typeof a === 'object' && a !== null ? a : { port: a, host: typeof args[1] === 'string' ? args[1] : 'localhost' };
    const host = o.path ? o.path : String(o.host ?? 'localhost');
    if (o.path || ok(host) || allowedIps.has(host)) {
      allowed.push({ kind: 'tcp', target: host });
      return connect.apply(this, args);
    }
    const err = record('tcp', `${host}:${o.port}`);
    process.nextTick(() => this.destroy(err));
    return this;
  };
  dns.lookup = function (host, options, cb) {
    const done = typeof options === 'function' ? options : cb;
    if (!ok(host)) return process.nextTick(done, record('dns', host));
    return lookup.call(dns, host, typeof options === 'function' ? {} : options, (e, address, family) => {
      for (const x of Array.isArray(address) ? address : [{ address }]) if (x?.address) allowedIps.add(x.address);
      done(e, address, family);
    });
  };
  dns.promises.lookup = async (host, options) => {
    if (!ok(host)) throw record('dns', host);
    return resolvers.call(dns.promises, host, options);
  };
  dgram.Socket.prototype.send = function (...args) {
    const cb = args.findLast((x) => typeof x === 'function');
    const err = record('udp', 'datagram');
    if (cb) process.nextTick(cb, err);
    else throw err;
  };
  // Without this, `import { resolve4 } from 'node:dns'` keeps the unpatched function.
  syncBuiltinESMExports();

  return {
    blocked,
    allowed,
    disarm() {
      net.Socket.prototype.connect = connect;
      dns.lookup = lookup;
      dns.promises.lookup = resolvers;
      dgram.Socket.prototype.send = udpSend;
      for (const u of undo) u();
      syncBuiltinESMExports();
    },
  };
}
