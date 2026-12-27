// What a visitor is told before pressing anything: what is hidden and what is not, which button
// writes, and in which order. The buttons come before the long explanations so they are on the
// first screen of a phone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const at = (text) => {
  const i = page.indexOf(text);
  assert.notEqual(i, -1, `page says: ${text}`);
  return i;
};

test('the boundary is stated at the top, before the buttons', () => {
  assert.ok(at('Only your network address is hidden') < at('id="go"'));
  assert.match(page, /The address you ask about, and any transaction, are still visible to the RPC node and on chain/);
});

test('the buttons come before the explanations, and both lists are in the same order', () => {
  assert.ok(at('id="ip"') < at('What each button does'), 'buttons first, explanations after');
  const buttons = [...page.matchAll(/<button id="(?:go|agent|leak|ip)"[^>]*>([^<]+)<\/button>/g)].map((m) => m[1]);
  const explained = [...page.matchAll(/<li><b>([^<]+)<\/b>/g)].map((m) => m[1]);
  assert.deepEqual(explained, buttons);
});

test('the prefilled burn address is explained', () => {
  assert.match(page, /0x…dEaD is a public burn address that nobody is known to hold the key to/);
});

test('the results grid stays hidden after the wallet or network changes', () => {
  assert.match(page, /<dl id="result" hidden>/);
  assert.ok(/dl\[hidden\]\s*\{\s*display:\s*none\b/.test(page), 'the grid must respect the hidden attribute');
});

test('registering is marked as the one write, with its consequences, next to the buttons', () => {
  const note = at('Register a test agent is the only one of these four that writes');
  assert.ok(at('id="agent"') < note && note < at('id="status"'), 'the warning sits with the buttons');
  for (const phrase of ['throwaway key', 'signs with it', 'real BSC testnet transaction', 'sponsor pays the gas', 'public on chain and cannot be undone or removed', 'other three buttons only read']) {
    assert.ok(page.includes(phrase), phrase);
  }
  assert.match(page, /#agent\{[^}]*border-style:dashed/, 'and it does not look like the read buttons');
});

test('the tunnel script size and the recording are signposted', () => {
  assert.match(page, /first check also downloads the tunnel script \(about 18 MB\)/);
  assert.match(page, /#recording a\{font-weight:700\}/);
  assert.match(page, /video\{[^}]*aspect-ratio:16\/11\.5/, 'room under the picture for the player controls, off the captions');
});
