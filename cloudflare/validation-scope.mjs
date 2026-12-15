import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const asset = /^(?:nevere-(?:wordmark|nv)(?:-v[0-9]+)?\.svg|nevere-(?:share|artwork|icon)-v[0-9]+(?:-[0-9]+)?\.png|favicon(?:-32)?\.png|share-card\.png)$/;
const templates = new Set(['cloudflare/templates/home.html','cloudflare/templates/beat.html','terms.html','404.html','contact-sent.html']);
// Only replace known image URL references. Every other byte of the markup,
// CSS and JS must be identical. Arbitrary JavaScript changes stay full-risk.
function normalizeRefs(s) {
  return s.replace(/(["'])(https:\/\/neverebeats\.com)?\/((?:nevere-(?:wordmark|nv)(?:-v[0-9]+)?\.svg|nevere-(?:share|artwork|icon)-v[0-9]+(?:-[0-9]+)?\.png|favicon(?:-32)?\.png|share-card\.png))\1/g,
    (match,quote,host,name) => quote+(host||'')+'/'+name.replace(/-v[0-9]+(?=\.|-[0-9]+\.)/,'-VERSION')+quote);
}
function normalizeAssets(s) {
  // Ignore only complete allowlist entries for known brand image files.
  return s.split('\n').filter(line => {
    const m = line.match(/^  '([^']+)',$/);
    return !m || !asset.test(m[1]);
  }).join('\n');
}
export function cosmeticOnly(changes, read) {
  if (!changes.length) return false;
  return changes.every(path => {
    if (asset.test(path)) return true;
    if (!templates.has(path) && path !== 'cloudflare/assets.mjs') return false;
    const before = read('before',path), after = read('after',path);
    if (typeof before !== 'string' || typeof after !== 'string') return false;
    const normalize = templates.has(path) ? normalizeRefs : normalizeAssets;
    return normalize(before) === normalize(after);
  });
}
async function main() {
  let mode = 'full';
  try {
    const base = process.env.PRODUCTION_SHA;
    const head = process.env.GITHUB_SHA;
    if (!/^[a-f0-9]{40}$/.test(base||'') || !/^[a-f0-9]{40}$/.test(head||'')) throw Error('No verified production baseline');
    const git = (...args) => execFileSync('git',args,{encoding:'utf8',maxBuffer:8*1024*1024});
    const changes = git('diff','--no-renames','--name-only','-z',base,head,'--').split('\0').filter(Boolean);
    const read = (side,path) => git('show',(side==='before'?base:head)+':'+path);
    if (cosmeticOnly(changes,read)) mode='cosmetic';
    console.log('Changed paths:', JSON.stringify(changes));
  } catch (error) {
    console.log('Conservative full validation fallback:',String(error));
  }
  console.log('Validation mode:',mode);
  appendFileSync(process.env.GITHUB_OUTPUT,'mode='+mode+'\n');
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await main();
