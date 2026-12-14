import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalOrigin as origin } from './assets.mjs';
import { mediaUrl } from './audio-version.mjs';

const person = { '@type': 'Person', '@id': `${origin}/#person`, name: 'Dylan Augustave', alternateName: 'nevere' };

const escape = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;',
})[character]);
const scriptJson = value => JSON.stringify(value).replaceAll('<', '\\u003c');

function render(template, values) {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => {
    if (!Object.hasOwn(values, key)) throw new Error(`Unknown template placeholder: ${key}`);
    return values[key];
  });
}

export async function renderCatalog(root, { beats, manifest }) {
  const [home, row, detail] = await Promise.all(['home', 'track', 'beat'].map(name =>
    readFile(join(root, 'cloudflare', 'templates', `${name}.html`), 'utf8')));
  const rows = [];
  const entries = [];
  const recordings = [];
  const pages = new Map();
  for (const beat of beats) {
    const { id, slug, title, bpm, key, tags, filterTags, root: tone = 220, peaks, loudness, lufs } = beat;
    const file = `${slug}.mp3`;
    const media = mediaUrl(file, manifest[file]);
    const url = `${origin}/beats/${slug}/`;
    const common = { SLUG: slug, TITLE: escape(title), BPM: bpm, KEY: escape(key), MEDIA: escape(media) };
    rows.push(render(row, {
      ...common, ID: id, DOWNLOAD: escape(beat.homeDownload ?? file),
      TAGS: tags.map(tag => `<span class="tag">${escape(tag)}</span>`).join(''),
    }).trimEnd());
    entries.push(`    ${scriptJson({ id, slug, title, bpm, key, tags, filterTags, price: 0, audioSrc: media, root: tone, peaks, loudness, lufs })},`);
    recordings.push({
      '@type': 'MusicRecording', '@id': `${url}#recording`, name: title, url,
      keywords: tags, creator: { '@id': person['@id'] }, byArtist: { '@id': person['@id'] },
    });
    pages.set(`beats/${slug}/index.html`, render(detail, {
      ...common, DOWNLOAD: escape(beat.download ?? file),
      TAGS: tags.map(tag => `<span class="tag mono">${escape(tag)}</span>`).join(''),
      DESCRIPTION: escape(`${title} — ${tags.join(', ')} beat by nevere. ${bpm} BPM in ${key}. Free non-exclusive download.`),
      JSONLD: scriptJson({
        '@context': 'https://schema.org', '@type': 'MusicRecording', '@id': `${url}#recording`,
        name: title, url, creator: person, byArtist: { '@id': person['@id'] }, keywords: tags,
        audio: { '@type': 'AudioObject', contentUrl: `${origin}/${file}`, encodingFormat: 'audio/mpeg' }, isAccessibleForFree: true,
      }),
      SHARE_JS: scriptJson(`${title} — prod. nevere`), PLAY_JS: scriptJson(`Play ${title}`), PAUSE_JS: scriptJson(`Pause ${title}`),
    }));
  }
  pages.set('index.html', render(home, {
    TRACK_COUNT: beats.length, TRACK_ROWS: rows.join('\n'), PLAYER_ENTRIES: entries.join('\n'),
    HOMEPAGE_JSONLD: scriptJson({
      '@context': 'https://schema.org', '@graph': [{
        ...person, jobTitle: 'music producer', url: `${origin}/`, email: 'mailto:neverebeats@gmail.com',
        homeLocation: { '@type': 'Place', name: 'central florida, orlando' },
        knowsAbout: ['hip-hop production', 'beat making', 'music production'],
      }, {
        '@type': 'WebSite', '@id': `${origin}/#website`, name: 'nevere', url: `${origin}/`,
        publisher: { '@id': person['@id'] },
      }, ...recordings],
    }),
  }));
  const urls = ['/', '/terms', ...beats.map(beat => `/beats/${beat.slug}/`)];
  pages.set('sitemap.xml', '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map(path => `  <url><loc>${origin}${escape(path)}</loc></url>\n`).join('') + '</urlset>\n');
  return pages;
}
