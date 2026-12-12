import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { catalog, canonicalOrigin } from './assets.mjs';
import { mediaUrl } from './audio-version.mjs';

const origin = new URL(process.argv[2]);
assert.match(origin.origin, /^https:\/\/[a-f0-9]{8}\.nevere-audio-check-10ab549\.pages\.dev$/);
const root = new URL('../', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('.cloudflare-runtime/audio.json', root), 'utf8'));
const slug = catalog[0];
const file = `${slug}.mp3`;
const expected = await readFile(new URL(file, root));

async function request(path, status, headers) {
  const url = new URL(path, origin);
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (response.status === status) return response;
    if (attempt >= 5 || ![404, 500, 502, 503, 504].includes(response.status)) {
      assert.equal(response.status, status, path);
    }
    await response.body?.cancel();
    console.log(`Waiting for preview propagation at ${path} (HTTP ${response.status}).`);
    await delay(5000);
  }
}

const home = await request('/', 200);
assert.match(home.headers.get('x-robots-tag'), /\bnoindex\b/);
assert.ok((await home.text()).includes(`href="/beats/${slug}/"`));
const detail = await request(`/beats/${slug}/`, 200);
assert.ok((await detail.text()).includes(`rel="canonical" href="${canonicalOrigin}/beats/${slug}/"`));
assert.ok((await (await request('/sitemap.xml', 200)).text()).includes(`<loc>${canonicalOrigin}/beats/${slug}/</loc>`));
const audio = await request(`/${mediaUrl(file, manifest[file])}`, 206, { Range: 'bytes=0-31' });
assert.equal(audio.headers.get('content-range'), `bytes 0-31/${expected.length}`);
assert.deepEqual(Buffer.from(await audio.arrayBuffer()), expected.subarray(0, 32));
await Promise.all(['/api/contact', '/api/track'].map(path => request(path, 405)));
console.log('Preview smoke checks passed for catalog, sitemap, audio bytes and both API routes.');
