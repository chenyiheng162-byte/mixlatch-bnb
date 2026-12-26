import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (f) => readFileSync(new URL(f, root), 'utf8');
const own = /^https:\/\/github\.com\/chenyiheng162-byte\/mixlatch-bnb\/(?:blob|tree)\/main\//;

// GitHub's heading anchors: lower case, punctuation dropped, spaces to hyphens.
const anchors = (md) => new Set(md.replace(/^```.*?^```/gms, '').split('\n').filter((l) => /^#{1,6} /.test(l))
  .map((l) => l.replace(/^#+ /, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim().toLowerCase().replace(/[^\p{L}\p{N}_\- ]/gu, '').replace(/ /g, '-')));

test('links from the page and the documents into this repository point at a file and heading that exist', () => {
  for (const file of ['web/index.html', 'README.md', 'docs/JUDGES.md', 'docs/ROUTING_REPORT.md']) {
    for (const [, md, href] of read(file).matchAll(/\]\(([^)\s]+)\)|href="([^"]+)"/g)) {
      const link = md ?? href;
      const absolute = own.test(link);
      // Other sites are not checked here. Neither are the page's relative links: they are inside web/.
      if (!absolute && (/^[a-z]+:/.test(link) || file.endsWith('.html'))) continue;
      const [path, anchor] = link.replace(own, '').split('#');
      const target = absolute ? new URL(path, root) : new URL(path || file.split('/').pop(), new URL(file, root));
      assert.ok(existsSync(target), `${file}: ${link} has no file`);
      if (anchor && target.pathname.endsWith('.md')) assert.ok(anchors(readFileSync(target, 'utf8')).has(anchor), `${file}: ${link} has no heading`);
    }
  }
});
