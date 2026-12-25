// Registers an AI agent identity (ERC-8004) on BSC testnet without a wallet or gas. The registry, the
// sponsor (MegaFuel, a paymaster for BNB Chain) and the zero gas price are the ones the official
// bnbagent-sdk uses. Everything here goes through the rpc objects it is given, so through the mixnet.
import { decodeEventLog, encodeFunctionData, getAddress, numberToHex, parseAbi, stringToBytes } from 'viem';
import { CHAINS, checkTestnetTx } from './bnb.mjs';

export const SPONSOR = 'https://bsc-megafuel-testnet.nodereal.io';
export const REGISTRY = '0x8004A818BFB912233c491871b3d84c89A494BD9e';
const GAS = 600_000n; // the node estimated 440,000 on 2026-12-24; unused gas costs nobody anything

const abi = parseAbi([
  'function register(string agentURI) returns (uint256 agentId)',
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
]);

// The public description of the agent, kept in the identity itself instead of on a web host. Base64 and these
// fields, sorted, because bnbagent-sdk writes them that way and reads no other kind of data URI.
export function agentUri({ name, description }) {
  const file = JSON.stringify({ description, image: '', name, registrations: [], services: [], type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1' });
  return `data:application/json;base64,${btoa(String.fromCharCode(...stringToBytes(file)))}`;
}

// `account` is a viem local account. Its key stays where it is: only the signed result is returned.
// A gas price of 0 means that no node takes this transaction unless the sponsor pays for it.
export async function signRegistration({ account, uri, nonce = 0 }) {
  const call = { to: REGISTRY, value: 0n, data: encodeFunctionData({ abi, functionName: 'register', args: [uri] }) };
  const raw = await account.signTransaction({ ...call, type: 'legacy', chainId: CHAINS['bsc-testnet'].id, nonce, gas: GAS, gasPrice: 0n });
  return { ...checkTestnetTx(raw), from: account.address, call };
}

// Asks the sponsor whether it pays. A sponsor can stop at any time, so ask before every send.
export async function isSponsored(sponsor, { from, call }) {
  const answer = await sponsor.request({ method: 'pm_isSponsorable', params: [{ from, to: call.to, value: '0x0', data: call.data, gas: numberToHex(GAS) }] });
  return answer?.sponsorable === true;
}

// The id of the identity that a receipt minted for `owner`, or undefined.
export function mintedAgent(receipt, owner) {
  for (const { address, topics, data } of receipt.logs ?? []) {
    if (getAddress(address) !== getAddress(REGISTRY)) continue;
    let event;
    try { event = decodeEventLog({ abi, topics, data }); } catch { continue; } // the registry's other events
    if (/^0x0+$/.test(event.args.from) && getAddress(event.args.to) === getAddress(owner)) return event.args.tokenId.toString();
  }
  return undefined;
}
