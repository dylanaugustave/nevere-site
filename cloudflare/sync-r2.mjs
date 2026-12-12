import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

export const audioBucket = 'nevere-audio';

function matches(asset, size, etag) {
  return size === asset.size && etag?.replace(/^"|"$/g, '') === asset.md5;
}

export function planUploads(manifest, objects) {
  const remote = new Map(objects.map(object => [object.Key, object]));
  return Object.entries(manifest).filter(([, asset]) => {
    const existing = remote.get(asset.key);
    if (!existing) return true;
    if (!matches(asset, existing.Size, existing.ETag)) {
      throw new Error(`R2 key has different bytes: ${asset.key}. Existing objects are immutable.`);
    }
    return false;
  });
}

export function createR2Client(env = process.env) {
  const {
    CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_R2_ACCESS_KEY_ID: accessKeyId,
    CLOUDFLARE_R2_SECRET_ACCESS_KEY: secretAccessKey,
  } = env;
  if (!/^[a-f0-9]{32}$/i.test(accountId ?? '') || !accessKeyId?.trim() || !secretAccessKey?.trim()) {
    throw new Error('Set CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_R2_ACCESS_KEY_ID and CLOUDFLARE_R2_SECRET_ACCESS_KEY before synchronizing audio.');
  }
  return new S3Client({
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    region: 'auto',
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
  });
}

async function audioPlan(root, client) {
  const manifest = JSON.parse(await readFile(join(root, '.cloudflare-runtime', 'audio.json'), 'utf8'));
  const send = command => client.send(command, { abortSignal: AbortSignal.timeout(90000) });
  const objects = [];
  const cursors = new Set();
  let cursor;
  do {
    const page = await send(new ListObjectsV2Command({ Bucket: audioBucket, MaxKeys: 1000, ContinuationToken: cursor }));
    objects.push(...(page.Contents ?? []));
    cursor = undefined;
    if (page.IsTruncated) {
      cursor = page.NextContinuationToken;
      if (!cursor || cursors.has(cursor)) throw new Error('R2 object listing did not advance.');
      cursors.add(cursor);
    }
  } while (cursor);

  return { expected: Object.keys(manifest).length, uploads: planUploads(manifest, objects) };
}

export async function verifyAudio(root, client) {
  const { expected, uploads } = await audioPlan(root, client);
  if (uploads.length) {
    throw new Error(`R2 is missing ${uploads.length} release objects. Sync the candidate audio through the migration preview first.`);
  }
  return expected;
}

export async function syncAudio(root, client) {
  const { expected, uploads } = await audioPlan(root, client);
  const send = command => client.send(command, { abortSignal: AbortSignal.timeout(90000) });
  for (const [file, asset] of uploads) {
    const bytes = await readFile(join(root, file));
    if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) {
      throw new Error(`Source changed after the build: ${file}`);
    }
    const object = { Bucket: audioBucket, Key: asset.key };
    await send(new PutObjectCommand({
      ...object, Body: bytes, ContentLength: bytes.length, ContentType: 'audio/mpeg',
      ContentMD5: Buffer.from(asset.md5, 'hex').toString('base64'), IfNoneMatch: '*',
    }));
    const uploaded = await send(new HeadObjectCommand(object));
    if (!matches(asset, uploaded.ContentLength, uploaded.ETag)) throw new Error(`R2 did not confirm the bytes for ${file}`);
    console.log(`Uploaded ${asset.key}`);
  }
  const summary = { uploaded: uploads.length, skipped: expected - uploads.length };
  console.log(`R2 sync complete: ${summary.uploaded} uploaded, ${summary.skipped} already present, 0 deleted.`);
  return summary;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await syncAudio(fileURLToPath(new URL('../', import.meta.url)), createR2Client());
}
