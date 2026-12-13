import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {Readable} from 'node:stream';
const endpoint = 'https://openrouter.ai/api/v1/chat/completions';
const gemma = 'google/gemma-4-31b-it:free';
const lightning = 'nvidia/nemotron-3.5-lightning:free';
const builtInScenarios = {
  visit: 'A fictional patient is preparing for their first routine visit.',
  follow: 'A fictional patient is preparing for a scheduled follow-up appointment.',
  test: 'A fictional patient wants to prepare questions before a routine laboratory test.',
};
const visitIntents = {
  start: 'Write three useful starter questions.',
  next: 'Write two additional questions about logistics or what happens afterward, not general opening questions.',
  prepare: 'Write two questions the patient could ask the clinic about how to get ready.',
  wording: 'Write two natural ways a patient could phrase their first question at the appointment.',
  explain: 'Write two plain-language clarification questions about what happens next and whom to contact.',
};
export function createHostedGuide(key, send = fetch) {
  const cache = new Map();
  if (!key) return null;
  return async (scenario,intent='start')=>{
    if (!Object.hasOwn(builtInScenarios,scenario)||!Object.hasOwn(visitIntents,intent)) return null;
    const slot=scenario+':'+intent;
    if (cache.has(slot)) return cache.get(slot);
    const task=(async()=>{
      for(const model of [gemma,lightning]) {
        try {
          const response=await send(endpoint,{
            method:'POST',redirect:'error',signal:AbortSignal.timeout(8500),
            headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
            body:JSON.stringify({
              model,temperature:0.2,max_tokens:220,reasoning:{enabled:false},
              messages:[
                {role:'system',content:'You help a fictional patient rehearse speaking with clinic staff. Write original short questions from the patient to the clinic. Use only general visit logistics, communication, timing, preparation, expectations, or receiving a visit summary. Do not diagnose, recommend treatment, give clinical instructions, invent patient details, or add links. Output only the requested questions, one per line, each ending in a question mark. No headings or explanations.'},
                {role:'user',content:builtInScenarios[scenario]+' '+visitIntents[intent]},
              ],
            }),
          });
          if(!response.ok) {
            console.info('[visit-model] upstream HTTP',response.status,model);
            if(response.status===401) return null;
            continue;
          }
          const data=await response.json();
          const content=data.choices?.[0]?.message?.content;
          const lines=typeof content==='string'?content.trim().split(/\r?\n/).filter(Boolean).map(x=>x.trim().replace(/^(?:[-*•]|\d+[.)])\s+/,'')):[];
          const unsafe=/https?:|www\.|\d+(?:\.\d+)?\s*(?:mg|mcg|ml)\b|\b(?:diagnos\w*|dosage|prescrib\w*|medication|surgery|treatment|fasting|skip|stop taking|ignore|cure)\b/i;
          if(lines.length!==(intent==='start'?3:2) || new Set(lines.map(x=>x.toLowerCase())).size!==lines.length ||
              !lines.every(x=>x.length>=12&&x.length<=160&&/^[A-Z][^?<>]*\?$/.test(x)&&!unsafe.test(x))) {
            console.info('[visit-model] output failed question validation',model,scenario,intent);
            continue;
          }
          const actual=typeof data.model==='string'&&/^[a-z0-9./:_-]{1,90}$/i.test(data.model)?data.model:model;
          return {reply:lines.map(x=>'• '+x).join('\n'),model:actual};
        } catch(error) {
          console.info('[visit-model] request did not complete',model,error?.name==='TimeoutError'?'timeout':'transport');
        }
      }
      return null;
    })();
    cache.set(slot,task);
    const answer=await task;
    if(!answer) setTimeout(()=>cache.delete(slot),30000).unref?.();
    return answer;
  };
}

const privateText = /(?:\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|\b\d{3}[- ]\d{2}[- ]\d{4}\b|\b(?:\+?1[-. ]?)?(?:\(\d{3}\)|\d{3})[-. ]?\d{3}[-. ]?\d{4}\b|\b(?:chest pain|cannot breathe|trouble breathing|stroke|suicid\w*|kill myself|overdose|unconscious|severe bleeding|my (?:symptoms|diagnosis|medical record)|dosage|prescrib\w*|should i take)\b)/i;
export function createOpenChat(key, send=fetch) {
  if(!key) return null;
  let active=0;
  return async (message)=>{
    if(active>=4) return {error:'busy'};
    active++;
    let lastStatus;
    try {
      for(const model of [lightning,gemma]) {
        try {
          const response=await send(endpoint,{
            method:'POST',redirect:'error',signal:AbortSignal.timeout(9000),
            headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
            body:JSON.stringify({model,temperature:0.5,max_tokens:280,reasoning:{enabled:false},messages:[
              {role:'system',content:'You are the Visit Notes Lab demo assistant. Reply naturally and directly to greetings, everyday questions, and requests for fictional visit preparation. Be concise. Don’t provide medical diagnosis, interpret personal results, recommend treatments or dosages, or request identifying information. For a health decision, refer the user to a qualified clinician; for immediate danger advise contacting local emergency services. Do not invent capabilities, and do not claim to have taken an action outside this chat.'},
              {role:'user',content:message}
            ]})
          });
          if(!response.ok) {
            lastStatus=response.status;
            console.info('[visit-chat] upstream HTTP',lastStatus,model);
            if(lastStatus===401) break;
            continue;
          }
          const data=await response.json();
          const reply=data.choices?.[0]?.message?.content?.trim();
          if(typeof reply==='string'&&reply.length>0&&reply.length<=2500)
            return {reply,model:typeof data.model==='string'&&/^[a-z0-9./:_-]{1,90}$/i.test(data.model)?data.model:model};
        } catch { console.info('[visit-chat] upstream unavailable',model); }
      }
      return {error:lastStatus===401?'key':lastStatus===429?'busy':'unavailable'};
    } finally { active--; }
  };
}

