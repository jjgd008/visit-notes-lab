import {test} from 'node:test';
import assert from 'node:assert/strict';
import app from '../dist/server/index.js';
const base = 'https://visit-notes.test';
const get = (path, options) => app.fetch(new Request(base+path, options));
const submit = (body, headers = {}) => get('/api/questions', {
  method:'POST', headers:{'Content-Type':'application/json',...headers}, body
});
for (const [scenario, keyword] of [['visit','visit summary'],['follow','checking at this visit'],['test','test meant to show']]) {
  test('serves labeled '+scenario+' questions', async () => {
    const r = await submit(JSON.stringify({scenario}));
    assert.equal(r.status,200);
    assert.equal(r.headers.get('cache-control'),'no-store');
    const d = await r.json();
    assert.equal(d.mode,'guide');
    assert.ok(d.reply.includes(keyword));
    assert.ok(d.source.startsWith('https://medlineplus.gov/'));
  });
}
test('reports guide mode honestly', async () => {
  assert.deepEqual(await (await get('/api/status')).json(),{mode:'guide',connected:false});
});
test('checks all pages, assets, and the source ZIP', async () => {
  for (const page of ['/','/chat.html','/model.html','/resources.html','/app.js','/style.css','/visit-notes-lab-source.zip']) {
    const r = await get(page);
    assert.equal(r.status,200,page);
    assert.ok((await r.arrayBuffer()).byteLength > 100,page);
  }
  assert.equal((await get('/404')).status,404);
});
test('rejects malformed JSON, unknown or inherited scenario, and extra text', async () => {
  for (const body of ['{','null','[]','{"scenario":"help"}','{"scenario":"__proto__"}','{"scenario":"visit","message":"sample text"}'])
    assert.equal((await submit(body)).status,400,body);
});
test('checks origin, media type, method, and body size', async () => {
  assert.equal((await submit('{"scenario":"test"}',{Origin:base})).status,200);
  assert.equal((await submit('{"scenario":"test"}',{Origin:'https://other.test'})).status,403);
  assert.equal((await submit('{}',{'Content-Type':'text/plain'})).status,415);
  assert.equal((await get('/api/questions')).status,405);
  assert.equal((await submit(' '.repeat(257))).status,413);
});
