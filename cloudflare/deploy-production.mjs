import { execFileSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { audioBucket, createR2Client, verifyAudio } from './sync-r2.mjs';

const project = 'nevere-site-production';
const branch = 'release/cloudflare';
const root = fileURLToPath(new URL('../', import.meta.url));
const {
  CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_PRODUCTION_D1_ID: databaseId,
  CLOUDFLARE_PAGES_TOKEN: pagesToken, GITHUB_OUTPUT: githubOutput, GITHUB_SHA: githubSha,
} = process.env;
if (process.env.GITHUB_REF !== `refs/heads/${branch}` || !githubSha || !githubOutput) {
  throw new Error(`Use the production workflow on ${branch}.`);
}
if (!pagesToken || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(databaseId ?? '')) {
  throw new Error('Set CLOUDFLARE_PAGES_TOKEN and CLOUDFLARE_PRODUCTION_D1_ID in the production GitHub environment.');
}

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const commit = git('rev-parse', 'HEAD');
if (commit !== githubSha || git('status', '--porcelain')) throw new Error('Expected a clean checkout of the selected release SHA.');
const remoteTip = () => git('ls-remote', '--exit-code', 'origin', `refs/heads/${branch}`).split(/\s/, 1)[0];
if (remoteTip() !== commit) throw new Error('The selected release is no longer the release branch tip.');

const r2 = createR2Client();
const buildEnv = { ...process.env };
delete buildEnv.CLOUDFLARE_API_TOKEN;
delete buildEnv.CLOUDFLARE_PAGES_TOKEN;
delete buildEnv.CLOUDFLARE_R2_ACCESS_KEY_ID;
delete buildEnv.CLOUDFLARE_R2_SECRET_ACCESS_KEY;

const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${project}`;
const response = await fetch(endpoint, {
  headers: { Authorization: `Bearer ${pagesToken}` }, redirect: 'error', signal: AbortSignal.timeout(15000),
});
const { result } = await response.json();
if (!response.ok || result?.name !== project || result.production_branch !== branch || result.source) {
  throw new Error(`Could not verify the production Direct Upload project (HTTP ${response.status}).`);
}
const config = result.deployment_configs?.production;
if (config?.d1_databases?.SITE_DB?.id !== databaseId || config.r2_buckets?.BEAT_AUDIO?.name !== audioBucket ||
    config.env_vars?.REQUEST_RATE_SECRET?.type !== 'secret_text' || config.compatibility_date !== '2026-12-01') {
  throw new Error('Production Pages bindings, encrypted rate secret or compatibility date differ from the expected configuration.');
}

execFileSync(process.execPath, ['cloudflare/build.mjs'], { cwd: root, env: buildEnv, stdio: 'inherit' });
try {
  console.log(`Verified ${await verifyAudio(root, r2)} release audio objects with read-only R2 access.`);
} finally {
  r2.destroy();
}
if (remoteTip() !== commit) throw new Error('The release branch advanced during validation.');

const env = { ...buildEnv, CLOUDFLARE_API_TOKEN: pagesToken, WRANGLER_SEND_METRICS: 'false' };
const output = execFileSync('npx', ['--yes', 'wrangler@4.173.1', 'pages', 'deploy', 'cloudflare-dist',
  '--project-name', project, '--branch', branch, '--commit-hash', commit, '--commit-dirty=false'],
{ cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 180000 });
process.stdout.write(output);
const url = output.match(/https:\/\/[a-f0-9]{8}\.nevere-site-production\.pages\.dev\b/)?.[0];
if (!url) throw new Error('Pages did not report the expected immutable production deployment URL.');
await appendFile(githubOutput, `url=${url}\n`);
