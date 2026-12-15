import test from 'node:test';
import assert from 'node:assert/strict';
import { cosmeticOnly } from './validation-scope.mjs';
const home='cloudflare/templates/home.html';
const assets='cloudflare/assets.mjs';
const noRead=()=>{throw Error('unexpected read')};
const reader=(before,after)=>(side)=>side==='before'?before:after;
test('cosmetic scope admits only known assets and version-only references',()=>{
  assert.equal(cosmeticOnly(['nevere-wordmark-v4.svg','nevere-share-v4.png'],noRead),true);
  assert.equal(cosmeticOnly([home],reader('<img src="/nevere-wordmark-v3.svg">','<img src="/nevere-wordmark-v4.svg">')),true);
  assert.equal(cosmeticOnly([assets],reader("  'nevere-share-v3.png',\n  'robots.txt',","  'nevere-share-v3.png',\n  'nevere-share-v4.png',\n  'robots.txt',")),true);
});
test('unknown, functional, empty and mixed changes require full validation',()=>{
  for(const path of ['catalog.json','airtime.mp3','functions/[file].js','.github/workflows/cloudflare-preview.yml','cloudflare/branding.test.mjs','_headers','arbitrary.svg']) assert.equal(cosmeticOnly([path],noRead),false);
  assert.equal(cosmeticOnly([],noRead),false);
  assert.equal(cosmeticOnly(['nevere-share-v4.png','catalog.json'],noRead),false);
  assert.equal(cosmeticOnly([home],reader('<script>play()</script>','<script>pause()</script>')),false);
  assert.equal(cosmeticOnly([home],reader('<img src="/nevere-wordmark-v3.svg">','<img src="/evil.svg">')),false);
  assert.equal(cosmeticOnly([assets],reader("  'robots.txt',","  'other.txt',")),false);
});
