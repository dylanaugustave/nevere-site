import { copyFile, lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apiRoutes, audioFiles, staticFiles } from './assets.mjs';

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const output = join(root, 'cloudflare-dist');
const staging = await mkdtemp(join(root, '.cloudflare-build-'));

try {
  for (const path of staticFiles) {
    const source = join(root, path);
    if (!(await lstat(source)).isFile() || await realpath(source) !== source) {
      throw new Error(`Expected a regular file in the checkout: ${path}`);
    }
    const destination = join(staging, path);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(source, destination);
  }

  const routes = { version: 1, include: [...audioFiles.map(file => `/${file}`), ...apiRoutes], exclude: [] };
  await writeFile(join(staging, '_routes.json'), `${JSON.stringify(routes, null, 2)}\n`);

  await rm(output, { recursive: true, force: true });
  await rename(staging, output);
  console.log(`Built cloudflare-dist with ${staticFiles.length} allowlisted files, ${audioFiles.length} R2 routes and ${apiRoutes.length} API routes.`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
