import assert from 'node:assert/strict';
import { reportAudioFailure } from './audio-diagnostics.mjs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apiRoutes, audioFiles, copiedFiles, staticFiles } from './assets.mjs';
import { mediaUrl } from './audio-version.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'cloudflare-dist');
const origin = process.argv[2] ?? 'http://127.0.0.1:8794';
const expectedCache = 'public, max-age=31536000, immutable, no-transform';
const manifest = JSON.parse(await readFile(join(root, '.cloudflare-runtime', 'audio.json'), 'utf8'));

async function request(path, status, { method = 'GET', headers = {} } = {}) {
  const response = await fetch(new URL(path, origin), {
    method,
    headers,
    signal: AbortSignal.timeout(15000),
  });
  const body = Buffer.from(await response.arrayBuffer());
  if (response.status !== status) await reportAudioFailure({origin,path,status,response,method,headers});
  assert.equal(response.status, status, `${method} ${path} ${JSON.stringify(headers)}`);
  return { headers: response.headers, body };
}

const entries = await readdir(output, { recursive: true, withFileTypes: true });
const outputFiles = entries.filter(entry => !entry.isDirectory()).map(entry => (
  join(entry.parentPath, entry.name).slice(output.length + 1)
));
assert.deepEqual(outputFiles.sort(), [...staticFiles, '_routes.json'].sort());
const routes = JSON.parse(await readFile(join(output, '_routes.json'), 'utf8'));
assert.deepEqual(routes, { version: 1, include: [...audioFiles.map(file => `/${file}`), ...apiRoutes], exclude: [] });
for (const file of copiedFiles) {
  assert.deepEqual(await readFile(join(output, file)), await readFile(join(root, file)), file);
}

const privatePaths = [
  '/.git/HEAD', '/.env', '/site-source.mjs', '/netlify.toml',
  '/netlify/functions/track.js', '/backup_masters.sh', '/package.json', '/README.txt',
  '/cloudflare/assets.mjs', '/01-po-mans-dreams.json', '/beats/po-mans-dreams/%20index.html',
  '/catalog.json', '/.cloudflare-runtime/audio.json', '/cloudflare/templates/home.html',
];
// Wrangler's local static server handles Pages deployment metadata differently from deployed Pages.
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(origin).hostname)) {
  privatePaths.push('/_headers', '/_routes.json');
}
for (const path of privatePaths) {
  await request(path, 404);
}

for (const file of audioFiles) {
  const source = await readFile(join(root, file));
  const size = source.length;
  const path = `/${mediaUrl(file, manifest[file])}`;

  const head = await request(path, 200, { method: 'HEAD', headers: { Range: 'bytes=0-9' } });
  const etag = head.headers.get('ETag');
  assert.match(etag, /^"[^"]+"$/);
  assert.equal(head.body.length, 0);
  assert.equal(head.headers.get('Content-Length'), String(size));
  assert.equal(head.headers.get('Content-Range'), null);
  assert.equal(head.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(head.headers.get('Cache-Control'), expectedCache);

  for (const [range, start, end] of [
    ['bytes=0-0', 0, 0],
    ['bytes=123-456', 123, 456],
    ['bytes=-321', size - 321, size - 1],
    [`bytes=${size - 100}-`, size - 100, size - 1],
    [`bytes=${size - 8}-${size + 100}`, size - 8, size - 1],
  ]) {
    const result = await request(path, 206, { headers: { Range: range, 'If-Range': etag } });
    assert.equal(result.headers.get('Content-Length'), String(end - start + 1));
    assert.equal(result.headers.get('Content-Range'), `bytes ${start}-${end}/${size}`);
    assert.equal(result.headers.get('Content-Type'), 'audio/mpeg');
    assert.equal(result.headers.get('Cache-Control'), expectedCache);
    assert.equal(result.headers.get('ETag'), etag);
    assert.deepEqual(result.body, source.subarray(start, end + 1));
  }

  const full = await request(`${path}${path.includes('?') ? '&' : '?'}download=1`, 200);
  assert.equal(full.headers.get('Content-Length'), String(size));
  assert.equal(full.headers.get('Content-Type'), 'audio/mpeg');
  assert.equal(full.headers.get('Content-Disposition'), null);
  assert.equal(full.headers.get('Content-Range'), null);
  assert.equal(full.headers.get('Cache-Control'), expectedCache);
  assert.equal(full.headers.get('ETag'), etag);
  assert.deepEqual(full.body, source);

  for (const range of [`bytes=${size}-`, 'bytes=-0', 'bytes=999999999999999999999999-']) {
    const result = await request(path, 416, { headers: { Range: range } });
    assert.equal(result.headers.get('Content-Range'), `bytes */${size}`);
    assert.equal(result.headers.get('Cache-Control'), 'no-store');
    assert.equal(result.body.length, 0);
  }

  const revalidated = await request(path, 304, { headers: { 'If-None-Match': `W/${etag}`, Range: 'bytes=5-9' } });
  assert.equal(revalidated.headers.get('ETag'), etag);
  assert.equal(revalidated.headers.get('Cache-Control'), expectedCache);
  assert.equal(revalidated.body.length, 0);
  if (manifest[file].key !== file) {
    const alias = await request(`/${file}`, 200, { method: 'HEAD' });
    assert.equal(alias.headers.get('Cache-Control'), 'public, max-age=300, no-transform');
    assert.equal(alias.headers.get('ETag'), etag);
    await request(`/${file}?v=invalid`, 404);
  }
  console.log(`${file}: full and partial bytes, HEAD, validators and unsatisfiable ranges passed`);
}

const path = '/airtime.mp3';
const airtime = await readFile(join(root, 'airtime.mp3'));
const head = await request(path, 200, { method: 'HEAD' });
const etag = head.headers.get('ETag');
for (const range of ['bytes=-', 'bytes=1-0', 'bytes=words', 'items=0-9', 'bytes=0-3,8-9']) {
  const result = await request(path, 200, { headers: { Range: range } });
  assert.equal(result.headers.get('Content-Range'), null);
  assert.deepEqual(result.body, airtime);
}
for (const validator of ['"stale"', `W/${etag}`, head.headers.get('Last-Modified')]) {
  const result = await request(path, 200, { headers: { Range: 'bytes=5-9', 'If-Range': validator } });
  assert.equal(result.headers.get('Content-Range'), null);
  assert.deepEqual(result.body, airtime);
}
const longSuffix = await request(path, 206, { headers: { Range: 'bytes=-999999999999999999999999' } });
assert.equal(longSuffix.headers.get('Content-Range'), `bytes 0-${airtime.length - 1}/${airtime.length}`);
assert.deepEqual(longSuffix.body, airtime);
await request(path, 304, { method: 'HEAD', headers: { 'If-Modified-Since': head.headers.get('Last-Modified') } });
await request(path, 412, { headers: { 'If-Match': `W/${etag}`, Range: 'bytes=5-9' } });
const rejected = await request(path, 405, { method: 'POST' });
assert.equal(rejected.headers.get('Allow'), 'GET, HEAD');
console.log(`Passed HTTP checks for all ${audioFiles.length} audio URLs and verified the deployed-file allowlist.`);
