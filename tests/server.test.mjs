import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPreviewServer} from '../serve.mjs';
test('preview serves only application assets and survives invalid requests',async()=>{
 const server=createPreviewServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port;
 try{
  for(const route of ['/','/index.html','/styles.css','/packing-core.js','/view3d.js','/app.js'])assert.equal((await fetch(base+route)).status,200);
  for(const route of ['/README.md','/serve.mjs','/../packing-secret/test','/%2e%2e%2fpacking-secret/test'])assert.equal((await fetch(base+route)).status,404);
  assert.equal((await fetch(base+'/%E0%A4%A')).status,400);
  assert.equal((await fetch(base,{method:'POST'})).status,405);
  assert.equal((await fetch(base,{method:'HEAD'})).status,200);
  assert.equal((await fetch(base)).status,200);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
