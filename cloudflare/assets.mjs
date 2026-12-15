import metadata from '../catalog.json' with { type: 'json' };

export const canonicalOrigin = 'https://neverebeats.com';
export const catalog = metadata.beats.map(beat => beat.slug);

export const audioFiles = [
  ...catalog.map(slug => `${slug}.mp3`),
  ...metadata.unlistedAudio.map(audio => audio.file),
];

export const apiRoutes = ['/api/contact', '/api/track'];

export const copiedFiles = [
  '404.html',
  'contact-sent.html',
  'terms.html',
  'about-sm-v2.jpg',
  'about-v2.webp',
  'favicon-32.png',
  'favicon.png',
  'nevere-wordmark.svg',
  'nevere-nv.svg',
  'share-card.png',
  'nevere-icon-v2-32.png',
  'nevere-icon-v2-256.png',
  'nevere-artwork-v2-512.png',
  'nevere-share-v2.png',
  'nevere-share-v3.png',
  'nevere-wordmark-v3.svg',
  'free-lease.pdf',
  'robots.txt',
  '_headers',
];

export const staticFiles = [
  ...copiedFiles,
  'index.html',
  'sitemap.xml',
  ...catalog.map(slug => `beats/${slug}/index.html`),
];
