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


// Fresh immutable Pages previews have intermittently returned HTML 404s before
// their audio Functions become reachable. Wait for delivery to stabilize across
// every catalog object before beginning the unchanged strict regression suite.
// Production smoke checks deliberately retain their original behavior.
if (origin.hostname.endsWith('.nevere-audio-check-10ab549.pages.dev')) {
  const files = await Promise.all(Object.entries(manifest).map(async ([name, asset]) => ({
    path: '/' + mediaUrl(name, asset),
    bytes: await readFile(new URL(name, root)),
    etag: '"' + asset.md5 + '"',
  })));
  console.log('Waiting 60 seconds for fresh preview routing to settle.');
  await delay(60000);
  let consecutive = 0;
  for (let round = 1; round <= 5 && consecutive < 2; round++) {
    let ready = true;
    for (const file of files) {
      const response = await fetch(new URL(file.path, origin), {
        headers: { Range: 'bytes=0-31' }, redirect: 'error', signal: AbortSignal.timeout(15000),
      });
      const type = response.headers.get('content-type') ?? '';
      if (response.status === 404 && type.startsWith('text/html')) {
        ready = false;
        console.log('PREVIEW_ROUTE_NOT_READY', JSON.stringify({
          round, path: file.path, ray: response.headers.get('cf-ray'), status: response.status,
        }));
        await response.body?.cancel();
        continue;
      }
      if (response.status !== 206) {
        await reportAudioFailure({ origin, path: file.path, status: 206, response, headers: { Range: 'bytes=0-31' } });
        assert.equal(response.status, 206, file.path);
      }
      assert.match(type, /^audio\/mpeg(?:;|$)/);
      assert.equal(response.headers.get('etag'), file.etag, file.path);
      assert.equal(response.headers.get('content-range'), 'bytes 0-31/' + file.bytes.length, file.path);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), file.bytes.subarray(0, 32), file.path);
    }
    consecutive = ready ? consecutive + 1 : 0;
    console.log('Preview readiness round ' + round + ': ' + (ready ? 'all ' + files.length + ' audio objects verified' : 'HTML 404 detected') + '; consecutive clean rounds: ' + consecutive);
    if (consecutive < 2 && round < 5) await delay(15000);
  }
  assert.equal(consecutive, 2, 'Preview routing did not stabilize; production release remains blocked.');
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
