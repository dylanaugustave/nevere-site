import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const audioBucket = 'nevere-audio';

function matches(asset, remote) {
  return Number(remote.size) === asset.size && remote.etag?.replace(/^"|"$/g, '') === asset.md5;
}

export function planUploads(manifest, objects) {
  const remote = new Map(objects.map(object => [object.key, object]));
  return Object.entries(manifest).filter(([, asset]) => {
    const existing = remote.get(asset.key);
    if (!existing) return true;
    if (!matches(asset, existing)) throw new Error(`R2 key has different bytes: ${asset.key}. Existing objects are immutable.`);
    return false;
  });
}

export async function syncAudio(root, { accountId, token }) {
  if (!/^[a-f0-9]{32}$/i.test(accountId ?? '') || !token) {
    throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_R2_TOKEN before synchronizing audio.');
  }
  const manifest = JSON.parse(await readFile(join(root, '.cloudflare-runtime', 'audio.json'), 'utf8'));
  const base = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${audioBucket}/objects`;

  async function request(url, options = {}) {
    const response = await fetch(url, {
      ...options, redirect: 'error', signal: AbortSignal.timeout(90000),
      headers: { Authorization: `Bearer ${token}`, ...options.headers },
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.success) {
      const reason = data?.errors?.map(error => error.message).join(', ');
      throw new Error(`R2 ${options.method ?? 'GET'} failed with HTTP ${response.status}${reason ? `: ${reason}` : ''}`);
    }
    return data;
  }

  const objects = [];
  const cursors = new Set();
  let cursor;
  do {
    const url = new URL(base);
    url.searchParams.set('per_page', '1000');
    if (cursor) url.searchParams.set('cursor', cursor);
    const page = await request(url);
    if (!Array.isArray(page.result)) throw new Error('R2 returned an invalid object listing.');
    objects.push(...page.result);
    cursor = null;
    if (page.result_info?.is_truncated) {
      cursor = page.result_info.cursor;
      if (!cursor || cursors.has(cursor)) throw new Error('R2 object listing did not advance.');
      cursors.add(cursor);
    }
  } while (cursor);

  const uploads = planUploads(manifest, objects);
  for (const [file, asset] of uploads) {
    const bytes = await readFile(join(root, file));
    if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) {
      throw new Error(`Source changed after the build: ${file}`);
    }
    const key = asset.key.split('/').map(encodeURIComponent).join('/');
    const uploaded = await request(`${base}/${key}`, {
      method: 'PUT', body: bytes,
      headers: { 'Content-Type': 'audio/mpeg', 'Content-MD5': Buffer.from(asset.md5, 'hex').toString('base64') },
    });
    if (!matches(asset, uploaded.result ?? {})) throw new Error(`R2 did not confirm the bytes for ${file}`);
    console.log(`Uploaded ${asset.key}`);
  }
  const summary = { uploaded: uploads.length, skipped: Object.keys(manifest).length - uploads.length };
  console.log(`R2 sync complete: ${summary.uploaded} uploaded, ${summary.skipped} already present, 0 deleted.`);
  return summary;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await syncAudio(fileURLToPath(new URL('../', import.meta.url)), {
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID, token: process.env.CLOUDFLARE_R2_TOKEN,
  });
}
