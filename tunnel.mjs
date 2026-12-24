// The whole script of tunnel.html, the hidden frame that holds one mixnet tunnel. The SDK keeps
// one tunnel per page and its keys in IndexedDB under the client id. Frames that shared an id would
// be one client to the gateway, which refuses the second, so every frame gets its own.
import { openMixnet } from '../src/mixnet.mjs';
import { KEYS } from './race.mjs';

globalThis.openTunnel = async () => {
  const clientId = `mixlatch-${crypto.randomUUID()}`;
  // held as long as this frame lives: it tells other tabs that these keys are in use
  await new Promise((held) => { navigator.locks.request(KEYS + clientId, () => { held(); return new Promise(() => {}); }); });
  return openMixnet({ clientId });
};
