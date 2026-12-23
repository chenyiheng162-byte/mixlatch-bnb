// Node bypass guard. Arm it AFTER the mixnet tunnel is up: the gateway socket
// already exists, so from then on the process has no reason to open another one.
// Every new TCP connection, DNS lookup or UDP send is refused and recorded,
// except to the suffixes the Nym client needs for topology refresh.
import net from 'node:net';
import dns from 'node:dns';
import dgram from 'node:dgram';

export function armGuard({ allowSuffixes = ['.nymtech.net'] } = {}) {
  const blocked = [];
  const allowed = [];
  const allowedIps = new Set();
  const ok = (host) => allowSuffixes.some((s) => host === s.slice(1) || host.endsWith(s));
  const record = (kind, target) => {
    blocked.push({ kind, target, at: new Date().toISOString() });
    return Object.assign(new Error(`mixguard: blocked clearnet ${kind} to ${target}`), { code: 'EMIXGUARD' });
  };

  const connect = net.Socket.prototype.connect;
  const lookup = dns.lookup;
  const resolvers = dns.promises.lookup;
  const udpSend = dgram.Socket.prototype.send;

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

  return {
    blocked,
    allowed,
    disarm() {
      net.Socket.prototype.connect = connect;
      dns.lookup = lookup;
      dns.promises.lookup = resolvers;
      dgram.Socket.prototype.send = udpSend;
    },
  };
}
