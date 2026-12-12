export const catalog = [
  'po-mans-dreams',
  'off-air',
  'moon-phase',
  'second-wind',
  'motion-carried',
  'left-field',
  'channel-crossing',
  'detour',
  'ripe',
  'airtime',
  'prom-night',
  'long-way-up',
  'red-beat',
  'et',
  'nyc',
  '2023',
  'free-bird',
  'oh',
  'raj',
  'peripheral',
  'sylvan',
  'coconut-radio',
  'monsoon',
  'ceiling-fan',
];

export const audioFiles = [
  ...catalog.map(slug => `${slug}.mp3`),
  'askew.mp3',
  'no-collision.mp3',
];

export const apiRoutes = ['/api/contact', '/api/track'];

export const staticFiles = [
  'index.html',
  '404.html',
  'contact-sent.html',
  'terms.html',
  ...catalog.map(slug => `beats/${slug}/index.html`),
  'about-sm-v2.jpg',
  'about-v2.webp',
  'favicon-32.png',
  'favicon.png',
  'share-card.png',
  'free-lease.pdf',
  'robots.txt',
  'sitemap.xml',
  '_headers',
];
