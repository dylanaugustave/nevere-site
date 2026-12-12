import { copyFile, lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apiRoutes, audioFiles, copiedFiles, staticFiles } from './assets.mjs';
import { loadCatalog } from './catalog.mjs';
import { renderCatalog } from './render.mjs';

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const output = join(root, 'cloudflare-dist');
const runtime = join(root, '.cloudflare-runtime');
const catalog = await loadCatalog(root);
const pages = await renderCatalog(root, catalog);
const routes = { version: 1, include: [...audioFiles.map(file => `/${file}`), ...apiRoutes], exclude: [] };
if (routes.include.length > 100) throw new Error('Pages supports up to 100 Functions route rules.');
const staging = await mkdtemp(join(root, '.cloudflare-build-'));

try {
  for (const path of copiedFiles) {
    const source = join(root, path);
    if (!(await lstat(source)).isFile() || await realpath(source) !== source) {
      throw new Error(`Expected a regular file in the checkout: ${path}`);
    }
    const destination = join(staging, path);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(source, destination);
  }

  for (const [path, content] of pages) {
    const destination = join(staging, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, content);
  }

  await writeFile(join(staging, '_routes.json'), `${JSON.stringify(routes, null, 2)}\n`);
  await mkdir(runtime, { recursive: true });
  await writeFile(join(runtime, 'audio.json'), `${JSON.stringify(catalog.manifest, null, 2)}\n`);

  await rm(output, { recursive: true, force: true });
  await rename(staging, output);
  console.log(`Built cloudflare-dist with ${staticFiles.length} allowlisted files, ${audioFiles.length} R2 routes and ${apiRoutes.length} API routes.`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
