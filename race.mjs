// Asks through one mixnet tunnel and, while there is no answer, through more of them side by side,
// each in its own hidden frame. The first one that brings back an answer stays, the others are closed. Nothing here can reach an RPC host directly.
import { MixRouteError, withTimeout } from '../src/transport.mjs';

export const LANES = 3; // tunnels at the same time, at most
// How long to wait before opening another one next to those that are still trying. Three from the
// start slowed each other down: 54 to 82 s in four local visits, against 19 to 34 s with one tunnel.
export const NEXT_MS = 20_000;
export const MAX_TUNNELS = 6; // new ones per race
const OPEN_MS = 75_000; // tunnels that open took 8 to 52 s in our runs; one that will not can take minutes to say so
export const KEYS = 'wasm-client-storage-'; // the SDK's IndexedDB name is this plus the client id

// Removes the keys of tunnels that are gone. A live tunnel, in any tab, holds a lock of the same name.
export async function sweep() {
  for (const { name } of await indexedDB.databases?.() ?? []) {
    if (!name.startsWith(`${KEYS}mixlatch-`)) continue;
    await navigator.locks.request(name, { ifAvailable: true }, (free) => { if (free) indexedDB.deleteDatabase(name); });
  }
}

let opened = 0; // names the tunnels in the log
function openLane(turn) {
  const n = ++opened;
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.title = `Mixnet tunnel ${n}`;
  frame.src = 'tunnel.html';
  const loaded = new Promise((ok) => { frame.onload = ok; });
  document.body.append(frame);
  const open = async () => {
    await loaded;
    if (!frame.contentWindow?.openTunnel) throw new Error('the tunnel script did not load');
    return frame.contentWindow.openTunnel();
  };
  return {
    n,
    turn, // its place in the race, which decides the RPC node it asks
    opened: withTimeout(open(), OPEN_MS, `did not open within ${OPEN_MS / 1000} s`),
    close() { this.closed = true; frame.remove(); sweep().catch(() => {}); }, // removing the frame ends its worker and its gateway connection
  };
}

// ask(lane) puts the question through one tunnel; every tunnel gets the same one. `live`, a tunnel
// kept from an earlier race, is asked first and gets company like a new one. A tunnel that does
// not open, or whose ask rejects, is dropped, not asked again, and the next one starts at once in
// its place, up to MAX_TUNNELS in all. Resolves with the winner, which stays open, and what its ask returned.
// `progress({ started, running, max })`, if given, is called whenever a tunnel starts, so the page
// can say how far through the wait it is.
export function race({ ask, log, live, progress }) {
  return new Promise((resolve, reject) => {
    const running = new Set();
    let left = MAX_TUNNELS;
    let won = false;
    let last;
    let timer;
    const report = () => progress?.({ started: MAX_TUNNELS - left, running: running.size, max: MAX_TUNNELS });
    const start = () => {
      if (!left || !navigator.onLine) {
        if (running.size) return;
        clearInterval(timer);
        reject(new MixRouteError(navigator.onLine ? `no mixnet tunnel gave an answer (last one: ${last ?? 'none left to try'})` : 'this browser is offline', []));
        return;
      }
      left--;
      const lane = openLane(MAX_TUNNELS - left);
      log(`tunnel ${lane.n}: opening`);
      enter(lane, lane.opened.then((net) => {
        if (won) return undefined;
        log(`tunnel ${lane.n}: open`);
        lane.net = net;
        return ask(lane);
      }));
      report();
    };
    const enter = (lane, asked) => {
      running.add(lane);
      asked.then((value) => {
        if (won) return;
        won = true;
        clearInterval(timer);
        running.delete(lane);
        log(`tunnel ${lane.n}: answered first${running.size ? `, closing ${running.size} other${running.size > 1 ? 's' : ''}` : ''}`);
        for (const other of running) other.close();
        resolve({ lane, value });
      }, (e) => {
        if (won) return;
        last = String(e?.message ?? e);
        log(`tunnel ${lane.n}: dropped, ${last}`);
        running.delete(lane);
        lane.close();
        start();
      });
    };
    timer = setInterval(() => { if (running.size < LANES) start(); }, NEXT_MS);
    if (live) { enter(live, ask(live)); report(); } else start();
  });
}
