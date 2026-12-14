import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { mediaUrl, versionKey } from './audio-version.mjs';
import { loadCatalog } from './catalog.mjs';
import { renderCatalog } from './render.mjs';
import { planUploads } from './sync-r2.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = { id: '25', slug: 'qa-catalog', title: 'QA <Beat> & "Friends"', bpm: 105,
  key: 'A min', tags: ['test & demo'], filterTags: ['vibe out'] };

test('every listed beat drives the generated page, homepage, audio index and sitemap', async () => {
  const catalog = await loadCatalog(root);
  const output = await renderCatalog(root, catalog);
  const homepage = output.get('index.html');
  const sitemap = output.get('sitemap.xml');
  const jsonld = html => JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const graph = jsonld(homepage)['@graph'];
  assert.ok(graph.some(node => node['@type'] === 'WebSite' && node.name === 'nevere' && node.url === 'https://neverebeats.com/'));
  assert.equal(graph.filter(node => node['@type'] === 'MusicRecording').length, catalog.beats.length);
  assert.equal([...sitemap.matchAll(/<loc>/g)].length, catalog.beats.length + 2);
  assert.equal(output.size, catalog.beats.length + 2);
  assert.ok(homepage.includes(`id="track-count">${catalog.beats.length} tracks`));
  assert.ok(homepage.includes('rel="canonical" href="https://neverebeats.com/"'));
  assert.ok(homepage.includes('action="/api/contact"') && homepage.includes('fetch("/api/track"'));
  for (const beat of catalog.beats) {
    const url = `/beats/${beat.slug}/`;
    const page = output.get(`${url.slice(1)}index.html`);
    assert.ok(page.includes(`href="https://neverebeats.com${url}"`), beat.slug);
    assert.ok(page.includes(`href="/?beat=${beat.slug}#contact"`), beat.slug);
    assert.ok(page.includes('credit required'), beat.slug);
    assert.ok(page.includes("fetch('/api/track'"), beat.slug);
    assert.ok(page.includes(`type: 'download', beat: '${beat.slug}'`), beat.slug);
    assert.ok(homepage.includes(`id="${beat.slug}"`), beat.slug);
    assert.ok(homepage.includes(`href="${url}"`), beat.slug);
    assert.ok(page.includes(`— free ${beat.bpm} BPM beat | nevere</title>`), beat.slug);
    const recording = jsonld(page);
    assert.equal(recording.name, beat.title);
    assert.equal(recording.url, `https://neverebeats.com${url}`);
    assert.equal(recording['@id'], `${recording.url}#recording`);
    assert.ok(graph.some(node => node['@id'] === recording['@id'] && node.url === recording.url), beat.slug);
    assert.ok(sitemap.includes(`https://neverebeats.com${url}`), beat.slug);
    assert.ok(catalog.manifest[`${beat.slug}.mp3`], beat.slug);
  }
  assert.ok(sitemap.includes('<loc>https://neverebeats.com/terms</loc>'));
  assert.doesNotMatch(sitemap, /askew|no-collision|contact-sent|terms\.html/);
});

test('new metadata is escaped in all output contexts and an MP3 update selects a new key', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'nevere-catalog-unit-'));
  try {
    const filename = 'qa-catalog.mp3';
    const input = { beats: [fixture], unlistedAudio: [] };
    await writeFile(join(folder, 'catalog.json'), JSON.stringify(input));
    await assert.rejects(loadCatalog(folder), /Missing catalog MP3/);
    await writeFile(join(folder, filename), 'test audio bytes');
    const old = await loadCatalog(folder);
    const original = old.manifest[filename];
    assert.equal(original.key, versionKey(filename, original.sha256));
    const pages = await renderCatalog(root, old);
    const detail = pages.get('beats/qa-catalog/index.html');
    assert.match(detail, /QA &lt;Beat&gt; &amp; &quot;Friends&quot;/);
    assert.ok(detail.includes(`src="/${mediaUrl(filename, original)}"`));
    assert.doesNotMatch(detail, /QA <Beat>/);
    await writeFile(join(folder, filename), 'updated test audio bytes');
    const updated = (await loadCatalog(folder)).manifest[filename];
    assert.notEqual(updated.key, original.key);
    assert.deepEqual(planUploads({ [filename]: updated }, [{ Key: original.key, Size: original.size, ETag: original.md5 }]), [[filename, updated]]);
    await writeFile(join(folder, 'catalog.json'), JSON.stringify({ ...input, beats: [fixture, { ...fixture, id: '26' }] }));
    await assert.rejects(loadCatalog(folder), /Duplicate MP3 filename/);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('R2 sync skips identical objects and rejects a conflicting immutable key', async () => {
  const manifest = JSON.parse(await readFile(join(root, '.cloudflare-runtime', 'audio.json'), 'utf8'));
  const entries = Object.values(manifest);
  const objects = entries.map(({ key, size, md5 }) => ({ Key: key, Size: size, ETag: `"${md5}"` }));
  assert.deepEqual(planUploads(manifest, objects), []);
  assert.equal(planUploads(manifest, objects.slice(1)).length, 1);
  assert.throws(() => planUploads(manifest, [{ ...objects[0], Size: 0 }]), /R2 key has different bytes/);
});