const searchCache=new Map();
let searchMinute=0,searchCount=0;
const plainTitle=s=>s.replace(/&(lt|gt|amp|quot|apos|#39);/g,(_,key)=>({lt:'<',gt:'>',amp:'&',quot:'"',apos:"'",'#39':"'"})[key]).replace(/<[^>]*>/g,'').trim();
function parseSearchResults(xml) {
  const results=[];
  for(const entry of xml.matchAll(/<document\b[^>]*\burl="([^"]+)"[^>]*>([\s\S]*?)<\/document>/g)) {
    try {
      const u=new URL(entry[1]);
      if(u.origin!=='https://medlineplus.gov'||u.username||u.password||!/^\/[a-z0-9/_.-]+\.html$/i.test(u.pathname)||u.search||u.hash) continue;
      const raw=/<content name="title">([\s\S]*?)<\/content>/.exec(entry[2])?.[1];
      const title=raw?plainTitle(raw):'';
      if(title&&title.length<=160&&!results.some(x=>x.url===u.href)) results.push({title,url:u.href});
      if(results.length===5) break;
    } catch {}
  }
  return results;
}
async function searchHealth(query,send=fetch) {
  const normalized=query.toLowerCase().trim().replace(/\s+/g,' ');
  const now=Date.now(), minute=Math.floor(now/60000);
  const cached=searchCache.get(normalized);
  if(cached && cached.expires>now) return cached.results;
  if(minute!==searchMinute){searchMinute=minute;searchCount=0;}
  if(searchCount>=45) throw new Error('Search busy');
  searchCount++;
  const url=new URL('https://wsearch.nlm.nih.gov/ws/query');
  url.search=new URLSearchParams({db:'healthTopics',term:normalized,retmax:'8',tool:'VisitNotesLab'});
  const r=await send(url,{redirect:'error',signal:AbortSignal.timeout(6500)});
  if(!r.ok) throw new Error('Search unavailable');
  const xml=await r.text();
  if(xml.length>600000||!/<nlmSearchResult\b/.test(xml)) throw new Error('Unexpected search response');
  const results=parseSearchResults(xml);
  if(searchCache.size>=180)searchCache.delete(searchCache.keys().next().value);
  searchCache.set(normalized,{expires:now+12*3600000,results});
  return results;
}

function configuredHostedGuide() {
  if(globalThis.process?.argv?.includes('--self-test')) return null;
  const env=globalThis.process?.env;
  return createHostedGuide(env?.OPENROUTER_API_KEY);
}
export function createHandler(assets, guide, hosted = configuredHostedGuide(), openChat = globalThis.process?.argv?.includes('--self-test') ? null : createOpenChat(globalThis.process?.env?.OPENROUTER_API_KEY), search=searchHealth) {
  const baseline = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; img-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'"
  };
  function json(body, status = 200, extra = {}) {
    return Response.json(body, { status, headers: {...baseline, 'Cache-Control':'no-store', ...extra} });
  }
  return {
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === '/api/status') {
        if (request.method !== 'GET') return json({error:'Method not allowed'}, 405, {Allow:'GET'});
        return json({mode:hosted?'hosted':'guide', connected:Boolean(hosted)});
      }
      if(url.pathname==='/api/search') {
        if(request.method!=='POST') return json({error:'Method not allowed'},405,{Allow:'POST'});
        const origin=request.headers.get('Origin');
        if(origin&&origin!==url.origin) return json({error:'Use search on this site'},403);
        if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')||'')) return json({error:'Expected JSON'},415);
        if(Number(request.headers.get('Content-Length'))>500) return json({error:'Search too long'},413);
        let q;
        try {
          const reader=request.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
          let raw='', bytes=0;
          for(;;){
            const {value,done}=await reader.read(); if(done) break;
            if((bytes+=value.byteLength)>500){await reader.cancel();return json({error:'Search too long'},413);}
            raw+=decoder.decode(value,{stream:true});
          }
          const data=JSON.parse(raw+decoder.decode());
          if(!data||Object.keys(data).length!==1||typeof data.query!=='string') throw new Error();
          q=data.query.trim().replace(/\s+/g,' ');
          if(!/^[a-z][a-z0-9 '-]{1,79}$/i.test(q)||/\b(?:my name|i am|i live|my phone|my email|patient id|\d{5,})\b/i.test(q)) throw new Error();
        } catch { return json({error:'Enter a short health topic, without personal details.'},400); }
        try { return json({source:'MedlinePlus.gov',results:await search(q)}); }
        catch { return json({error:'MedlinePlus search is temporarily unavailable.'},503); }
      }
      if (url.pathname === '/api/chat') {
        if(request.method!=='POST') return json({error:'Method not allowed'},405,{Allow:'POST'});
        const origin=request.headers.get('Origin');
        if(origin && origin!==url.origin) return json({error:'Use the demo on this site'},403);
        if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')||'')) return json({error:'Expected JSON'},415);
        if(Number(request.headers.get('Content-Length'))>4096) return json({error:'Message too large'},413);
        let data;
        try {
          const reader=request.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
          let text='', bytes=0;
          for(;;) {
            const {value,done}=await reader.read();
            if(done) break;
            if((bytes+=value.byteLength)>4096){await reader.cancel();return json({error:'Message too large'},413);}
            text+=decoder.decode(value,{stream:true});
          }
          data=JSON.parse(text+decoder.decode());
        } catch { return json({error:'Invalid message'},400); }
        if (!data || Object.keys(data).length!==2 || data.consent!==true ||
            typeof data.message!=='string' || !data.message.trim() || data.message.length>800)
          return json({error:'Enter a message and confirm it can be sent to OpenRouter.'},400);
        if (privateText.test(data.message)) return json({error:'That message may contain private or medical details. It was not sent to OpenRouter.'},422);
        if(!openChat) return json({error:'The hosted model is not configured.'},503);
        const result=await openChat(data.message.trim());
        if(result.error) return json({error:result.error==='key'?'OpenRouter rejected the server key.':result.error==='busy'?'The free models are busy. Try again shortly.':'The model did not answer. Try again shortly.'},503);
        return json({mode:'hosted',...result});
      }
      if (url.pathname === '/api/questions') {
        if (request.method !== 'POST') return json({error:'Method not allowed'}, 405, {Allow:'POST'});
        const origin = request.headers.get('Origin');
        if (origin && origin !== url.origin) return json({error:'Use the demo on this site'}, 403);
        if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) return json({error:'Expected JSON'}, 415);
        if (Number(request.headers.get('Content-Length')) > 256) return json({error:'Request too large'}, 413);
        try {
          const reader = request.body?.getReader();
          if (!reader) throw new Error('Missing body');
          const decoder = new TextDecoder('utf-8', {fatal:true});
          let text = '', length = 0;
          for (;;) {
            const {value, done} = await reader.read();
            if (done) break;
            length += value.byteLength;
            if (length > 256) {
              await reader.cancel();
              return json({error:'Request too large'}, 413);
            }
            text += decoder.decode(value, {stream:true});
          }
          const data = JSON.parse(text + decoder.decode());
          if (!data || typeof data.scenario !== 'string' ||
              !Object.keys(data).every(k=>k==='scenario'||k==='intent') ||
              !Object.hasOwn(guide, data.scenario)) throw new Error('Unknown scenario');
          const intent=Object.hasOwn(data,'intent') ? data.intent : 'start';
          if (typeof intent!=='string' || !Object.hasOwn(visitIntents,intent)) throw new Error('Unknown intent');
          const generated=hosted ? await hosted(data.scenario,intent) : null;
          if (generated) return json({mode:'hosted',model:generated.model,reply:generated.reply});
          return json({
            mode:'guide', reply:guide[data.scenario].map(q=>'• '+q).join('\n'),
            source:'https://medlineplus.gov/talkingwithyourdoctor.html'
          });
        } catch {
          return json({error:'Choose first visit, follow-up, or lab test'}, 400);
        }
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') return json({error:'Method not allowed'}, 405, {Allow:'GET, HEAD'});
      const asset = Object.hasOwn(assets, url.pathname) && assets[url.pathname];
      if (!asset) return json({error:'Not found'}, 404);
      const [type, content, isZip] = asset;
      return new Response(request.method === 'HEAD' ? null :
        isZip ? Uint8Array.from(atob(content), c=>c.charCodeAt(0)) : content, {
        headers:{...baseline, 'Content-Type':type, 'Cache-Control':'no-cache',
          ...(isZip ? {'Content-Disposition':'attachment; filename="visit-notes-lab-source.zip"'} : {})}
      });
    }
  };
}

