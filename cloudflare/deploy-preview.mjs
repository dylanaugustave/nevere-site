import { execFileSync, spawnSync } from 'node:child_process';
import { appendFile, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { audioBucket, createR2Client, syncAudio } from './sync-r2.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = 'nevere-audio-check-10ab549';
const branch = process.argv[2] ?? 'migration/cloudflare';
if (!['migration/cloudflare', 'phase3-catalog-test'].includes(branch)) throw new Error('Only isolated Pages preview branches are supported.');
const {
  CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_PAGES_TOKEN: pagesToken,
  CLOUDFLARE_PREVIEW_D1_ID: databaseId, WRANGLER_BIN: wrangler,
} = process.env;
if (!/^[a-f0-9-]{36}$/i.test(databaseId ?? '') || !pagesToken) {
  throw new Error('Set CLOUDFLARE_PREVIEW_D1_ID and CLOUDFLARE_PAGES_TOKEN to the isolated preview credentials.');
}
const r2 = createR2Client();

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
if (git('status', '--porcelain')) throw new Error('Deploy from a clean Git checkout.');
const commit = git('rev-parse', 'HEAD');
if (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== commit) throw new Error('Checkout differs from the workflow SHA.');

const buildEnv = { ...process.env };
delete buildEnv.CLOUDFLARE_PAGES_TOKEN;
delete buildEnv.CLOUDFLARE_R2_ACCESS_KEY_ID;
delete buildEnv.CLOUDFLARE_R2_SECRET_ACCESS_KEY;
const env = { ...buildEnv, CLOUDFLARE_API_TOKEN: pagesToken, WRANGLER_SEND_METRICS: 'false' };
const [command, prefix] = wrangler ? [wrangler, []] : ['npx', ['--yes', 'wrangler@4.173.1']];

// Check the remote target before uploading any objects. Project names and environments
// are not taken on trust from a runner setting or workflow input.
const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${project}`;
const response = await fetch(endpoint, {
  headers: { Authorization: `Bearer ${pagesToken}` }, redirect: 'error', signal: AbortSignal.timeout(15000),
});
const remote = await response.json();
if (!response.ok || remote.result?.name !== project || remote.result.production_branch !== 'phase1-unpublished') {
  throw new Error(`Could not verify the isolated Pages project and production branch (HTTP ${response.status}).`);
}
const secret = remote.result.deployment_configs?.preview?.env_vars?.REQUEST_RATE_SECRET;
if (!secret || secret.type !== 'secret_text') throw new Error('The isolated Pages Preview environment needs REQUEST_RATE_SECRET.');

execFileSync(process.execPath, ['cloudflare/build.mjs'], { cwd: root, env: buildEnv, stdio: 'inherit' });
await syncAudio(root, r2);
const stage = await mkdtemp(join(tmpdir(), 'nevere-preview-'));
try {
  await mkdir(join(stage, 'cloudflare'));
  for (const path of ['cloudflare-dist', 'functions', '.cloudflare-runtime', 'catalog.json',
    'cloudflare/assets.mjs', 'cloudflare/request.mjs', 'cloudflare/audio-version.mjs']) {
    await cp(join(root, path), join(stage, path), { recursive: true });
  }
  await writeFile(join(stage, 'wrangler.jsonc'), JSON.stringify({
    name: project, pages_build_output_dir: './cloudflare-dist', compatibility_date: '2026-12-01',
    env: { preview: {
      r2_buckets: [{ binding: 'BEAT_AUDIO', bucket_name: audioBucket }],
      d1_databases: [{ binding: 'SITE_DB', database_name: 'nevere-phase2-validation', database_id: databaseId }],
    } },
  }, null, 2));
  const upload = spawnSync(command, [...prefix, 'pages', 'deploy', 'cloudflare-dist', '--project-name', project,
    '--branch', branch, '--commit-hash', commit, '--commit-message', git('log', '-1', '--format=%s'), '--commit-dirty=false'],
  { cwd: stage, env, encoding: 'utf8', timeout: 180000 });
  process.stdout.write(upload.stdout ?? '');
  process.stderr.write(upload.stderr ?? '');
  if (upload.error) throw upload.error;
  if (upload.status !== 0) throw new Error(`Pages deployment failed with exit code ${upload.status}.`);
  const url = upload.stdout.match(/Take a peek over at (https:\/\/[a-f0-9]{8}\.nevere-audio-check-10ab549\.pages\.dev)\b/)?.[1];
  if (!url) throw new Error('Pages did not report an isolated deployment URL.');
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `url=${url}\n`);
  console.log(`Verified deployment URL: ${url}`);
} finally {
  await rm(stage, { recursive: true, force: true });
}
