import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { versionKey } from './audio-version.mjs';
import { audioBucket, createR2Client, syncAudio } from './sync-r2.mjs';

assert.equal(process.env.GITHUB_REF, 'refs/heads/migration/cloudflare');
const filename = `r2-audit-${randomUUID()}.mp3`;
const root = await mkdtemp(join(tmpdir(), 'nevere-r2-audit-'));
const runtime = join(root, '.cloudflare-runtime');
const client = createR2Client();
const keys = new Set();
const digest = (algorithm, bytes) => createHash(algorithm).update(bytes).digest('hex');
const request = (Command, Key) => client.send(new Command({ Bucket: audioBucket, Key }), {
  abortSignal: AbortSignal.timeout(90000),
});

async function revision(source) {
  const bytes = await readFile(new URL(`../${source}`, import.meta.url));
  const sha256 = digest('sha256', bytes);
  const key = versionKey(filename, sha256);
  keys.add(key);
  return { bytes, asset: { key, sha256, md5: digest('md5', bytes), size: bytes.length } };
}

async function deployAudio(revision, checksum = revision.asset.md5) {
  await writeFile(join(root, filename), revision.bytes);
  await writeFile(join(runtime, 'audio.json'), JSON.stringify({ [filename]: { ...revision.asset, md5: checksum } }));
  return syncAudio(root, client);
}

async function verifyObject({ asset }) {
  const object = await request(GetObjectCommand, asset.key);
  const bytes = await object.Body.transformToByteArray();
  assert.equal(bytes.length, asset.size);
  assert.equal(digest('sha256', bytes), asset.sha256);
}

const absent = error => error.$metadata?.httpStatusCode === 404;

try {
  await mkdir(runtime);
  const original = await revision('left-field.mp3');
  const update = await revision('prom-night.mp3');
  await assert.rejects(deployAudio(original, '0'.repeat(32)), error =>
    error.$metadata?.httpStatusCode === 400 && /digest|checksum|md5/i.test(`${error.name} ${error.message}`));
  await assert.rejects(request(HeadObjectCommand, original.asset.key), absent);
  console.log('R2 rejected an incorrect upload checksum and stored no object.');

  assert.deepEqual(await deployAudio(original), { uploaded: 1, skipped: 0 });
  assert.deepEqual(await deployAudio(update), { uploaded: 1, skipped: 0 });
  assert.deepEqual(await deployAudio(update), { uploaded: 0, skipped: 1 });
  await verifyObject(update);
  assert.deepEqual(await deployAudio(original), { uploaded: 0, skipped: 1 });
  await verifyObject(original);
  console.log('Both R2 revisions matched source SHA-256; the rollback reused the original object.');
} finally {
  try {
    for (const key of keys) {
      await request(DeleteObjectCommand, key);
      await assert.rejects(request(HeadObjectCommand, key), absent);
    }
    console.log('Removed the private R2 audit objects.');
  } finally {
    await rm(root, { recursive: true, force: true });
    client.destroy();
  }
}
