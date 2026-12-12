import { catalog } from '../../cloudflare/assets.mjs';
import { clientKey, readBody, RequestError, requireSameOriginPost, responseHeaders } from '../../cloudflare/request.mjs';

const beats = new Set(catalog);

function parseEvent(body) {
  let event;
  try {
    event = JSON.parse(body);
  } catch {
    throw new RequestError(400, 'Invalid JSON.');
  }
  if (event?.type !== 'download' || !beats.has(event.beat) || Object.keys(event).length !== 2) {
    throw new RequestError(400, 'Unknown download event.');
  }
  return event;
}

export async function onRequest(context) {
  const { request, env } = context;
  try {
    requireSameOriginPost(request);
    const { beat } = parseEvent(await readBody(request, 'application/json', 1024));
    const now = Math.floor(Date.now() / 1000);
    const key = await clientKey(request, env.REQUEST_RATE_SECRET, 'download');
    const result = await env.SITE_DB.prepare(`
      INSERT INTO download_events (created_at, beat, client_key)
      SELECT ?1, ?2, ?3
      WHERE (SELECT count(*) FROM download_events WHERE client_key = ?3 AND created_at > ?4) < 24
        AND (SELECT count(*) FROM download_events WHERE created_at > ?4) < 90
    `).bind(now, beat, key, now - 60).run();
    if (result.meta.changes !== 1) throw new RequestError(429, 'Download event limit reached.', { 'Retry-After': '60' });
    return Response.json({ ok: true }, { headers: responseHeaders });
  } catch (error) {
    if (!(error instanceof RequestError)) {
      console.error('Download tracking storage or configuration error');
      error = new RequestError(503, 'Tracking is temporarily unavailable.', { 'Retry-After': '60' });
    }
    return Response.json({ ok: false, error: error.message }, {
      status: error.status,
      headers: { ...responseHeaders, ...error.headers },
    });
  }
}
