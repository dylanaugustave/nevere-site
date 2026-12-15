import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { copiedFiles, catalog } from './assets.mjs';
const origin=new URL(process.argv[2]);
assert.match(origin.origin,/^https:\/\/[a-f0-9]{8}\.nevere-audio-check-10ab549\.pages\.dev$/);
const root=new URL('../',import.meta.url);
const images=copiedFiles.filter(x=>/^(?:nevere-.*\.(?:png|svg)|favicon(?:-32)?\.png|share-card\.png)$/.test(x));
for(const name of images){
  const response=await fetch(new URL('/'+name,origin),{redirect:'error',signal:AbortSignal.timeout(15000)});
  assert.equal(response.status,200,name);
  assert.match(response.headers.get('content-type')||'',name.endsWith('.png')?/^image\/png/:/^image\/svg\+xml/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),await readFile(new URL(name,root)),name);
}
for(const path of ['/','/beats/'+catalog[0]+'/','/terms']){
  const response=await fetch(new URL(path,origin),{redirect:'error',signal:AbortSignal.timeout(15000)});
  assert.equal(response.status,200,path);
  const html=await response.text();
  for(const match of html.matchAll(/(?:src|href|content)=["'](?:https:\/\/neverebeats\.com)?\/(nevere-[^"'\s]+\.(?:png|svg)|favicon(?:-32)?\.png|share-card\.png)["']/g)){
    assert.ok(images.includes(match[1]),path+': '+match[1]);
  }
}
console.log('Verified deployed branding bytes and page references:',images.length);