const app = createHandler({"/index.html":["text/html; charset=utf-8","<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"description\" content=\"A student AI competition prototype for practicing questions before a healthcare visit.\">\n<title>Overview | Visit Notes Lab</title>\n<link rel=\"stylesheet\" href=\"./style.css\">\n\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"site-header\"><div class=\"wrap header-row\">\n<a class=\"brand\" href=\"./\"><span class=\"brand-mark\" aria-hidden=\"true\">+</span>Visit Notes Lab</a>\n<nav aria-label=\"Main navigation\"><a href=\"./index.html\" aria-current=\"page\">Overview</a><a href=\"./chat.html\">Chat</a><a href=\"./model.html\">Model</a><a href=\"./resources.html\">Resources</a></nav>\n</div></header>\n<main class=\"wrap\" id=\"main\">\n<section class=\"hero\"><div>\n<p class=\"kicker\">Appointment preparation</p>\n<h1>Walk in with<br>better questions.</h1>\n<p class=\"lead\">Turn “I don’t know what to ask” into a short list you can bring to your next appointment.</p>\n<div class=\"actions\"><a class=\"button primary\" href=\"./chat.html\">Open chat</a><a class=\"button\" href=\"./model.html\">How it works</a></div>\n</div><aside class=\"paper\">\n<p class=\"kicker\">First visit example</p>\n<h2>Your visit notes</h2>\n<ol><li>What should we talk about first?</li><li>What are the next steps we agreed on?</li><li>Can I get a written visit summary?</li></ol>\n<p class=\"muted\">A sample list you can make your own.</p>\n</aside></section>\n<section class=\"overview\">\n<div><p class=\"kicker\">How it works</p><h2>Start with what’s on your mind.</h2></div>\n<div><p>Get ready for a first visit, a follow-up, or a conversation about an upcoming test. Use the examples to get unstuck, then write the questions in your own words.</p><p>Ask about what to bring, how to follow up, or when to expect results. Save the questions you want to bring to your clinician.</p></div>\n</section></main>\n<footer class=\"wrap\"><span>Visit Notes Lab</span><a href=\"./resources.html#credits\">Sources &amp; credits</a></footer>\n</body></html>",false],"/chat.html":["text/html; charset=utf-8","<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"description\" content=\"A student AI competition prototype for practicing questions before a healthcare visit.\">\n<title>Chat | Visit Notes Lab</title>\n<link rel=\"stylesheet\" href=\"./style.css\">\n<script type=\"module\" src=\"./app.js\"></script>\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"site-header\"><div class=\"wrap header-row\">\n<a class=\"brand\" href=\"./\"><span class=\"brand-mark\" aria-hidden=\"true\">+</span>Visit Notes Lab</a>\n<nav aria-label=\"Main navigation\"><a href=\"./index.html\">Overview</a><a href=\"./chat.html\" aria-current=\"page\">Chat</a><a href=\"./model.html\">Model</a><a href=\"./resources.html\">Resources</a></nav>\n</div></header>\n<main class=\"wrap\" id=\"main\">\n<div class=\"page-intro\"><p class=\"kicker\">Visit assistant</p><h1>Let’s get ready for a visit</h1><p class=\"lead\">Start with a question of your own or choose an example below.</p></div>\n<div class=\"chat-layout\">\n<section class=\"chat\" aria-label=\"Visit preparation chat\">\n<div class=\"chathead\"><div><h2>Chat</h2><p id=\"mode\" role=\"status\">Checking connection…</p></div><button id=\"clear\" type=\"button\">Clear chat</button></div>\n<div id=\"thread\" class=\"thread\" role=\"log\" aria-label=\"Messages\" aria-live=\"polite\">\n<div class=\"bubble bot\"><strong>Visit Notes Lab</strong><p>Hi! What would you like to prepare for?</p></div>\n</div>\n<div class=\"starters\" aria-label=\"Example prompts\">\n<button type=\"button\" class=\"starter\" data-example=\"Help me prepare questions for a first visit.\" data-scenario=\"visit\">First visit</button>\n<button type=\"button\" class=\"starter\" data-example=\"What questions can I bring to a follow-up visit?\" data-scenario=\"follow\">Follow-up visit</button>\n<button type=\"button\" class=\"starter\" data-example=\"What questions can I ask a doctor about a lab test?\" data-scenario=\"test\">Lab test questions</button>\n</div>\n<form id=\"form\"><label for=\"prompt\">Your message</label><div><textarea id=\"prompt\" aria-describedby=\"chat-privacy\" rows=\"2\" maxlength=\"800\" placeholder=\"What should I bring to my first appointment?\" required></textarea><button class=\"primary\" id=\"send\" type=\"submit\">Send</button></div><p class=\"fine\" id=\"chat-privacy\">Send shares your message with OpenRouter. Leave out identifying details and personal health information. For web sources, <a href=\"./resources.html#health-search\">search MedlinePlus</a>.</p></form>\n</section>\n<aside class=\"note\"><p class=\"kicker\">Good to know</p><h2>Get ready for your visit</h2><p>Make a list of questions, organize what you want to cover, or practice how to ask it. Bring health decisions to your clinician.</p><p><a href=\"./model.html\">How the assistant works</a></p><hr><p>In an emergency, call <a href=\"tel:911\">911</a> in the U.S. or your local emergency number. Don’t wait for chat.</p></aside>\n</div></main>\n<footer class=\"wrap\"><span>Visit Notes Lab</span><a href=\"./resources.html#credits\">Sources &amp; credits</a></footer>\n</body></html>",false],"/resources.html":["text/html; charset=utf-8","<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"description\" content=\"A student AI competition prototype for practicing questions before a healthcare visit.\">\n<title>Resources | Visit Notes Lab</title>\n<link rel=\"stylesheet\" href=\"./style.css\">\n\n<script type=\"module\" src=\"./search.js\"></script>\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"site-header\"><div class=\"wrap header-row\">\n<a class=\"brand\" href=\"./\"><span class=\"brand-mark\" aria-hidden=\"true\">+</span>Visit Notes Lab</a>\n<nav aria-label=\"Main navigation\"><a href=\"./index.html\">Overview</a><a href=\"./chat.html\">Chat</a><a href=\"./model.html\">Model</a><a href=\"./resources.html\" aria-current=\"page\">Resources</a></nav>\n</div></header>\n<main class=\"wrap\" id=\"main\">\n<div class=\"page-intro\"><p class=\"kicker\">Visit preparation</p><h1>Resources</h1><p class=\"lead\">Practical guides for your next appointment and a look at how Visit Notes Lab is built.</p></div>\n<section class=\"paper resource-search\" id=\"health-search\"><h2>Search health topics</h2><form id=\"health-search-form\"><label for=\"health-topic\">Topic or keyword</label><div><input id=\"health-topic\" type=\"search\" maxlength=\"80\" placeholder=\"e.g. asthma\" aria-describedby=\"search-privacy\" required><button id=\"health-submit\" class=\"primary\" type=\"submit\">Search</button></div><p class=\"fine\" id=\"search-privacy\">Search sends the topic to MedlinePlus.gov. Don’t include personal information.</p></form><p id=\"search-status\" role=\"status\"></p><ul id=\"search-results\"></ul></section>\n<div class=\"resource-list\">\n<a href=\"https://medlineplus.gov/talkingwithyourdoctor.html\"><strong>Talking with your doctor</strong><span>MedlinePlus · Tips for preparing for an appointment</span></a>\n<a href=\"https://medlineplus.gov/evaluatinghealthinformation.html\"><strong>Evaluating health information</strong><span>MedlinePlus · How to judge health information online</span></a>\n<a href=\"https://www.911.gov/calling-911/\"><strong>Calling 911</strong><span>National 911 Program · Emergency information</span></a>\n<a href=\"./visit-notes-lab-source.zip\" download><strong>Download source code</strong><span>Frontend, hosted API, tests, and local model adapter</span></a>\n</div><section class=\"project-credits\" id=\"credits\" aria-label=\"Project credits\"><h2>Project credits</h2><p>Developed with AI coding assistance. Hosted model responses are provided through OpenRouter.</p></section></main>\n<footer class=\"wrap\"><span>Visit Notes Lab</span><a href=\"./resources.html#credits\">Sources &amp; credits</a></footer>\n</body></html>",false],"/model.html":["text/html; charset=utf-8","<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"description\" content=\"A student AI competition prototype for practicing questions before a healthcare visit.\">\n<title>Model | Visit Notes Lab</title>\n<link rel=\"stylesheet\" href=\"./style.css\">\n\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"site-header\"><div class=\"wrap header-row\">\n<a class=\"brand\" href=\"./\"><span class=\"brand-mark\" aria-hidden=\"true\">+</span>Visit Notes Lab</a>\n<nav aria-label=\"Main navigation\"><a href=\"./index.html\">Overview</a><a href=\"./chat.html\">Chat</a><a href=\"./model.html\" aria-current=\"page\">Model</a><a href=\"./resources.html\">Resources</a></nav>\n</div></header>\n<main class=\"wrap\" id=\"main\">\n<div class=\"page-intro\"><p class=\"kicker\">Project design</p><h1>How it works</h1><p class=\"lead\">A chat assistant that helps turn appointment concerns into questions you can bring with you.</p></div>\n<section class=\"model-grid\" aria-label=\"Architecture and privacy\">\n<div class=\"paper\"><h2>From message to reply</h2><ol><li>Type a question or pick an appointment example.</li><li>A hosted language model writes a reply. The chat names the model that answered.</li><li>Pick the questions you want to bring to your visit.</li></ol><p><a class=\"button primary\" href=\"./chat.html\">Try the assistant</a></p></div>\n<div class=\"note\"><h2>Models and privacy</h2><p>Typed chat uses Nemotron 3.5 Lightning through OpenRouter, with Gemma 4 31B as a fallback. The examples send a preset topic instead of typed text.</p><p>Leave out names, contact information, and personal health details. Use the replies to prepare for a conversation with your clinician.</p></div>\n</section></main>\n<footer class=\"wrap\"><span>Visit Notes Lab</span><a href=\"./resources.html#credits\">Sources &amp; credits</a></footer>\n</body></html>",false],"/style.css":["text/css; charset=utf-8",":root{color-scheme:dark;--page:#111619;--card:#1a2226;--wash:#202a2f;--line:#374449;--ink:#f2f5f2;--muted:#b9c8c6;--accent:#c8f685;--dark:#172113;font-family:system-ui,-apple-system,sans-serif;font-size:100%;background:var(--page);color:var(--ink)}\n*{box-sizing:border-box}body{margin:0;line-height:1.58}a{color:var(--accent)}button,textarea{font:inherit}button,a.button{cursor:pointer}button:disabled{cursor:wait;opacity:.65}:focus-visible{outline:2px solid var(--accent);outline-offset:4px}.wrap{width:min(1120px,calc(100% - 3rem));margin-inline:auto}.skip{position:absolute;left:1rem;top:-5rem;background:var(--page);padding:.5rem}.skip:focus{top:1rem;z-index:2}.site-header{border-bottom:1px solid var(--line);background:#131a1d}.header-row{min-height:76px;display:flex;align-items:center;justify-content:space-between;gap:1rem}.brand{color:var(--ink);display:inline-flex;gap:.65rem;align-items:center;font-weight:800;white-space:nowrap;text-decoration:none}.brand-mark{display:grid;place-items:center;color:var(--dark);background:var(--accent);border-radius:.55rem;font-weight:800;width:1.95rem;height:1.95rem;font-size:1.45rem;line-height:1}nav{display:flex;flex-wrap:wrap;align-items:center;gap:.15rem}nav a{color:var(--muted);padding:.42rem .7rem;text-decoration:none;border-radius:.45rem;font-size:.94rem}nav a:hover,nav a[aria-current]{background:var(--wash);color:var(--ink)}h1,h2,p{margin:0}h1{font-size:clamp(2.8rem,7vw,6rem);line-height:.98;letter-spacing:-.067em;font-weight:780}h2{font-size:clamp(1.35rem,3vw,2.3rem);line-height:1.13;letter-spacing:-.035em}.kicker{font-size:.875rem;color:var(--accent);font-weight:750;text-transform:uppercase;letter-spacing:.11em;margin-bottom:1rem}.lead{max-width:40rem;color:var(--muted);font-size:clamp(1.05rem,2vw,1.28rem);margin-top:1.35rem}.hero{display:grid;grid-template-columns:1.25fr 1fr;align-items:center;gap:clamp(2rem,7vw,6rem);padding:clamp(3.5rem,9vw,7rem) 0}.actions{margin-top:1.7rem;display:flex;flex-wrap:wrap;gap:.7rem}.button,button{display:inline-flex;align-items:center;justify-content:center;min-height:43px;border:1px solid var(--line);padding:.52rem .85rem;border-radius:.55rem;color:var(--ink);background:var(--wash);text-decoration:none;font-weight:650}.button:hover,button:hover{filter:brightness(1.13)}.primary{background:var(--accent);border-color:var(--accent);color:var(--dark)}.paper,.note,.chat{border:1px solid var(--line);border-radius:1.1rem;background:var(--card);padding:clamp(1rem,3.5vw,2rem)}.paper{box-shadow:0 18px 50px #0003}.paper ol{margin:1.2rem 0;padding-left:1.4rem}.paper li{padding:.55rem .2rem}.paper li+li{border-top:1px solid var(--line)}.paper p:not(.kicker),.note p:not(.kicker){margin-top:.85rem}.fine,.muted{color:var(--muted);font-size:.89rem}.overview{border-top:1px solid var(--line);display:grid;grid-template-columns:1fr 1fr;gap:2rem;padding:2.7rem 0 3rem}.overview p+p{margin-top:.85rem}.page-intro{padding:clamp(2.3rem,6vw,4.8rem) 0 2rem}.page-intro h1{font-size:clamp(2.5rem,6vw,4.7rem)}.chat-layout,.model-grid{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:1rem;align-items:start;padding-bottom:3rem}.chat{padding:1.1rem}.chathead{display:flex;justify-content:space-between;gap:.7rem;align-items:start;margin-bottom:1rem}.chathead h2,.note h2{font-size:1.4rem}.chathead p{color:var(--muted);font-size:.875rem;margin-top:.3rem}.thread{min-height:13rem;height:clamp(13rem,41vh,27rem);overflow:auto;background:var(--page);border:1px solid var(--line);padding:.85rem;border-radius:.7rem;display:flex;flex-direction:column;gap:.7rem}.bubble{background:var(--card);max-width:93%;padding:.65rem .85rem;border-radius:.6rem;align-self:start;white-space:pre-wrap;overflow-wrap:anywhere}.bubble.user{background:#263928;align-self:end}.bubble strong{font-size:.82rem;color:var(--accent)}.bubble p{margin:.2rem 0}.starters{display:flex;flex-wrap:wrap;gap:.4rem;margin-top:.75rem}.starter{min-height:38px;font-size:.875rem}form{margin:.85rem 0 .4rem}form label{font-size:.89rem;color:var(--muted)}form div{display:flex;gap:.5rem;margin-top:.3rem}textarea{width:100%;min-width:0;resize:vertical;background:var(--page);color:var(--ink);border:1px solid var(--line);border-radius:.5rem;padding:.5rem}.note hr{border:0;border-top:1px solid var(--line);margin:1.3rem 0}.pill{display:inline-block;padding:.25rem .65rem;border-radius:1rem;background:#33462b;color:#e0ffc2;font-size:.89rem;margin-bottom:1rem}.model-grid .button{margin-top:1rem}.resource-list{display:grid;max-width:760px;gap:.6rem;margin-bottom:3rem}.resource-list a{display:grid;gap:.15rem;text-decoration:none;background:var(--card);border:1px solid var(--line);border-radius:.7rem;padding:.9rem 1.15rem}.resource-list a:hover{border-color:var(--accent)}.resource-list span{color:var(--muted)}footer.wrap{border-top:1px solid var(--line);padding:1.3rem 0;display:flex;justify-content:space-between;gap:.65rem;flex-wrap:wrap;color:var(--muted);font-size:.875rem}\n@media(max-width:700px){.wrap{width:calc(100% - 2rem)}.header-row{align-items:flex-start;flex-direction:column;gap:.55rem;padding:.75rem 0}.hero,.overview,.chat-layout,.model-grid{grid-template-columns:1fr;gap:1rem}.hero{gap:2rem}.thread{height:16rem}.chathead{align-items:flex-start}.chathead button{white-space:nowrap}}\n\n/* A warmer, quieter palette for the practice flow. */\n:root{color-scheme:light;--page:#f4faf7;--card:#fff;--wash:#e8f4ee;--line:#bfd4cb;--ink:#172d2a;--muted:#415c56;--accent:#126555;--dark:#fff}\n.site-header{background:#fff}\n.primary:hover,.primary:focus-visible{background:#0b5144}\n.brand-mark{border-radius:50%}\nh1{letter-spacing:-.056em}\n.hero{padding-block:clamp(3.5rem,8vw,6rem)}\n.paper{background:#fff;box-shadow:0 18px 55px #173b2714;border-top:4px solid #83bba8}\n.pill,.bubble.user{background:#d9efe5;color:var(--ink)}\n.bubble.bot{border:1px solid var(--line)}\n.kicker{text-transform:none;letter-spacing:.03em}\n.starter{min-height:44px}\n\n.project-credits{max-width:760px;padding:0 0 2rem}.project-credits p{margin-top:.65rem;color:var(--muted)}#chat-privacy{margin-top:.5rem}.chathead button{flex-shrink:0}\n\n.resource-search{max-width:760px;margin:0 0 1.25rem}.resource-search input{font:inherit;min-width:0;flex:1;border:1px solid var(--line);border-radius:.5rem;padding:.55rem .75rem;background:var(--page);color:var(--ink)}.resource-search .fine{margin-top:.5rem}.resource-search ul:empty{display:none}.resource-search li+li{margin-top:.35rem}\n",false],"/app.js":["text/javascript; charset=utf-8","import {localReply, followupIntent} from './conversation.js';\nimport {classify} from './intent.js';\n'use strict';\nconst $ = id => document.getElementById(id);\nconst thread = $('thread');\nconst initial = thread.firstElementChild.cloneNode(true);\nconst emergency = /\\b(emergency|chest pain|can.?t breathe|trouble breathing|stroke|suicid\\w*|kill myself|overdose|unconscious|severe bleeding)\\b/i;\nconst personalAdvice = /\\b(dose|dosage|diagnos\\w*|prescrib\\w*|should i take|which (medicine|drug)|treatment|symptom\\w*|is this serious|interpret|results mean|can i wait)\\b/i;\nlet busy = false;\nlet activeScenario = null;\n\nfunction add(label, message, role, source) {\n  const box = document.createElement('div'), who = document.createElement('strong'), body = document.createElement('p');\n  box.className = 'bubble ' + role;\n  who.textContent = label;\n  body.textContent = message;\n  box.append(who, body);\n  if (source) {\n    const link = document.createElement('a');\n    link.href = source.href;\n    link.textContent = source.label;\n    box.append(link);\n  }\n  thread.append(box);\n  thread.scrollTop = thread.scrollHeight;\n}\n\nasync function checkStatus() {\n  try {\n    const response = await fetch('/api/status', {cache:'no-store', signal:AbortSignal.timeout(5000)});\n    if (!response.ok) throw new Error();\n    const state = await response.json();\n    $('mode').textContent = state.connected ? 'Hosted AI available' :\n      'AI topic matcher · prepared replies';\n  } catch {\n    $('mode').textContent = 'Can’t reach the practice server right now';\n  }\n}\n\nasync function ask(message, selectedScenario) {\n  if (busy || !message) return;\n  $('prompt').value = '';\n  add('You', message, 'user');\n  if (emergency.test(message)) {\n    add('Practice guide', 'If this is happening now, call 911 in the U.S. or your local emergency number. Don’t wait for a chat reply.', 'bot',\n      {href:'https://www.911.gov/calling-911/',label:'National 911 Program'});\n    return;\n  }\n  if (personalAdvice.test(message)) {\n    add('Practice guide', 'I can help you make a list of questions to ask. For advice about your own health, talk to a healthcare professional.', 'bot');\n    return;\n  }\n  const intent=selectedScenario ? null : followupIntent(message,activeScenario);\n  if (!selectedScenario) {\n    busy=true; $('send').disabled=true; $('clear').disabled=true; $('send').textContent='Thinking…';\n    try {\n      const response=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},\n        body:JSON.stringify({message,consent:true}),signal:AbortSignal.timeout(23000)});\n      const data=await response.json();\n      if (!response.ok || data.mode!=='hosted' || typeof data.reply!=='string') {\n        $('prompt').value=message;\n        add('Visit guide',data.error || 'The model did not answer. Try again shortly.','bot');\n        return;\n      }\n      add('Hosted AI · '+data.model,data.reply,'bot');\n      $('mode').textContent='Model: '+data.model;\n    } catch {\n      $('prompt').value=message;\n      add('Visit guide','Can’t reach the model right now. Try again shortly.','bot');\n    } finally {\n      busy=false; $('send').disabled=false; $('clear').disabled=false; $('send').textContent='Send';\n    }\n    return;\n  }\n  if (!selectedScenario && !intent) {\n    const reply = localReply(message, activeScenario);\n    if (reply) { add('Visit guide', reply, 'bot'); return; }\n  }\n  const scenario = selectedScenario || (intent ? activeScenario : classify(message));\n  if (!scenario) {\n    add('Visit guide', activeScenario ? 'I can help with what to bring, what to say first, or what else to ask. Which would you like?' : 'Is this your first visit, a return visit, or a test? You can tell me in your own words.', 'bot');\n    return;\n  }\n  busy = true;\n  const buttons = [$('send'), $('clear'), ...document.querySelectorAll('.starter')];\n  buttons.forEach(b => b.disabled = true);\n  $('send').textContent = 'Loading…';\n  try {\n    const response = await fetch('/api/questions', {\n      method:'POST', headers:{'Content-Type':'application/json'},\n      body:JSON.stringify(intent ? {scenario,intent} : {scenario}), signal:AbortSignal.timeout(25000)\n    });\n    if (!response.ok) throw new Error();\n    const data = await response.json();\n    if (!['guide','model','hosted'].includes(data.mode) || typeof data.reply !== 'string' || !data.reply.trim()) throw new Error();\n    activeScenario = scenario;\n    if (data.mode==='hosted') {\n      add('Hosted AI · generated questions', data.reply, 'bot',\n        {href:'https://medlineplus.gov/talkingwithyourdoctor.html',label:'More tips from MedlinePlus'});\n      $('mode').textContent = 'Model: '+data.model;\n      return;\n    }\n    if (intent && data.mode === 'guide') { add('Visit guide · prepared reply', localReply(message,scenario), 'bot'); return; }\n    add(data.mode === 'guide' ? (selectedScenario ? 'Practice guide · example' : 'AI-matched topic · prepared example') : 'Experimental local model · draft questions', data.reply, 'bot',\n      data.mode === 'guide' ? {href:'https://medlineplus.gov/talkingwithyourdoctor.html',label:'More tips from MedlinePlus'} : null);\n  } catch {\n    const fallback=intent ? localReply(message,scenario) : null;\n    add('Practice guide', fallback || 'Couldn’t load the questions just now. Try this example again in a moment.', 'bot');\n  } finally {\n    busy = false;\n    buttons.forEach(b => b.disabled = false);\n    $('send').textContent = 'Send';\n  }\n}\n\ndocument.querySelectorAll('.starter').forEach(button => {\n  button.addEventListener('click', () => ask(button.dataset.example, button.dataset.scenario));\n});\n$('clear').addEventListener('click', () => {\n  if (busy) return;\n  activeScenario = null;\n  thread.replaceChildren(initial.cloneNode(true));\n  $('prompt').value = '';\n  $('prompt').focus();\n});\n$('form').addEventListener('submit', event => {\n  event.preventDefault();\n  ask($('prompt').value.trim());\n});\ncheckStatus();\n",false],"/intent.js":["text/javascript; charset=utf-8","// Multinomial Naive Bayes; authored fictional prompts only.\nconst examples = {\n  visit: [\n    'prepare for my first visit', 'questions for an initial appointment',\n    'first time seeing a doctor', 'getting ready for a checkup',\n    'meet a new doctor', 'what to bring to a new patient visit',\n    'general checkup preparation', 'practice for a first appointment',\n  ],\n  follow: [\n    'questions for my follow up', 'prepare for a return visit',\n    'go back after the previous appointment', 'ask about progress since last time',\n    'follow-up to check my progress', 'second appointment after a checkup',\n    'questions for a followup appointment', 'check in with my doctor after my last visit',\n  ],\n  test: [\n    'questions about an upcoming test', 'prepare for a lab appointment',\n    'what to ask before a screening', 'how can i ask about getting results',\n    'questions before a blood test', 'what should i bring to the lab',\n    'when to expect test results', 'practice asking about a scan',\n  ],\n  other: [\n    'hello there', 'is this a game', 'talk to me about soccer',\n    'what is the weather', 'recommend a restaurant', 'write code',\n    'fix my car', 'tell me a joke', 'thank you very much', 'what can you do',\n  ],\n};\nconst omit = new Set('a an the i my what to for at about how can should me in of is it help fictional made up practice questions question ask prepare preparation'.split(' '));\nfunction tokens(input) {\n  const words=(input.toLowerCase().replace(/follow[ -]?up/g,'followup').match(/[a-z]+/g)||[])\n    .filter(word=>!omit.has(word));\n  return [...words,...words.slice(1).map((word,i)=>words[i]+' '+word)];\n}\nconst vocab = new Set();\nconst learned = Object.entries(examples).map(([label,rows]) => {\n  const counts = new Map();\n  let total = 0;\n  for (const row of rows) for (const token of tokens(row)) {\n    vocab.add(token);\n    counts.set(token,(counts.get(token)||0)+1);\n    total++;\n  }\n  return {label,counts,total};\n});\nexport function classify(input) {\n  const known = tokens(input).filter(token=>vocab.has(token));\n  if (!known.length) return null;\n  const ranked = learned.map(({label,counts,total})=>({\n    label, score: known.reduce((sum,t)=>sum+Math.log(((counts.get(t)||0)+1)/(total+vocab.size)),0)\n  })).sort((a,b)=>b.score-a.score);\n  return ranked[0].label !== 'other' && ranked[0].score-ranked[1].score>=0.55 ? ranked[0].label : null;\n}\n",false],"/conversation.js":["text/javascript; charset=utf-8","// Local, scoped conversation. No user text is sent to a model.\nconst next = {\n  visit: 'You could ask: “What are the next steps, and can I get a written summary?”',\n  follow: 'You could ask: “What should I keep track of before my next visit?”',\n  test: 'You could ask: “When and how will I hear about the results?”',\n};\nconst prepare = {\n  visit: 'Write down the main thing you want to discuss and two questions. For the practice visit, we can turn those into a short opening line.',\n  follow: 'Make a short list of what has changed since the last visit and what you still want to ask about.',\n  test: 'Ask the clinic whether you need to do anything before the test, and who to contact with questions afterward.',\n};\nconst opening = {\n  visit: 'You could start with: “There’s one thing I want to make sure we talk about today.”',\n  follow: 'You could start with: “Can we go over what’s changed since my last visit?”',\n  test: 'You could start with: “Could you explain what this test is for and when I’ll hear back?”',\n};\nexport function localReply(input, scenario) {\n  const t = input.toLowerCase().trim().replace(/[.!?,]+$/,'').replace(/\\s+/g,' ');\n  const active = Object.hasOwn(next,scenario) ? scenario : null;\n  if (/^(hi|hey|hello|yo|hiya|sup)( (there|timmy|slop|bot|buddy|bro))?$/.test(t))\n    return 'Hey! I can help you practice what to ask at a visit. What are you getting ready for?';\n  if (/^(thanks|thank you|thx|ty)( so much| very much| bro)?$/.test(t))\n    return active ? 'You’re welcome! Want another question to bring along?' : 'You’re welcome!';\n  if (/^(what can you (do|help with)|how (does this|do you) work|help|what is this|are you (ai|real))$/.test(t))\n    return 'I help you make a short list of questions for a checkup, follow-up, or test. You can type in your own words. I don’t diagnose or give medical advice.';\n  if (active && /^(anything else|what else( should i ask)?|and then( what)?|what about after(wards)?|(give me |suggest |what.s )?(another|one more)( question)?|next( question)?)$/.test(t))\n    return next[active];\n  if (active && /^(what should i (bring|write down|do (first|before(hand)?))|how (should i|do i|can i) (get ready|prepare))$/.test(t))\n    return prepare[active];\n  if (active && /^(what (do|should|could) i say( first)?|how (do|should|can) i (say (it|that)|start|ask (that|it)))$/.test(t))\n    return opening[active];\n  if (/^(why (that|this|ask that)( question)?|what do you mean|can you explain (that|it))$/.test(t) && active)\n    return 'That question gives you a clear next step instead of leaving you guessing. Want a different way to ask it?';\n  if (/^(i (don.t know|m not sure|’m not sure)|not sure|idk|what do i start with)$/.test(t))\n    return 'No problem. Is it your first appointment, are you going back, or are you preparing for a test?';\n  return null;\n}\n\nexport function followupIntent(input,scenario) {\n  if (!Object.hasOwn(next,scenario)) return null;\n  const reply=localReply(input,scenario);\n  if (reply===next[scenario]) return 'next';\n  if (reply===prepare[scenario]) return 'prepare';\n  if (reply===opening[scenario]) return 'wording';\n  if (reply?.startsWith('That question gives')) return 'explain';\n  return null;\n}\n",false],"/search.js":["text/javascript; charset=utf-8","const form=document.getElementById('health-search-form');\nconst field=document.getElementById('health-topic');\nconst submit=document.getElementById('health-submit');\nconst status=document.getElementById('search-status');\nconst list=document.getElementById('search-results');\nform.addEventListener('submit',async event=>{\n  event.preventDefault();\n  const query=field.value.trim();\n  if(!query||submit.disabled)return;\n  submit.disabled=true;\n  list.replaceChildren();\n  status.textContent='Searching MedlinePlus.gov…';\n  try {\n    const response=await fetch('/api/search',{\n      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query}),\n      signal:AbortSignal.timeout(9000)\n    });\n    const data=await response.json();\n    if(!response.ok){status.textContent=data.error||'Search unavailable.';return;}\n    for(const row of data.results) {\n      const item=document.createElement('li'),link=document.createElement('a');\n      link.href=row.url;link.textContent=row.title;item.append(link);list.append(item);\n    }\n    status.textContent=data.results.length?'Results from MedlinePlus.gov':'No matches on MedlinePlus.gov. Try a shorter topic.';\n  } catch {status.textContent='Couldn’t reach MedlinePlus. Try again shortly.';}\n  finally {submit.disabled=false;}\n});\n",false],"/visit-notes-lab-source.zip":["application/zip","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",true],"/":["text/html; charset=utf-8","<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"description\" content=\"A student AI competition prototype for practicing questions before a healthcare visit.\">\n<title>Overview | Visit Notes Lab</title>\n<link rel=\"stylesheet\" href=\"./style.css\">\n\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"site-header\"><div class=\"wrap header-row\">\n<a class=\"brand\" href=\"./\"><span class=\"brand-mark\" aria-hidden=\"true\">+</span>Visit Notes Lab</a>\n<nav aria-label=\"Main navigation\"><a href=\"./index.html\" aria-current=\"page\">Overview</a><a href=\"./chat.html\">Chat</a><a href=\"./model.html\">Model</a><a href=\"./resources.html\">Resources</a></nav>\n</div></header>\n<main class=\"wrap\" id=\"main\">\n<section class=\"hero\"><div>\n<p class=\"kicker\">Appointment preparation</p>\n<h1>Walk in with<br>better questions.</h1>\n<p class=\"lead\">Turn “I don’t know what to ask” into a short list you can bring to your next appointment.</p>\n<div class=\"actions\"><a class=\"button primary\" href=\"./chat.html\">Open chat</a><a class=\"button\" href=\"./model.html\">How it works</a></div>\n</div><aside class=\"paper\">\n<p class=\"kicker\">First visit example</p>\n<h2>Your visit notes</h2>\n<ol><li>What should we talk about first?</li><li>What are the next steps we agreed on?</li><li>Can I get a written visit summary?</li></ol>\n<p class=\"muted\">A sample list you can make your own.</p>\n</aside></section>\n<section class=\"overview\">\n<div><p class=\"kicker\">How it works</p><h2>Start with what’s on your mind.</h2></div>\n<div><p>Get ready for a first visit, a follow-up, or a conversation about an upcoming test. Use the examples to get unstuck, then write the questions in your own words.</p><p>Ask about what to bring, how to follow up, or when to expect results. Save the questions you want to bring to your clinician.</p></div>\n</section></main>\n<footer class=\"wrap\"><span>Visit Notes Lab</span><a href=\"./resources.html#credits\">Sources &amp; credits</a></footer>\n</body></html>",false]}, {"visit":["What should we talk about first?","What are the next steps we agreed on?","Can I get a written visit summary?"],"follow":["What are we checking at this visit?","What should I write down before my next visit?","How can I ask a question after I leave?"],"test":["What is the test meant to show?","Do I need to do anything before it?","When and how should I expect results?","Who should I ask if I have questions afterward?"]});

