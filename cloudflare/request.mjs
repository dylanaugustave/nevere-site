export const responseHeaders = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
};

export class RequestError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

export function requireSameOriginPost(request) {
  if (request.method !== 'POST') {
    throw new RequestError(405, 'This endpoint accepts POST requests.', { Allow: 'POST' });
  }

  let source = request.headers.get('Origin');
  if (!source) {
    try {
      source = new URL(request.headers.get('Referer')).origin;
    } catch {
      source = null;
    }
  }
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (source !== new URL(request.url).origin || (fetchSite && fetchSite !== 'same-origin')) {
    throw new RequestError(403, 'Please submit from this site.');
  }
}

export async function readBody(request, contentType, limit) {
  const type = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (type !== contentType) throw new RequestError(415, 'Unsupported submission format.');
  if (Number(request.headers.get('Content-Length')) > limit) {
    throw new RequestError(413, 'The submission is too large.');
  }
  if (!request.body) throw new RequestError(400, 'The submission was empty.');

  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let body = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body + decoder.decode();
      bytes += value.byteLength;
      if (bytes > limit) throw new RequestError(413, 'The submission is too large.');
      body += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, 'The submission could not be read.');
  } finally {
    reader.releaseLock();
  }
}

export async function clientKey(request, secret, purpose) {
  if (!secret || secret.length < 32) throw new Error('Missing rate limit secret');
  // Only Cloudflare's connecting IP is used. Requests without it share one quota.
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const utf8 = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', utf8.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = await crypto.subtle.sign('HMAC', key, utf8.encode(`${purpose}:${ip}`));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
