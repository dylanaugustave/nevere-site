import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { versionKey } from './audio-version.mjs';
import { createR2Client, syncAudio, verifyAudio } from './sync-r2.mjs';

const accountId = 'a'.repeat(32);
const file = 'qa.mp3';
const bytes = Buffer.from('replacement audio');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const md5 = createHash('md5').update(bytes).digest('hex');
const updated = { key: versionKey(file, sha256), sha256, md5, size: bytes.length };
const previous = { key: file, size: 1, md5: '1'.repeat(32) };

function mockR2(t, responses) {
  const client = createR2Client({
    CLOUDFLARE_ACCOUNT_ID: accountId,
    CLOUDFLARE_R2_ACCESS_KEY_ID: 'example-access-id',
    CLOUDFLARE_R2_SECRET_ACCESS_KEY: 'example-secret-key',
  });
  const calls = t.mock.method(client.config.requestHandler, 'handle', async request => {
    assert.equal(request.hostname, `${accountId}.r2.cloudflarestorage.com`);
    assert.match(request.headers.authorization, /^AWS4-HMAC-SHA256 Credential=example-access-id\/\d{8}\/auto\/s3\/aws4_request,/);
    assert.ok(responses.length, `Unexpected request: ${request.method} ${request.path}`);
    const { body = '', headers = {} } = responses.shift();
    return { response: { statusCode: 200, headers, body: Readable.from([Buffer.from(body)]) } };
  });
  return { client, calls: () => calls.mock.calls.map(call => call.arguments[0]) };
}

function listing(entries = [], next = '') {
  const objects = entries.map(({ key, md5, size }) =>
    `<Contents><Key>${key}</Key><ETag>"${md5}"</ETag><Size>${size}</Size></Contents>`).join('');
  return { body: `<ListBucketResult><IsTruncated>${Boolean(next)}</IsTruncated>${objects}` +
    `${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ''}</ListBucketResult>` };
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'nevere-r2-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = join(root, '.cloudflare-runtime');
  await mkdir(runtime);
  await writeFile(join(root, file), bytes);
  return { root, setAsset: asset => writeFile(join(runtime, 'audio.json'), JSON.stringify({ [file]: asset })) };
}

test('S3 sync paginates and verifies a conditional, checksum-protected upload', async t => {
  const { root, setAsset } = await fixture(t);
  await setAsset(updated);
  const { client, calls } = mockR2(t, [listing([previous], 'page-2'), listing(), {}, {
    headers: { etag: `"${md5}"`, 'content-length': String(bytes.length) },
  }]);

  assert.deepEqual(await syncAudio(root, client), { uploaded: 1, skipped: 0 });
  const [first, second, upload] = calls();
  assert.equal(first.query['list-type'], '2');
  assert.equal(second.query['continuation-token'], 'page-2');
  assert.deepEqual(calls().map(({ method, path }) => [method, path]), [
    ['GET', '/nevere-audio/'], ['GET', '/nevere-audio/'],
    ['PUT', `/nevere-audio/${updated.key}`], ['HEAD', `/nevere-audio/${updated.key}`],
  ]);
  assert.equal(upload.headers['content-md5'], Buffer.from(md5, 'hex').toString('base64'));
  assert.equal(upload.headers['content-type'], 'audio/mpeg');
  assert.equal(upload.headers['if-none-match'], '*');
  assert.deepEqual(upload.body, bytes);
});

test('S3 sync skips reruns and rollbacks, and aborts if stored bytes fail verification', async t => {
  const { root, setAsset } = await fixture(t);
  const { client, calls } = mockR2(t, [listing([previous, updated]), listing([previous, updated]),
    listing([previous]), {}, { headers: { etag: 'different', 'content-length': String(bytes.length) } }]);

  await setAsset(updated);
  assert.deepEqual(await syncAudio(root, client), { uploaded: 0, skipped: 1 });
  await setAsset(previous);
  assert.deepEqual(await syncAudio(root, client), { uploaded: 0, skipped: 1 });
  await setAsset(updated);
  await assert.rejects(syncAudio(root, client), /R2 did not confirm the bytes for qa.mp3/);
  assert.deepEqual(calls().map(({ method }) => method), ['GET', 'GET', 'GET', 'PUT', 'HEAD']);
});

test('production audio verification only reads and rejects release objects that are missing or different', async t => {
  const { root, setAsset } = await fixture(t);
  await setAsset(updated);
  const { client, calls } = mockR2(t, [listing([updated]), listing([previous]), listing([{ ...updated, size: 1 }])]);
  assert.equal(await verifyAudio(root, client), 1);
  await assert.rejects(verifyAudio(root, client), /missing 1 release objects/);
  await assert.rejects(verifyAudio(root, client), /different bytes/);
  assert.deepEqual(calls().map(({ method }) => method), ['GET', 'GET', 'GET']);
});
