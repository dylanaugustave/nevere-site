import assert from 'node:assert/strict';

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:8794');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname), 'Run quota tests against a local fixture.');

const contact = { name: 'Phase 2 Test', email: 'test@example.invalid', message: 'Local form check.', beat: 'airtime', 'bot-field': '' };
const event = { type: 'download', beat: 'airtime' };

async function check(path, status, { body, type, method = 'POST', headers = {} } = {}) {
  const response = await fetch(new URL(path, origin), {
    method,
    headers: { Origin: origin.origin, ...(type && { 'Content-Type': type }), ...headers },
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, status, `${method} ${path}`);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  return response;
}

const form = (status, overrides = {}, extra = {}) => check('/api/contact', status, {
  body: new URLSearchParams({ ...contact, ...overrides }).toString(),
  type: 'application/x-www-form-urlencoded',
  ...extra,
});
const track = (status, overrides = {}, extra = {}) => check('/api/track', status, {
  body: JSON.stringify({ ...event, ...overrides }),
  type: 'application/json',
  ...extra,
});

for (const path of ['/api/contact', '/api/track']) {
  const response = await check(path, 405, { method: 'GET' });
  assert.equal(response.headers.get('Allow'), 'POST');
}
await form(403, {}, { headers: { Origin: 'https://example.invalid' } });
await form(403, {}, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
await form(415, {}, { type: 'application/json' });
await form(413, {}, { body: 'x'.repeat(41000) });
await form(400, {}, { body: 'name=a&name=b' });
await form(400, { name: '   ' });
await form(400, { email: 'test@-example.invalid' });
await form(400, { message: 'x'.repeat(3001) });
await form(400, { message: 'hello\x00' });
await form(400, { beat: 'unlisted' });
await form(303, { 'bot-field': 'spam' });

const saved = await form(303);
assert.equal(saved.headers.get('Location'), '/contact-sent');
const thanks = await fetch(new URL(saved.headers.get('Location'), origin));
assert.match(await thanks.text(), /message sent/i);
const submissions = await Promise.all(Array.from({ length: 5 }, async (_, i) => {
  const response = await fetch(new URL('/api/contact', origin), {
    method: 'POST', redirect: 'manual', headers: { Origin: origin.origin },
    body: new URLSearchParams({ ...contact, email: `test+${i}@example.invalid` }),
  });
  if (response.status === 429) assert.equal(response.headers.get('Retry-After'), '3600');
  return response.status;
}));
assert.deepEqual(submissions.sort(), [303, 303, 303, 303, 429]);

await track(403, {}, { headers: { Origin: 'https://example.invalid' } });
await track(415, {}, { type: 'text/plain' });
await track(413, {}, { body: 'x'.repeat(1025) });
await track(400, {}, { body: '{bad' });
await track(400, { type: 'play' });
await track(400, { beat: 'askew' });
await track(400, { extra: 'untrusted' });
assert.deepEqual(await (await track(200)).json(), { ok: true });

const events = await Promise.all(Array.from({ length: 24 }, async () => {
  const response = await fetch(new URL('/api/track', origin), {
    method: 'POST', headers: { Origin: origin.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(event),
  });
  if (response.status === 429) assert.equal(response.headers.get('Retry-After'), '60');
  return response.status;
}));
assert.deepEqual(events.sort(), [...Array(23).fill(200), 429]);
console.log('Phase 2 validation, honeypot, method and origin checks, confirmation, and concurrent quotas passed.');