// Multinomial Naive Bayes; authored fictional prompts only.
const examples = {
  visit: [
    'prepare for my first visit', 'questions for an initial appointment',
    'first time seeing a doctor', 'getting ready for a checkup',
    'meet a new doctor', 'what to bring to a new patient visit',
    'general checkup preparation', 'practice for a first appointment',
  ],
  follow: [
    'questions for my follow up', 'prepare for a return visit',
    'go back after the previous appointment', 'ask about progress since last time',
    'follow-up to check my progress', 'second appointment after a checkup',
    'questions for a followup appointment', 'check in with my doctor after my last visit',
  ],
  test: [
    'questions about an upcoming test', 'prepare for a lab appointment',
    'what to ask before a screening', 'how can i ask about getting results',
    'questions before a blood test', 'what should i bring to the lab',
    'when to expect test results', 'practice asking about a scan',
  ],
  other: [
    'hello there', 'is this a game', 'talk to me about soccer',
    'what is the weather', 'recommend a restaurant', 'write code',
    'fix my car', 'tell me a joke', 'thank you very much', 'what can you do',
  ],
};
const omit = new Set('a an the i my what to for at about how can should me in of is it help fictional made up practice questions question ask prepare preparation'.split(' '));
function tokens(input) {
  const words=(input.toLowerCase().replace(/follow[ -]?up/g,'followup').match(/[a-z]+/g)||[])
    .filter(word=>!omit.has(word));
  return [...words,...words.slice(1).map((word,i)=>words[i]+' '+word)];
}
const vocab = new Set();
const learned = Object.entries(examples).map(([label,rows]) => {
  const counts = new Map();
  let total = 0;
  for (const row of rows) for (const token of tokens(row)) {
    vocab.add(token);
    counts.set(token,(counts.get(token)||0)+1);
    total++;
  }
  return {label,counts,total};
});
function classify(input) {
  const known = tokens(input).filter(token=>vocab.has(token));
  if (!known.length) return null;
  const ranked = learned.map(({label,counts,total})=>({
    label, score: known.reduce((sum,t)=>sum+Math.log(((counts.get(t)||0)+1)/(total+vocab.size)),0)
  })).sort((a,b)=>b.score-a.score);
  return ranked[0].label !== 'other' && ranked[0].score-ranked[1].score>=0.55 ? ranked[0].label : null;
}

