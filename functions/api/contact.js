import { catalog } from '../../cloudflare/assets.mjs';
import { clientKey, readBody, RequestError, requireSameOriginPost, responseHeaders } from '../../cloudflare/request.mjs';

const beats = new Set(catalog);
const fields = new Set(['name', 'email', 'message', 'beat', 'bot-field']);
const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const controls = /[\x00-\x1f\x7f]/u;
const messageControls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u;

function parseContact(body) {
  const values = new Map();
  for (const [name, value] of new URLSearchParams(body)) {
    if (!fields.has(name) || values.has(name)) throw new RequestError(400, 'The form contains an unexpected field.');
    values.set(name, value.trim());
  }
  if (values.get('bot-field')) return null;

  const name = values.get('name') ?? '';
  const email = values.get('email') ?? '';
  const local = email.split('@')[0];
  const message = values.get('message') ?? '';
  const beat = values.get('beat') || null;
  if (!name || name.length > 100 || controls.test(name)) throw new RequestError(400, 'Enter a name of up to 100 characters.');
  if (email.length > 254 || local.length > 64 || /^\.|\.$|\.\./.test(local) || !emailPattern.test(email)) {
    throw new RequestError(400, 'Enter a valid email address.');
  }
  if (!message || message.length > 3000 || messageControls.test(message)) throw new RequestError(400, 'Enter a message of up to 3000 characters.');
  if (beat && !beats.has(beat)) throw new RequestError(400, 'Select a beat from the catalog.');
  return { name, email, message, beat };
}

function accepted() {
  return new Response(null, { status: 303, headers: { ...responseHeaders, Location: '/contact-sent' } });
}

function errorPage(error) {
  const message = error.message.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>contact — nevere</title><style>body{background:#0d0b0a;color:#f3efe8;font:16px monospace;max-width:35rem;margin:12vh auto;padding:20px}a{color:#ffb020}</style>
    <main><h1>message could not be sent</h1><p>${message}</p>
    <p>Use your browser’s Back button to return to your message.</p><a href="/#contact">back to contact</a></main></html>`, {
    status: error.status,
    headers: {
      ...responseHeaders,
      ...error.headers,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

async function notify(env, id, contact) {
  let status = 'failed';
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `contact/${id}`,
      },
      body: JSON.stringify({
        from: env.CONTACT_NOTIFY_FROM,
        to: [env.CONTACT_NOTIFY_TO],
        subject: 'New nevere contact submission',
        reply_to: contact.email,
        text: [
          'New inquiry from neverebeats.com',
          `Receipt: ${id}`,
          `Name: ${contact.name}`,
          `Email: ${contact.email}`,
          `Beat: ${contact.beat || 'General inquiry'}`,
          '',
          'Message:',
          contact.message,
          '',
          'This inquiry was also saved to the nevere D1 inbox. Verify the sender before replying.',
        ].join('\n'),
      }),
      signal: AbortSignal.timeout(5000),
    });
    status = response.ok ? 'accepted' : 'failed';
    if (!response.ok) console.error('Contact notification provider returned', response.status);
    await response.body?.cancel();
  } catch {
    console.error('Contact notification request failed');
  }
  await env.SITE_DB.prepare('UPDATE contact_submissions SET notification_status = ? WHERE id = ?').bind(status, id).run();
}

export async function onRequest(context) {
  const { request, env } = context;
  try {
    requireSameOriginPost(request);
    const contact = parseContact(await readBody(request, 'application/x-www-form-urlencoded', 40 * 1024));
    if (!contact) return accepted();

    const id = crypto.randomUUID();
    const now = Math.floor(Date.now() / 1000);
    const key = await clientKey(request, env.REQUEST_RATE_SECRET, 'contact');
    const notifyEnabled = Boolean(env.RESEND_API_KEY && env.CONTACT_NOTIFY_FROM && env.CONTACT_NOTIFY_TO);
    // Check all quotas and record acceptance atomically in a single D1 write.
    const result = await env.SITE_DB.prepare(`
      INSERT INTO contact_submissions (id, created_at, name, email, message, beat, client_key, notification_status)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
      WHERE (SELECT count(*) FROM contact_submissions WHERE client_key = ?7 AND created_at > ?9) < 5
        AND (SELECT count(*) FROM contact_submissions WHERE email = ?4 AND created_at > ?9) < 5
        AND (SELECT count(*) FROM contact_submissions WHERE created_at > ?9) < 30
    `).bind(id, now, contact.name, contact.email, contact.message, contact.beat, key,
      notifyEnabled ? 'pending' : 'disabled', now - 3600).run();
    if (result.meta.changes !== 1) {
      throw new RequestError(429, 'The contact form is receiving too many messages. Please try again later.', { 'Retry-After': '3600' });
    }
    if (notifyEnabled) context.waitUntil(notify(env, id, contact).catch(() => console.error('Could not record contact notification status')));
    return accepted();
  } catch (error) {
    if (error instanceof RequestError) return errorPage(error);
    console.error('Contact storage or configuration error');
    return errorPage(new RequestError(503, 'Please try again in a moment.', { 'Retry-After': '60' }));
  }
}
