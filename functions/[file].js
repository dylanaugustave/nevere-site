import audio from '../.cloudflare-runtime/audio.json' with { type: 'json' };
import { sha256Pattern, versionKey } from '../cloudflare/audio-version.mjs';

const immutable = 'public, max-age=31536000, immutable, no-transform';
const mutable = 'public, max-age=300, no-transform';
const conditionalHeaders = ['if-match', 'if-unmodified-since', 'if-none-match', 'if-modified-since'];

function errorResponse(status, headers) {
  return new Response(null, {
    status,
    headers: { 'Cache-Control': 'no-store', ...headers },
  });
}

function representationHeaders(object, cacheControl, pagesHost) {
  const headers = new Headers({
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    'Content-Type': 'audio/mpeg',
    ETag: object.httpEtag,
    'Last-Modified': object.uploaded.toUTCString(),
    'X-Content-Type-Options': 'nosniff',
  });
  if (pagesHost) headers.set('X-Robots-Tag', 'noindex');
  return headers;
}

function etagMatches(list, current, weak = false) {
  return list.split(',').some(value => {
    const tag = value.trim();
    return tag === '*' || (weak ? tag.replace(/^W\//, '') : tag) === current;
  });
}

function preconditionStatus(headers, object) {
  const modified = Math.floor(object.uploaded.getTime() / 1000) * 1000;
  const ifMatch = headers.get('If-Match');
  const ifNoneMatch = headers.get('If-None-Match');

  if (ifMatch !== null ? !etagMatches(ifMatch, object.httpEtag) :
    modified > Date.parse(headers.get('If-Unmodified-Since'))) {
    return 412;
  }
  if (ifNoneMatch !== null ? etagMatches(ifNoneMatch, object.httpEtag, true) :
    modified <= Date.parse(headers.get('If-Modified-Since'))) {
    return 304;
  }
  return null;
}

// A null result means the header can be ignored. A valid single range can still be unsatisfiable.
function parseRange(header, size) {
  const parsed = /^bytes=(\d*)-(\d*)$/i.exec(header ?? '');
  if (!parsed || (!parsed[1] && !parsed[2])) return null;

  const [, first, last] = parsed;
  // R2 objects are smaller than MAX_SAFE_INTEGER; oversized values can be clamped safely.
  const number = digits => Math.min(Number(digits), Number.MAX_SAFE_INTEGER);
  if (!first) {
    const length = Math.min(number(last), size);
    return length ? { offset: size - length, length } : 'unsatisfiable';
  }

  const offset = number(first);
  const requestedEnd = last ? number(last) : Infinity;
  if (requestedEnd < offset) return null;
  if (offset >= size) return 'unsatisfiable';
  return { offset, length: Math.min(requestedEnd, size - 1) - offset + 1 };
}

function audioResponse(context, object, cacheControl, pagesHost, range = null) {
  const headers = representationHeaders(object, cacheControl, pagesHost);
  const length = range ? range.length : object.size;
  if (range) {
    headers.set('Content-Range', `bytes ${range.offset}-${range.offset + length - 1}/${object.size}`);
  }
  // Workers derives Content-Length from the stream's fixed size.
  const { readable, writable } = new FixedLengthStream(length);
  context.waitUntil(object.body.pipeTo(writable).catch(error => {
    if (error?.name !== 'AbortError') console.error('Audio stream interrupted', error);
  }));
  return new Response(readable, { headers, status: range ? 206 : 200 });
}

async function serveAudio(context, bucket, key, cacheControl, pagesHost) {
  const { request } = context;
  const isHead = request.method === 'HEAD';
  const headers = request.headers;
  const rangeHeader = isHead ? null : headers.get('Range');

  if (!isHead && rangeHeader === null && !conditionalHeaders.some(name => headers.has(name))) {
    const object = await bucket.get(key);
    return object ? audioResponse(context, object, cacheControl, pagesHost) : errorResponse(404);
  }

  const metadata = await bucket.head(key);
  if (!metadata) return errorResponse(404);

  const status = preconditionStatus(headers, metadata);
  if (status === 412) return errorResponse(status);
  if (status === 304) return new Response(null, { status, headers: representationHeaders(metadata, cacheControl, pagesHost) });
  if (isHead) {
    const responseHeaders = representationHeaders(metadata, cacheControl, pagesHost);
    responseHeaders.set('Content-Length', String(metadata.size));
    return new Response(null, { headers: responseHeaders });
  }

  const ifRange = headers.get('If-Range');
  // Only a strong ETag can validate a range. R2 upload times have second-level HTTP precision.
  const range = ifRange === null || ifRange === metadata.httpEtag ? parseRange(rangeHeader, metadata.size) : null;
  if (range === 'unsatisfiable') {
    return errorResponse(416, {
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes */${metadata.size}`,
    });
  }

  const options = { onlyIf: { etagMatches: metadata.etag } };
  if (range) options.range = range;
  const object = await bucket.get(key, options);
  if (!object || !('body' in object)) {
    return errorResponse(503, { 'Retry-After': '1' });
  }
  return audioResponse(context, object, cacheControl, pagesHost, range);
}

export async function onRequest(context) {
  const file = context.params.file;
  if (!Object.hasOwn(audio, file)) return context.next();

  if (context.request.method !== 'GET' && context.request.method !== 'HEAD') {
    return errorResponse(405, { Allow: 'GET, HEAD' });
  }

  const asset = audio[file];
  const url = new URL(context.request.url);
  const revision = url.searchParams.get('v');
  if (revision !== null && !sha256Pattern.test(revision)) return errorResponse(404);
  // A digest URL keeps working when a newer deployment selects different bytes.
  const key = revision === null ? asset.key : revision === asset.legacySha256 ? file : versionKey(file, revision);
  const cacheControl = revision !== null || key === file ? immutable : mutable;

  try {
    return await serveAudio(context, context.env.BEAT_AUDIO, key, cacheControl, url.hostname.endsWith('.pages.dev'));
  } catch (error) {
    console.error('Could not read beat audio from R2', key, error);
    return errorResponse(503, { 'Retry-After': '1' });
  }
}
