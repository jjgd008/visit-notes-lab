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

const {classify} = await import('../dist/intent.js');
for (const [phrase, expect] of [
  ['What do I bring to my very first doctor appointment?', 'visit'],
  ['I am seeing a new doctor for a checkup.', 'visit'],
  ['Going back to check progress after the last visit.', 'follow'],
  ['I need some ideas for a follow-up with my doctor.', 'follow'],
  ['I have a screening coming up. What can I ask?', 'test'],
  ['I want to ask when lab results will be ready.', 'test'],
  ['Tell me a joke about cars.', null],
  ['xyzzy zorch', null],
]) test('classifies held-out prompt: '+phrase, () => assert.equal(classify(phrase),expect));

import {createHostedGuide,createHandler} from '../dist/server/index.js';
test('hosted output is original, and a follow-up sends only predefined intent',async()=>{
  const calls=[];
  const ai=createHostedGuide('test',async (url,opts)=>{
    calls.push(JSON.parse(opts.body));
    return Response.json({model:'google/gemma-4-31b-it:free',choices:[{message:{content:'When can I call the clinic?\nWho is my point of contact?'}}]});
  });
  const handler=createHandler({}, {visit:['Prepared response?']}, ai);
  const request=(data)=>handler.fetch(new Request(base+'/api/questions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}));
  assert.equal((await request({scenario:'visit',intent:'next',message:'private text'})).status,400);
  assert.equal((await request({scenario:'visit',intent:'__proto__'})).status,400);
  assert.equal(calls.length,0);
  const answer=await (await request({scenario:'visit',intent:'next'})).json();
  assert.equal(answer.mode,'hosted');
  assert.equal(answer.reply,'• When can I call the clinic?\n• Who is my point of contact?');
  assert.match(calls[0].messages[1].content,/additional questions about logistics/);
  assert.equal(calls[0].model,'google/gemma-4-31b-it:free');
});
test('rejects advice-like model output and falls back to the prepared guide',async()=>{
  const seen=[];
  const ai=createHostedGuide('test',async (url,opts)=>{
    seen.push(JSON.parse(opts.body).model);
    return Response.json({choices:[{message:{content:'What dosage should I use?\nWhen should I stop taking it?\nWhat treatment should I start?'}}]});
  });
  const handler=createHandler({}, {visit:['What should I bring?']}, ai);
  const r=await handler.fetch(new Request(base+'/api/questions',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"scenario":"visit"}'}));
  const data=await r.json();
  assert.equal(data.mode,'guide');
  assert.equal(data.reply,'• What should I bring?');
  assert.deepEqual(seen,['google/gemma-4-31b-it:free','nvidia/nemotron-3.5-lightning:free']);
});

import {localReply} from '../dist/conversation.js';
test('the exact typed greeting receives a natural reply',()=>assert.match(localReply('hi slop',null),/^Hey!/));
test('the same follow-up uses the current scenario',()=>{
  assert.match(localReply('what else should I ask?', 'test'), /hear about the results/);
  assert.match(localReply('what else should I ask?', 'follow'), /keep track of/);
  assert.equal(localReply('what else should I ask?', null), null);
});
test('sensitive requests do not enter the local small-talk branch',()=>{
  for (const input of ['hi, chest pain', 'hi, what dose should I take?', 'what do these results mean?'])
    assert.equal(localReply(input,'test'),null);
});
test('chat UI serves the local conversation module', async ()=>{
  const res = await app.fetch(new Request(base+'/conversation.js'));
  assert.equal(res.status,200);
  assert.match(await res.text(), /export function localReply/);
});

test('direct chat requires consent, blocks personal details, and returns the model reply', async ()=>{
  const sent=[];
  const handler=createHandler({}, {}, null, async m=>{sent.push(m);return {reply:'Hey! What are you working on?',model:'example:free'};});
  const post=(data)=>handler.fetch(new Request(base+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}));
  assert.equal((await post({message:'hi',consent:false})).status,400);
  assert.equal((await post({message:'name@example.com',consent:true})).status,422);
  assert.deepEqual(await (await post({message:'hi slop',consent:true})).json(),{reply:'Hey! What are you working on?',model:'example:free',mode:'hosted'});
  assert.deepEqual(sent,['hi slop']);
});

test('chat shows the OpenRouter disclosure without a toggle',async()=>{
  const html=await (await get('/chat.html')).text();
  assert.match(html,/id="chat-privacy">Send shares your message with OpenRouter/);
  assert.doesNotMatch(html,/chat-consent|fictional use only|no medical advice/i);
  const js=await (await get('/app.js')).text();
  assert.doesNotMatch(js,/chat-consent|fictional scenarios only|no medical advice/i);
});

test('judge-facing links, model attribution, and source credits are accessible',async()=>{
  const model=await (await get('/model.html')).text();
  assert.match(model,/Nemotron 3.5 Lightning through OpenRouter/);
  assert.doesNotMatch(model,/huggingface|Private repository/);
  for(const path of ['/','/chat.html','/model.html','/resources.html']){
    const html=await (await get(path)).text();
    assert.match(html,/resources.html#credits/);
    assert.doesNotMatch(html,/student competition prototype/i);
  }
  const resources=await (await get('/resources.html')).text();
  assert.match(resources,/id="credits"[\s\S]*Developed with AI coding assistance/);
});

test('search supplies source links and rejects personal input or unknown fields', async ()=>{
  const handler=createHandler({}, {}, null, null, async q=>{assert.equal(q,'asthma');return [{title:'Asthma',url:'https://medlineplus.gov/asthma.html'}];});
  const post=(data)=>handler.fetch(new Request(base+'/api/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}));
  assert.equal((await post({query:'a@b.example'})).status,400);
  assert.equal((await post({query:'asthma',url:'https://example.org'})).status,400);
  const result=await (await post({query:'asthma'})).json();
  assert.equal(result.source,'MedlinePlus.gov');
  assert.equal(result.results[0].url,'https://medlineplus.gov/asthma.html');
});

test('hospital finder uses a valid ZIP only and returns directory results',async()=>{
 const handler=createHandler({}, {}, null, null, null, async zip=>{assert.equal(zip,'92882');return [{name:'Test hospital',listing:'https://www.medicare.gov/care-compare/details/hospital/050329/'}];});
 assert.equal((await handler.fetch(new Request(base+'/api/hospitals?zip=nope'))).status,400);
 assert.equal((await handler.fetch(new Request(base+'/api/hospitals?zip=92882&query=extra'))).status,400);
 const r=await handler.fetch(new Request(base+'/api/hospitals?zip=92882'));
 assert.equal((await r.json()).results[0].name,'Test hospital');
});

test('published hospital snapshot returns the verified Corona listing',async()=>{
 const r=await get('/api/hospitals?zip=92882');
 const d=await r.json();
 assert.equal(d.snapshotRetrieved,'2026-12-13');
 assert.ok(d.results.some(x=>x.listing==='https://www.medicare.gov/care-compare/details/hospital/050329/'));
});
