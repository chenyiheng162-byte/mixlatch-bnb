import { setupMixTunnel, mixFetch, disconnectMixTunnel } from '@nymproject/mix-fetch';

export async function openMixnet(opts = {}) {
  await setupMixTunnel({ connectTimeoutMs: 90_000, dnsTimeoutMs: 60_000, ...opts });
  return { fetch: mixFetch, close: disconnectMixTunnel };
}