// Local, scoped conversation. No user text is sent to a model.
const next = {
  visit: 'You could ask: “What are the next steps, and can I get a written summary?”',
  follow: 'You could ask: “What should I keep track of before my next visit?”',
  test: 'You could ask: “When and how will I hear about the results?”',
};
const prepare = {
  visit: 'Write down the main thing you want to discuss and two questions. For the practice visit, we can turn those into a short opening line.',
  follow: 'Make a short list of what has changed since the last visit and what you still want to ask about.',
  test: 'Ask the clinic whether you need to do anything before the test, and who to contact with questions afterward.',
};
const opening = {
  visit: 'You could start with: “There’s one thing I want to make sure we talk about today.”',
  follow: 'You could start with: “Can we go over what’s changed since my last visit?”',
  test: 'You could start with: “Could you explain what this test is for and when I’ll hear back?”',
};
function localReply(input, scenario) {
  const t = input.toLowerCase().trim().replace(/[.!?,]+$/,'').replace(/\s+/g,' ');
  const active = Object.hasOwn(next,scenario) ? scenario : null;
  if (/^(hi|hey|hello|yo|hiya|sup)( (there|timmy|slop|bot|buddy|bro))?$/.test(t))
    return 'Hey! I can help you practice what to ask at a visit. What are you getting ready for?';
  if (/^(thanks|thank you|thx|ty)( so much| very much| bro)?$/.test(t))
    return active ? 'You’re welcome! Want another question to bring along?' : 'You’re welcome!';
  if (/^(what can you (do|help with)|how (does this|do you) work|help|what is this|are you (ai|real))$/.test(t))
    return 'I help you make a short list of questions for a checkup, follow-up, or test. You can type in your own words. I don’t diagnose or give medical advice.';
  if (active && /^(anything else|what else( should i ask)?|and then( what)?|what about after(wards)?|(give me |suggest |what.s )?(another|one more)( question)?|next( question)?)$/.test(t))
    return next[active];
  if (active && /^(what should i (bring|write down|do (first|before(hand)?))|how (should i|do i|can i) (get ready|prepare))$/.test(t))
    return prepare[active];
  if (active && /^(what (do|should|could) i say( first)?|how (do|should|can) i (say (it|that)|start|ask (that|it)))$/.test(t))
    return opening[active];
  if (/^(why (that|this|ask that)( question)?|what do you mean|can you explain (that|it))$/.test(t) && active)
    return 'That question gives you a clear next step instead of leaving you guessing. Want a different way to ask it?';
  if (/^(i (don.t know|m not sure|’m not sure)|not sure|idk|what do i start with)$/.test(t))
    return 'No problem. Is it your first appointment, are you going back, or are you preparing for a test?';
  return null;
}

