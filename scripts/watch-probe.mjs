// Preload for a recorded `watch` run. Logs every TCP connection the process opens
// and, once per run, cuts the gateway connection to show the recovery.
//   DROP_AFTER_S=600 DROP_MARK=/tmp/dropped node --import ./scripts/watch-probe.mjs bin/mixlatch.mjs watch bsc-testnet <address>
import diagnostics from 'node:diagnostics_channel';
import { existsSync, writeFileSync } from 'node:fs';

const gateways = new Set();
const note = (s) => process.stderr.write(`[probe] ${new Date().toISOString()} ${s}\n`);
diagnostics.subscribe('net.client.socket', ({ socket }) => {
  socket.once('connect', () => {
    const host = socket._host ?? socket.remoteAddress;
    note(`pid ${process.pid} TCP connection to ${host}:${socket.remotePort}`);
    if (!host.endsWith('nymtech.net')) gateways.add(socket);
  });
});
const { DROP_AFTER_S, DROP_MARK } = process.env;
if (DROP_AFTER_S && process.env.MIXLATCH_WORKER) {
  setTimeout(() => {
    if (existsSync(DROP_MARK)) return;
    writeFileSync(DROP_MARK, '');
    note(`pid ${process.pid} cutting ${gateways.size} gateway connection(s) on purpose`);
    for (const socket of gateways) socket.destroy();
  }, Number(DROP_AFTER_S) * 1000).unref();
}
