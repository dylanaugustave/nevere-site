import assert from 'node:assert/strict';
import { reportAudioFailure } from './audio-diagnostics.mjs';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { catalog, canonicalOrigin } from './assets.mjs';
import { mediaUrl } from './audio-version.mjs';

const origin = new URL(process.argv[2]);
assert.match(origin.origin, /^https:\/\/(?:[a-f0-9]{8}\.nevere-audio-check-10ab549|(?:[a-f0-9]{8}\.)?nevere-site-production)\.pages\.dev$/);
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
      await reportAudioFailure({origin,path,status,response,headers});
      assert.equal(response.status, status, path);
    }
    await response.body?.cancel();
    console.log(`Waiting for preview propagation at ${path} (HTTP ${response.status}).`);
    await delay(5000);
  }
}

const home = await request('/', 200);
assert.match(home.headers.get('x-robots-tag'), /\bnoindex\b/);
const homepage = await home.text();
assert.ok(homepage.includes(`href="/beats/${slug}/"`));
assert.ok(homepage.includes(`rel="canonical" href="${canonicalOrigin}/"`));
const detail = await request(`/beats/${slug}/`, 200);
assert.ok((await detail.text()).includes(`rel="canonical" href="${canonicalOrigin}/beats/${slug}/"`));
const sitemap = await (await request('/sitemap.xml', 200)).text();
assert.ok(sitemap.includes(`<loc>${canonicalOrigin}/beats/${slug}/</loc>`));
assert.ok(sitemap.includes(`<loc>${canonicalOrigin}/terms</loc>`));
assert.ok((await (await request('/terms', 200)).text()).includes(`rel="canonical" href="${canonicalOrigin}/terms"`));
const legacyTerms = await fetch(new URL(`/terms.html?return=/beats/${slug}/`, origin), {
  redirect: 'manual', signal: AbortSignal.timeout(15000),
});
assert.equal(legacyTerms.status, 308);
assert.equal(new URL(legacyTerms.headers.get('location'), origin).href, new URL(`/terms?return=/beats/${slug}/`, origin).href);
const audio = await request(`/${mediaUrl(file, manifest[file])}`, 206, { Range: 'bytes=0-31' });
assert.match(audio.headers.get('x-robots-tag'), /\bnoindex\b/);
assert.equal(audio.headers.get('content-range'), `bytes 0-31/${expected.length}`);
assert.deepEqual(Buffer.from(await audio.arrayBuffer()), expected.subarray(0, 32));
await Promise.all(['/api/contact', '/api/track'].map(path => request(path, 405)));
console.log('Pages smoke checks passed for catalog, sitemap, audio bytes and both API routes.');