function followupIntent(input,scenario) {
  if (!Object.hasOwn(next,scenario)) return null;
  const reply=localReply(input,scenario);
  if (reply===next[scenario]) return 'next';
  if (reply===prepare[scenario]) return 'prepare';
  if (reply===opening[scenario]) return 'wording';
  if (reply?.startsWith('That question gives')) return 'explain';
  return null;
}

if(process.argv.includes("--self-test")){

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

}else{

const flag = process.argv.indexOf('--port');
const port = Number(flag >= 0 ? process.argv[flag+1] : process.env.PORT || 3000);
const publicOrigin = process.env.RENDER_EXTERNAL_URL ? new URL(process.env.RENDER_EXTERNAL_URL).origin : null;
const hostFlag = process.argv.indexOf('--host');
const host = hostFlag >= 0 ? process.argv[hostFlag+1] : '0.0.0.0';
createServer(async (req, res) => {
  try {
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) { res.writeHead(400).end(); return; }
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const origin = publicOrigin ?? ('http://' + req.headers.host);
    const forwarded = new Request(origin + req.url, {
      method:req.method, headers:req.headers,
      ...(hasBody ? {body:Readable.toWeb(req),duplex:'half'} : {})
    });
    const response = await app.fetch(forwarded);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {res.writeHead(500).end('Preview error');}
}).listen(port,host,()=>console.log('Visit Notes Lab preview on port',port));

}
