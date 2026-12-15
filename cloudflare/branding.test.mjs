import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
const root = new URL('../', import.meta.url);
const read = path => readFile(new URL(path, root));
test('approved branding PNGs decode at expected sizes', async () => {
  for (const [name,w,h] of [['nevere-icon-v2-32.png',32,32],['nevere-icon-v2-256.png',256,256],['nevere-artwork-v2-512.png',512,512],['nevere-share-v3.png',1200,630]]) {
    const bytes = await read(name);
    assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.equal(bytes.readUInt32BE(16),w); assert.equal(bytes.readUInt32BE(20),h);
    assert.equal(bytes[24],8); assert.equal(bytes[25],3);
    const compressed=[]; let palette;
    for(let i=8;i<bytes.length;){
      const n=bytes.readUInt32BE(i), type=bytes.toString('ascii',i+4,i+8);
      assert.ok(i+n+12<=bytes.length);
      const data=bytes.subarray(i+8,i+8+n);
      if(type==='IDAT') compressed.push(data);
      if(type==='PLTE') palette=data;
      i+=n+12;
    }
    assert.deepEqual([...palette.subarray(0,3)],[13,11,10]);
    assert.deepEqual([...palette.subarray(48,51)],[243,239,232]);
    const pixels=inflateSync(Buffer.concat(compressed));
    assert.equal(pixels.length,(w+1)*h);
    assert.ok(pixels.includes(16),'foreground must be present');
    assert.ok(pixels.every(v=>v<=17),'palette index out of range');
    for(let y=0;y<h;y++) assert.equal(pixels[y*(w+1)],0);
  }
});
test('legacy PNG aliases and current page artwork use updated brand',async()=>{
  for(const [legacy,current] of [['favicon-32.png','nevere-icon-v2-32.png'],['favicon.png','nevere-icon-v2-256.png'],['share-card.png','nevere-share-v3.png']]) assert.deepEqual(await read(legacy),await read(current));
  for(const path of ['cloudflare/templates/home.html','cloudflare/templates/beat.html']){
    const page=(await read(path)).toString();
    assert.ok(page.includes('https://neverebeats.com/nevere-share-v3.png'));
    assert.ok(page.includes('nevere-artwork-v2-512.png'));
    assert.ok(page.includes('nevere-icon-v2-256.png'));
  }
});

test('wordmark uses cubic curves and versioned assets', async () => {
  const master=await read('nevere-wordmark.svg');
  assert.deepEqual(master,await read('nevere-wordmark-v3.svg'));
  assert.match(master.toString(), /\bC\d+ \d+/);
  for(const path of ['cloudflare/templates/home.html','cloudflare/templates/beat.html']) {
    assert.ok((await read(path)).toString().includes('/nevere-wordmark-v3.svg'));
  }
});
