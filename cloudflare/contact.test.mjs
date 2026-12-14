import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onRequest } from '../functions/api/contact.js';

const origin = 'https://neverebeats.com';
const sample = {
  name: 'Example Artist',
  email: 'artist@example.invalid',
  message: 'Interested in collaborating.\nCan we discuss <terms> & licensing?',
  beat: 'airtime',
};

async function submit(t, { providerStatus = 200, enabled = true, allowed = true, fields = sample } = {}) {
  const calls = [], writes = [], pending = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    return new Response('{}', { status: providerStatus });
  });
  t.mock.method(console, 'error', () => {});
  const env = {
    REQUEST_RATE_SECRET: 'test-only-secret-not-a-real-credential',
    CONTACT_NOTIFY_FROM: 'contact@example.invalid',
    CONTACT_NOTIFY_TO: 'owner@example.invalid',
    ...(enabled ? { RESEND_API_KEY: 're_test_only' } : {}),
    SITE_DB: {
      prepare(sql) {
        return { bind(...values) { return { async run() {
          writes.push({ sql, values });
          return { meta: { changes: sql.includes('INSERT INTO') && !allowed ? 0 : 1 } };
        } }; } };
      },
    },
  };
  const request = new Request(origin + '/api/contact', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
  });
  const response = await onRequest({ request, env, waitUntil(promise) { pending.push(promise); } });
  await Promise.all(pending);
  return { response, calls, writes };
}

test('contact email includes complete plain-text inquiry, reply-to and fixed owner recipient', async t => {
  const { response, calls, writes } = await submit(t);
  assert.equal(response.status, 303);
  assert.equal(calls.length, 1);
  const { url, options, body } = calls[0];
  assert.equal(url, 'https://api.resend.com/emails');
  assert.equal(body.from, 'contact@example.invalid');
  assert.deepEqual(body.to, ['owner@example.invalid']);
  assert.equal(body.reply_to, sample.email);
  assert.equal(body.subject, 'New nevere contact submission');
  assert.ok(body.text.includes(sample.name));
  assert.ok(body.text.includes(sample.email));
  assert.ok(body.text.includes(sample.message));
  assert.ok(body.text.includes('Beat: airtime'));
  assert.ok(body.text.includes(writes[0].values[0]));
  assert.equal(options.headers['Idempotency-Key'], 'contact/' + writes[0].values[0]);
  assert.equal(body.html, undefined);
  assert.equal(writes[0].values[7], 'pending');
  assert.deepEqual(writes[1].values, ['accepted', writes[0].values[0]]);
});

test('provider failure preserves stored inquiry and records failure', async t => {
  const { response, calls, writes } = await submit(t, { providerStatus: 400 });
  assert.equal(response.status, 303);
  assert.equal(calls.length, 1);
  assert.equal(writes[0].values[4], sample.message);
  assert.deepEqual(writes[1].values, ['failed', writes[0].values[0]]);
});

test('disabled notifications and rate limiting do not send emails', async t => {
  const disabled = await submit(t, { enabled: false });
  assert.equal(disabled.response.status, 303);
  assert.equal(disabled.calls.length, 0);
  assert.equal(disabled.writes[0].values[7], 'disabled');
});

test('rate-limited submissions do not send emails', async t => {
  const { response, calls } = await submit(t, { allowed: false });
  assert.equal(response.status, 429);
  assert.equal(calls.length, 0);
});

test('general inquiry has a readable beat label', async t => {
  const { calls } = await submit(t, { fields: { ...sample, beat: '' } });
  assert.ok(calls[0].body.text.includes('Beat: General inquiry'));
});
