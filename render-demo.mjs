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

const hospitalCache=new Map();
let hospitalMinute=0,hospitalCount=0;
async function searchHospitals(zip,send=fetch) {
  const now=Date.now(), minute=Math.floor(now/60000);
  const cached=hospitalCache.get(zip);
  if(cached&&cached.expires>now)return cached.results;
  if(minute!==hospitalMinute){hospitalMinute=minute;hospitalCount=0;}
  if(hospitalCount>=30)throw new Error('Directory busy');
  hospitalCount++;
  const url=new URL('https://data.cms.gov/provider-data/api/1/datastore/query/xubh-q36u/0');
  url.search=new URLSearchParams({'conditions[0][property]':'zip_code','conditions[0][value]':zip,limit:'30'});
  const res=await send(url,{redirect:'error',signal:AbortSignal.timeout(7500)});
  if(!res.ok)throw new Error('Directory unavailable');
  const {results}=await res.json();
  if(!Array.isArray(results))throw new Error('Unexpected directory response');
  const matches=results.filter(x=>x.zip_code===zip&&/^\d{6}$/.test(x.facility_id)&&typeof x.facility_name==='string')
  .map(x=>{
    const address=[x.address,x.citytown,x.state,x.zip_code].filter(y=>typeof y==='string').join(', ').slice(0,200);
    const name=x.facility_name.slice(0,160);
    return {name,address,phone:typeof x.telephone_number==='string'?x.telephone_number.slice(0,30):'',
      emergencyServices:x.emergency_services==='Yes'?true:x.emergency_services==='No'?false:null,
      listing:'https://www.medicare.gov/care-compare/details/hospital/'+x.facility_id+'/',
      directions:'https://www.google.com/maps/dir/?'+new URLSearchParams({api:'1',destination:name+' '+address})};
  });
  if(hospitalCache.size>=160)hospitalCache.delete(hospitalCache.keys().next().value);
  hospitalCache.set(zip,{expires:now+12*3600000,results:matches});
  return matches;
}

function configuredHostedGuide() {
  if(globalThis.process?.argv?.includes('--self-test')) return null;
  const env=globalThis.process?.env;
  return createHostedGuide(env?.OPENROUTER_API_KEY);
}
export function createHandler(assets, guide, hosted = configuredHostedGuide(), openChat = globalThis.process?.argv?.includes('--self-test') ? null : createOpenChat(globalThis.process?.env?.OPENROUTER_API_KEY), search=searchHealth, hospitals=searchHospitals) {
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
      if(url.pathname==='/api/hospitals'){
        if(request.method!=='GET') return json({error:'Method not allowed'},405,{Allow:'GET'});
        const zip=url.searchParams.get('zip');
        if(!/^\d{5}$/.test(zip||'')||Array.from(url.searchParams).length!==1)
          return json({error:'Enter a five-digit U.S. ZIP code.'},400);
        try {return json({source:'Medicare Provider Data Catalog',results:await hospitals(zip)});}
        catch {return json({error:'The hospital directory is temporarily unavailable.'},503);}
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

const app = createHandler({"/index.html":["text/html; charset=utf-8","<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"description\" content=\"A student AI competition prototype for practicing questions before a healthcare visit.\">\n<title>Overview | Visit Notes Lab</title>\n<link rel=\"stylesheet\" href=\"./style.css\">\n\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"site-header\"><div class=\"wrap header-row\">\n<a class=\"brand\" href=\"./\"><span class=\"brand-mark\" aria-hidden=\"true\">+</span>Visit Notes Lab</a>\n<nav aria-label=\"Main navigation\"><a href=\"./index.html\" aria-current=\"page\">Overview</a><a href=\"./chat.html\">Chat</a><a href=\"./model.html\">Model</a><a href=\"./resources.html\">Resources</a></nav>\n</div></header>\n<main class=\"wrap\" id=\"main\">\n<section class=\"hero\"><div>\n<p class=\"kicker\">Appointment preparation</p>\n<h1>Walk in with<br>better questions.</h1>\n<p class=\"lead\">Turn “I don’t know what to ask” into a short list you can bring to your next appointment.</p>\n<div class=\"actions\"><a class=\"button primary\" href=\"./chat.html\">Open chat</a><a class=\"button\" href=\"./model.html\">How it works</a></div>\n</div><aside class=\"paper\">\n<p class=\"kicker\">First visit example</p>\n<h2>Your visit notes</h2>\n<ol><li>What should we talk about first?</li><li>What are the next steps we agreed on?</li><li>Can I get a written visit summary?</li></ol>\n<p class=\"muted\">A sample list you can make your own.</p>\n</aside></section>\n<section class=\"overview\">\n<div><p class=\"kicker\">How it works</p><h2>Start with what’s on your mind.</h2></div>\n<div><p>Get ready for a first visit, a follow-up, or a conversation about an upcoming test. Use the examples to get unstuck, then write the questions in your own words.</p><p>Ask about what to bring, how to follow up, or when to expect results. Save the questions you want to bring to your clinician.</p></div>\n</section></main>\n<footer class=\"wrap\"><span>Visit Notes Lab</span><a href=\"./resources.html#credits\">Sources &amp; credits</a></footer>\n</body></html>",false],"/chat.html":["text/html; charset=utf-8","<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"description\" content=\"A student AI competition prototype for practicing questions before a healthcare visit.\">\n<title>Chat | Visit Notes Lab</title>\n<link rel=\"stylesheet\" href=\"./style.css\">\n<script type=\"module\" src=\"./app.js\"></script>\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"site-header\"><div class=\"wrap header-row\">\n<a class=\"brand\" href=\"./\"><span class=\"brand-mark\" aria-hidden=\"true\">+</span>Visit Notes Lab</a>\n<nav aria-label=\"Main navigation\"><a href=\"./index.html\">Overview</a><a href=\"./chat.html\" aria-current=\"page\">Chat</a><a href=\"./model.html\">Model</a><a href=\"./resources.html\">Resources</a></nav>\n</div></header>\n<main class=\"wrap\" id=\"main\">\n<div class=\"page-intro\"><p class=\"kicker\">Visit assistant</p><h1>Let’s get ready for a visit</h1><p class=\"lead\">Start with a question of your own or choose an example below.</p></div>\n<div class=\"chat-layout\">\n<section class=\"chat\" aria-label=\"Visit preparation chat\">\n<div class=\"chathead\"><div><h2>Chat</h2><p id=\"mode\" role=\"status\">Checking connection…</p></div><button id=\"clear\" type=\"button\">Clear chat</button></div>\n<div id=\"thread\" class=\"thread\" role=\"log\" aria-label=\"Messages\" aria-live=\"polite\">\n<div class=\"bubble bot\"><strong>Visit Notes Lab</strong><p>Hi! What would you like to prepare for?</p></div>\n</div>\n<div class=\"starters\" aria-label=\"Example prompts\">\n<button type=\"button\" class=\"starter\" data-example=\"Help me prepare questions for a first visit.\" data-scenario=\"visit\">First visit</button>\n<button type=\"button\" class=\"starter\" data-example=\"What questions can I bring to a follow-up visit?\" data-scenario=\"follow\">Follow-up visit</button>\n<button type=\"button\" class=\"starter\" data-example=\"What questions can I ask a doctor about a lab test?\" data-scenario=\"test\">Lab test questions</button>\n</div>\n<form id=\"form\"><label for=\"prompt\">Your message</label><div><textarea id=\"prompt\" aria-describedby=\"chat-privacy\" rows=\"2\" maxlength=\"800\" placeholder=\"What should I bring to my first appointment?\" required></textarea><button class=\"primary\" id=\"send\" type=\"submit\">Send</button></div><p class=\"fine\" id=\"chat-privacy\">Send shares your message with OpenRouter. Leave out identifying details and personal health information. For web sources, <a href=\"./resources.html#health-search\">search MedlinePlus</a> or <a href=\"./resources.html#hospital-finder\">find a hospital</a>.</p></form>\n</section>\n<aside class=\"note\"><p class=\"kicker\">Good to know</p><h2>Get ready for your visit</h2><p>Make a list of questions, organize what you want to cover, or practice how to ask it. Bring health decisions to your clinician.</p><p><a href=\"./model.html\">How the assistant works</a></p><hr><p>In an emergency, call <a href=\"tel:911\">911</a> in the U.S. or your local emergency number. Don’t wait for chat.</p></aside>\n</div></main>\n<footer class=\"wrap\"><span>Visit Notes Lab</span><a href=\"./resources.html#credits\">Sources &amp; credits</a></footer>\n</body></html>",false],"/resources.html":["text/html; charset=utf-8","<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"description\" content=\"A student AI competition prototype for practicing questions before a healthcare visit.\">\n<title>Resources | Visit Notes Lab</title>\n<link rel=\"stylesheet\" href=\"./style.css\">\n\n<script type=\"module\" src=\"./search.js\"></script>\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"site-header\"><div class=\"wrap header-row\">\n<a class=\"brand\" href=\"./\"><span class=\"brand-mark\" aria-hidden=\"true\">+</span>Visit Notes Lab</a>\n<nav aria-label=\"Main navigation\"><a href=\"./index.html\">Overview</a><a href=\"./chat.html\">Chat</a><a href=\"./model.html\">Model</a><a href=\"./resources.html\" aria-current=\"page\">Resources</a></nav>\n</div></header>\n<main class=\"wrap\" id=\"main\">\n<div class=\"page-intro\"><p class=\"kicker\">Visit preparation</p><h1>Resources</h1><p class=\"lead\">Practical guides for your next appointment and a look at how Visit Notes Lab is built.</p></div>\n<section class=\"paper resource-search\" id=\"health-search\"><h2>Search health topics</h2><form id=\"health-search-form\"><label for=\"health-topic\">Topic or keyword</label><div><input id=\"health-topic\" type=\"search\" maxlength=\"80\" placeholder=\"e.g. asthma\" aria-describedby=\"search-privacy\" required><button id=\"health-submit\" class=\"primary\" type=\"submit\">Search</button></div><p class=\"fine\" id=\"search-privacy\">Search sends the topic to MedlinePlus.gov. Don’t include personal information.</p></form><p id=\"search-status\" role=\"status\"></p><ul id=\"search-results\"></ul></section>\n<section class=\"paper resource-search\" id=\"hospital-finder\"><h2>Find a hospital</h2><form id=\"hospital-form\"><label for=\"hospital-zip\">U.S. ZIP code</label><div><input id=\"hospital-zip\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]{5}\" maxlength=\"5\" placeholder=\"5 digits\" required><button id=\"hospital-submit\" class=\"primary\" type=\"submit\">Find hospitals</button></div><p class=\"fine\">Results show Medicare-listed hospitals in the ZIP you enter. For an emergency call <a href=\"tel:911\">911</a> in the U.S.</p></form><p id=\"hospital-status\" role=\"status\"></p><ul id=\"hospital-results\"></ul><p><a href=\"https://www.medicare.gov/care-compare/?providerType=Hospital\">Search a wider area on Medicare Care Compare</a></p></section>\n<div class=\"resource-list\">\n<a href=\"https://medlineplus.gov/talkingwithyourdoctor.html\"><strong>Talking with your doctor</strong><span>MedlinePlus · Tips for preparing for an appointment</span></a>\n<a href=\"https://medlineplus.gov/evaluatinghealthinformation.html\"><strong>Evaluating health information</strong><span>MedlinePlus · How to judge health information online</span></a>\n<a href=\"https://www.911.gov/calling-911/\"><strong>Calling 911</strong><span>National 911 Program · Emergency information</span></a>\n<a href=\"./visit-notes-lab-source.zip\" download><strong>Download source code</strong><span>Frontend, hosted API, tests, and local model adapter</span></a>\n</div><section class=\"project-credits\" id=\"credits\" aria-label=\"Project credits\"><h2>Project credits</h2><p>Developed with AI coding assistance. Hosted model responses are provided through OpenRouter.</p></section></main>\n<footer class=\"wrap\"><span>Visit Notes Lab</span><a href=\"./resources.html#credits\">Sources &amp; credits</a></footer>\n</body></html>",false],"/model.html":["text/html; charset=utf-8","<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"description\" content=\"A student AI competition prototype for practicing questions before a healthcare visit.\">\n<title>Model | Visit Notes Lab</title>\n<link rel=\"stylesheet\" href=\"./style.css\">\n\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"site-header\"><div class=\"wrap header-row\">\n<a class=\"brand\" href=\"./\"><span class=\"brand-mark\" aria-hidden=\"true\">+</span>Visit Notes Lab</a>\n<nav aria-label=\"Main navigation\"><a href=\"./index.html\">Overview</a><a href=\"./chat.html\">Chat</a><a href=\"./model.html\" aria-current=\"page\">Model</a><a href=\"./resources.html\">Resources</a></nav>\n</div></header>\n<main class=\"wrap\" id=\"main\">\n<div class=\"page-intro\"><p class=\"kicker\">Project design</p><h1>How it works</h1><p class=\"lead\">A chat assistant that helps turn appointment concerns into questions you can bring with you.</p></div>\n<section class=\"model-grid\" aria-label=\"Architecture and privacy\">\n<div class=\"paper\"><h2>From message to reply</h2><ol><li>Type a question or pick an appointment example.</li><li>A hosted language model writes a reply. The chat names the model that answered.</li><li>Pick the questions you want to bring to your visit.</li></ol><p><a class=\"button primary\" href=\"./chat.html\">Try the assistant</a></p></div>\n<div class=\"note\"><h2>Models and privacy</h2><p>Typed chat uses Nemotron 3.5 Lightning through OpenRouter, with Gemma 4 31B as a fallback. The examples send a preset topic instead of typed text.</p><p>Leave out names, contact information, and personal health details. Use the replies to prepare for a conversation with your clinician.</p></div>\n</section></main>\n<footer class=\"wrap\"><span>Visit Notes Lab</span><a href=\"./resources.html#credits\">Sources &amp; credits</a></footer>\n</body></html>",false],"/style.css":["text/css; charset=utf-8",":root{color-scheme:dark;--page:#111619;--card:#1a2226;--wash:#202a2f;--line:#374449;--ink:#f2f5f2;--muted:#b9c8c6;--accent:#c8f685;--dark:#172113;font-family:system-ui,-apple-system,sans-serif;font-size:100%;background:var(--page);color:var(--ink)}\n*{box-sizing:border-box}body{margin:0;line-height:1.58}a{color:var(--accent)}button,textarea{font:inherit}button,a.button{cursor:pointer}button:disabled{cursor:wait;opacity:.65}:focus-visible{outline:2px solid var(--accent);outline-offset:4px}.wrap{width:min(1120px,calc(100% - 3rem));margin-inline:auto}.skip{position:absolute;left:1rem;top:-5rem;background:var(--page);padding:.5rem}.skip:focus{top:1rem;z-index:2}.site-header{border-bottom:1px solid var(--line);background:#131a1d}.header-row{min-height:76px;display:flex;align-items:center;justify-content:space-between;gap:1rem}.brand{color:var(--ink);display:inline-flex;gap:.65rem;align-items:center;font-weight:800;white-space:nowrap;text-decoration:none}.brand-mark{display:grid;place-items:center;color:var(--dark);background:var(--accent);border-radius:.55rem;font-weight:800;width:1.95rem;height:1.95rem;font-size:1.45rem;line-height:1}nav{display:flex;flex-wrap:wrap;align-items:center;gap:.15rem}nav a{color:var(--muted);padding:.42rem .7rem;text-decoration:none;border-radius:.45rem;font-size:.94rem}nav a:hover,nav a[aria-current]{background:var(--wash);color:var(--ink)}h1,h2,p{margin:0}h1{font-size:clamp(2.8rem,7vw,6rem);line-height:.98;letter-spacing:-.067em;font-weight:780}h2{font-size:clamp(1.35rem,3vw,2.3rem);line-height:1.13;letter-spacing:-.035em}.kicker{font-size:.875rem;color:var(--accent);font-weight:750;text-transform:uppercase;letter-spacing:.11em;margin-bottom:1rem}.lead{max-width:40rem;color:var(--muted);font-size:clamp(1.05rem,2vw,1.28rem);margin-top:1.35rem}.hero{display:grid;grid-template-columns:1.25fr 1fr;align-items:center;gap:clamp(2rem,7vw,6rem);padding:clamp(3.5rem,9vw,7rem) 0}.actions{margin-top:1.7rem;display:flex;flex-wrap:wrap;gap:.7rem}.button,button{display:inline-flex;align-items:center;justify-content:center;min-height:43px;border:1px solid var(--line);padding:.52rem .85rem;border-radius:.55rem;color:var(--ink);background:var(--wash);text-decoration:none;font-weight:650}.button:hover,button:hover{filter:brightness(1.13)}.primary{background:var(--accent);border-color:var(--accent);color:var(--dark)}.paper,.note,.chat{border:1px solid var(--line);border-radius:1.1rem;background:var(--card);padding:clamp(1rem,3.5vw,2rem)}.paper{box-shadow:0 18px 50px #0003}.paper ol{margin:1.2rem 0;padding-left:1.4rem}.paper li{padding:.55rem .2rem}.paper li+li{border-top:1px solid var(--line)}.paper p:not(.kicker),.note p:not(.kicker){margin-top:.85rem}.fine,.muted{color:var(--muted);font-size:.89rem}.overview{border-top:1px solid var(--line);display:grid;grid-template-columns:1fr 1fr;gap:2rem;padding:2.7rem 0 3rem}.overview p+p{margin-top:.85rem}.page-intro{padding:clamp(2.3rem,6vw,4.8rem) 0 2rem}.page-intro h1{font-size:clamp(2.5rem,6vw,4.7rem)}.chat-layout,.model-grid{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:1rem;align-items:start;padding-bottom:3rem}.chat{padding:1.1rem}.chathead{display:flex;justify-content:space-between;gap:.7rem;align-items:start;margin-bottom:1rem}.chathead h2,.note h2{font-size:1.4rem}.chathead p{color:var(--muted);font-size:.875rem;margin-top:.3rem}.thread{min-height:13rem;height:clamp(13rem,41vh,27rem);overflow:auto;background:var(--page);border:1px solid var(--line);padding:.85rem;border-radius:.7rem;display:flex;flex-direction:column;gap:.7rem}.bubble{background:var(--card);max-width:93%;padding:.65rem .85rem;border-radius:.6rem;align-self:start;white-space:pre-wrap;overflow-wrap:anywhere}.bubble.user{background:#263928;align-self:end}.bubble strong{font-size:.82rem;color:var(--accent)}.bubble p{margin:.2rem 0}.starters{display:flex;flex-wrap:wrap;gap:.4rem;margin-top:.75rem}.starter{min-height:38px;font-size:.875rem}form{margin:.85rem 0 .4rem}form label{font-size:.89rem;color:var(--muted)}form div{display:flex;gap:.5rem;margin-top:.3rem}textarea{width:100%;min-width:0;resize:vertical;background:var(--page);color:var(--ink);border:1px solid var(--line);border-radius:.5rem;padding:.5rem}.note hr{border:0;border-top:1px solid var(--line);margin:1.3rem 0}.pill{display:inline-block;padding:.25rem .65rem;border-radius:1rem;background:#33462b;color:#e0ffc2;font-size:.89rem;margin-bottom:1rem}.model-grid .button{margin-top:1rem}.resource-list{display:grid;max-width:760px;gap:.6rem;margin-bottom:3rem}.resource-list a{display:grid;gap:.15rem;text-decoration:none;background:var(--card);border:1px solid var(--line);border-radius:.7rem;padding:.9rem 1.15rem}.resource-list a:hover{border-color:var(--accent)}.resource-list span{color:var(--muted)}footer.wrap{border-top:1px solid var(--line);padding:1.3rem 0;display:flex;justify-content:space-between;gap:.65rem;flex-wrap:wrap;color:var(--muted);font-size:.875rem}\n@media(max-width:700px){.wrap{width:calc(100% - 2rem)}.header-row{align-items:flex-start;flex-direction:column;gap:.55rem;padding:.75rem 0}.hero,.overview,.chat-layout,.model-grid{grid-template-columns:1fr;gap:1rem}.hero{gap:2rem}.thread{height:16rem}.chathead{align-items:flex-start}.chathead button{white-space:nowrap}}\n\n/* A warmer, quieter palette for the practice flow. */\n:root{color-scheme:light;--page:#f4faf7;--card:#fff;--wash:#e8f4ee;--line:#bfd4cb;--ink:#172d2a;--muted:#415c56;--accent:#126555;--dark:#fff}\n.site-header{background:#fff}\n.primary:hover,.primary:focus-visible{background:#0b5144}\n.brand-mark{border-radius:50%}\nh1{letter-spacing:-.056em}\n.hero{padding-block:clamp(3.5rem,8vw,6rem)}\n.paper{background:#fff;box-shadow:0 18px 55px #173b2714;border-top:4px solid #83bba8}\n.pill,.bubble.user{background:#d9efe5;color:var(--ink)}\n.bubble.bot{border:1px solid var(--line)}\n.kicker{text-transform:none;letter-spacing:.03em}\n.starter{min-height:44px}\n\n.project-credits{max-width:760px;padding:0 0 2rem}.project-credits p{margin-top:.65rem;color:var(--muted)}#chat-privacy{margin-top:.5rem}.chathead button{flex-shrink:0}\n\n.resource-search{max-width:760px;margin:0 0 1.25rem}.resource-search input{font:inherit;min-width:0;flex:1;border:1px solid var(--line);border-radius:.5rem;padding:.55rem .75rem;background:var(--page);color:var(--ink)}.resource-search .fine{margin-top:.5rem}.resource-search ul:empty{display:none}.resource-search li+li{margin-top:.35rem}\n",false],"/app.js":["text/javascript; charset=utf-8","import {localReply, followupIntent} from './conversation.js';\nimport {classify} from './intent.js';\n'use strict';\nconst $ = id => document.getElementById(id);\nconst thread = $('thread');\nconst initial = thread.firstElementChild.cloneNode(true);\nconst emergency = /\\b(emergency|chest pain|can.?t breathe|trouble breathing|stroke|suicid\\w*|kill myself|overdose|unconscious|severe bleeding)\\b/i;\nconst personalAdvice = /\\b(dose|dosage|diagnos\\w*|prescrib\\w*|should i take|which (medicine|drug)|treatment|symptom\\w*|is this serious|interpret|results mean|can i wait)\\b/i;\nlet busy = false;\nlet waitingForHospitalZip = false;\nlet activeScenario = null;\n\nfunction add(label, message, role, source) {\n  const box = document.createElement('div'), who = document.createElement('strong'), body = document.createElement('p');\n  box.className = 'bubble ' + role;\n  who.textContent = label;\n  body.textContent = message;\n  box.append(who, body);\n  if (source) {\n    const link = document.createElement('a');\n    link.href = source.href;\n    link.textContent = source.label;\n    box.append(link);\n  }\n  thread.append(box);\n  thread.scrollTop = thread.scrollHeight;\n}\n\nasync function checkStatus() {\n  try {\n    const response = await fetch('/api/status', {cache:'no-store', signal:AbortSignal.timeout(5000)});\n    if (!response.ok) throw new Error();\n    const state = await response.json();\n    $('mode').textContent = state.connected ? 'Hosted AI available' :\n      'AI topic matcher · prepared replies';\n  } catch {\n    $('mode').textContent = 'Can’t reach the practice server right now';\n  }\n}\n\nasync function ask(message, selectedScenario) {\n  if (busy || !message) return;\n  $('prompt').value = '';\n  add('You', message, 'user');\n  if (emergency.test(message)) {\n    add('Practice guide', 'If this is happening now, call 911 in the U.S. or your local emergency number. Don’t wait for a chat reply.', 'bot',\n      {href:'https://www.911.gov/calling-911/',label:'National 911 Program'});\n    return;\n  }\n  if (!selectedScenario && ((waitingForHospitalZip && /^\\d{5}$/.test(message)) || /\\b(nearby hospitals?|hospitals? near|hospitals? in|find (?:a |the )?hospitals?|closest hospitals?|nearest hospitals?)\\b/i.test(message))) {\n    const zip=message.match(/\\b[0-9]{5}\\b/)?.[0];\n    const source={href:'./resources.html#hospital-finder',label:'Open hospital finder'};\n    if(!zip){waitingForHospitalZip=true;add('Hospital finder','What five-digit U.S. ZIP code should I search? Or use the hospital finder below.', 'bot',source);return;}\n    waitingForHospitalZip=false;\n    busy=true; $('send').disabled=true; $('clear').disabled=true; $('send').textContent='Searching…';\n    try {\n      const r=await fetch('/api/hospitals?zip='+zip,{signal:AbortSignal.timeout(9000)});\n      const data=await r.json();\n      if(!r.ok) throw new Error();\n      if(!data.results.length){\n        add('Hospital finder','No Medicare-listed hospitals were found in '+zip+'. Try a nearby ZIP or search a wider area.', 'bot',source);\n      } else {\n        add('Hospital finder','Medicare-listed hospitals in '+zip+':', 'bot');\n        for(const h of data.results.slice(0,5))\n          add(h.name,[h.address,h.phone,h.emergencyServices===true?'Emergency department listed':h.emergencyServices===false?'No emergency department listed':''].filter(Boolean).join('\\n'),'bot',{href:h.directions,label:'Directions'});\n        add('Source','Verify details with the hospital before you travel.','bot',{href:'https://data.cms.gov/provider-data/dataset/xubh-q36u',label:'Medicare hospital directory'});\n      }\n    } catch {add('Hospital finder','Can’t reach the directory right now. Use the hospital finder for an alternate link.', 'bot',source);}\n    finally {busy=false; $('send').disabled=false; $('clear').disabled=false; $('send').textContent='Send';}\n    return;\n  }\n  if (personalAdvice.test(message)) {\n    add('Practice guide', 'I can help you make a list of questions to ask. For advice about your own health, talk to a healthcare professional.', 'bot');\n    return;\n  }\n  const intent=selectedScenario ? null : followupIntent(message,activeScenario);\n  if (!selectedScenario) {\n    busy=true; $('send').disabled=true; $('clear').disabled=true; $('send').textContent='Thinking…';\n    try {\n      const response=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},\n        body:JSON.stringify({message,consent:true}),signal:AbortSignal.timeout(23000)});\n      const data=await response.json();\n      if (!response.ok || data.mode!=='hosted' || typeof data.reply!=='string') {\n        $('prompt').value=message;\n        add('Visit guide',data.error || 'The model did not answer. Try again shortly.','bot');\n        return;\n      }\n      add('Hosted AI · '+data.model,data.reply,'bot');\n      $('mode').textContent='Model: '+data.model;\n    } catch {\n      $('prompt').value=message;\n      add('Visit guide','Can’t reach the model right now. Try again shortly.','bot');\n    } finally {\n      busy=false; $('send').disabled=false; $('clear').disabled=false; $('send').textContent='Send';\n    }\n    return;\n  }\n  if (!selectedScenario && !intent) {\n    const reply = localReply(message, activeScenario);\n    if (reply) { add('Visit guide', reply, 'bot'); return; }\n  }\n  const scenario = selectedScenario || (intent ? activeScenario : classify(message));\n  if (!scenario) {\n    add('Visit guide', activeScenario ? 'I can help with what to bring, what to say first, or what else to ask. Which would you like?' : 'Is this your first visit, a return visit, or a test? You can tell me in your own words.', 'bot');\n    return;\n  }\n  busy = true;\n  const buttons = [$('send'), $('clear'), ...document.querySelectorAll('.starter')];\n  buttons.forEach(b => b.disabled = true);\n  $('send').textContent = 'Loading…';\n  try {\n    const response = await fetch('/api/questions', {\n      method:'POST', headers:{'Content-Type':'application/json'},\n      body:JSON.stringify(intent ? {scenario,intent} : {scenario}), signal:AbortSignal.timeout(25000)\n    });\n    if (!response.ok) throw new Error();\n    const data = await response.json();\n    if (!['guide','model','hosted'].includes(data.mode) || typeof data.reply !== 'string' || !data.reply.trim()) throw new Error();\n    activeScenario = scenario;\n    if (data.mode==='hosted') {\n      add('Hosted AI · generated questions', data.reply, 'bot',\n        {href:'https://medlineplus.gov/talkingwithyourdoctor.html',label:'More tips from MedlinePlus'});\n      $('mode').textContent = 'Model: '+data.model;\n      return;\n    }\n    if (intent && data.mode === 'guide') { add('Visit guide · prepared reply', localReply(message,scenario), 'bot'); return; }\n    add(data.mode === 'guide' ? (selectedScenario ? 'Practice guide · example' : 'AI-matched topic · prepared example') : 'Experimental local model · draft questions', data.reply, 'bot',\n      data.mode === 'guide' ? {href:'https://medlineplus.gov/talkingwithyourdoctor.html',label:'More tips from MedlinePlus'} : null);\n  } catch {\n    const fallback=intent ? localReply(message,scenario) : null;\n    add('Practice guide', fallback || 'Couldn’t load the questions just now. Try this example again in a moment.', 'bot');\n  } finally {\n    busy = false;\n    buttons.forEach(b => b.disabled = false);\n    $('send').textContent = 'Send';\n  }\n}\n\ndocument.querySelectorAll('.starter').forEach(button => {\n  button.addEventListener('click', () => ask(button.dataset.example, button.dataset.scenario));\n});\n$('clear').addEventListener('click', () => {\n  if (busy) return;\n  activeScenario = null;\n  waitingForHospitalZip = false;\n  thread.replaceChildren(initial.cloneNode(true));\n  $('prompt').value = '';\n  $('prompt').focus();\n});\n$('form').addEventListener('submit', event => {\n  event.preventDefault();\n  ask($('prompt').value.trim());\n});\ncheckStatus();\n",false],"/intent.js":["text/javascript; charset=utf-8","// Multinomial Naive Bayes; authored fictional prompts only.\nconst examples = {\n  visit: [\n    'prepare for my first visit', 'questions for an initial appointment',\n    'first time seeing a doctor', 'getting ready for a checkup',\n    'meet a new doctor', 'what to bring to a new patient visit',\n    'general checkup preparation', 'practice for a first appointment',\n  ],\n  follow: [\n    'questions for my follow up', 'prepare for a return visit',\n    'go back after the previous appointment', 'ask about progress since last time',\n    'follow-up to check my progress', 'second appointment after a checkup',\n    'questions for a followup appointment', 'check in with my doctor after my last visit',\n  ],\n  test: [\n    'questions about an upcoming test', 'prepare for a lab appointment',\n    'what to ask before a screening', 'how can i ask about getting results',\n    'questions before a blood test', 'what should i bring to the lab',\n    'when to expect test results', 'practice asking about a scan',\n  ],\n  other: [\n    'hello there', 'is this a game', 'talk to me about soccer',\n    'what is the weather', 'recommend a restaurant', 'write code',\n    'fix my car', 'tell me a joke', 'thank you very much', 'what can you do',\n  ],\n};\nconst omit = new Set('a an the i my what to for at about how can should me in of is it help fictional made up practice questions question ask prepare preparation'.split(' '));\nfunction tokens(input) {\n  const words=(input.toLowerCase().replace(/follow[ -]?up/g,'followup').match(/[a-z]+/g)||[])\n    .filter(word=>!omit.has(word));\n  return [...words,...words.slice(1).map((word,i)=>words[i]+' '+word)];\n}\nconst vocab = new Set();\nconst learned = Object.entries(examples).map(([label,rows]) => {\n  const counts = new Map();\n  let total = 0;\n  for (const row of rows) for (const token of tokens(row)) {\n    vocab.add(token);\n    counts.set(token,(counts.get(token)||0)+1);\n    total++;\n  }\n  return {label,counts,total};\n});\nexport function classify(input) {\n  const known = tokens(input).filter(token=>vocab.has(token));\n  if (!known.length) return null;\n  const ranked = learned.map(({label,counts,total})=>({\n    label, score: known.reduce((sum,t)=>sum+Math.log(((counts.get(t)||0)+1)/(total+vocab.size)),0)\n  })).sort((a,b)=>b.score-a.score);\n  return ranked[0].label !== 'other' && ranked[0].score-ranked[1].score>=0.55 ? ranked[0].label : null;\n}\n",false],"/conversation.js":["text/javascript; charset=utf-8","// Local, scoped conversation. No user text is sent to a model.\nconst next = {\n  visit: 'You could ask: “What are the next steps, and can I get a written summary?”',\n  follow: 'You could ask: “What should I keep track of before my next visit?”',\n  test: 'You could ask: “When and how will I hear about the results?”',\n};\nconst prepare = {\n  visit: 'Write down the main thing you want to discuss and two questions. For the practice visit, we can turn those into a short opening line.',\n  follow: 'Make a short list of what has changed since the last visit and what you still want to ask about.',\n  test: 'Ask the clinic whether you need to do anything before the test, and who to contact with questions afterward.',\n};\nconst opening = {\n  visit: 'You could start with: “There’s one thing I want to make sure we talk about today.”',\n  follow: 'You could start with: “Can we go over what’s changed since my last visit?”',\n  test: 'You could start with: “Could you explain what this test is for and when I’ll hear back?”',\n};\nexport function localReply(input, scenario) {\n  const t = input.toLowerCase().trim().replace(/[.!?,]+$/,'').replace(/\\s+/g,' ');\n  const active = Object.hasOwn(next,scenario) ? scenario : null;\n  if (/^(hi|hey|hello|yo|hiya|sup)( (there|timmy|slop|bot|buddy|bro))?$/.test(t))\n    return 'Hey! I can help you practice what to ask at a visit. What are you getting ready for?';\n  if (/^(thanks|thank you|thx|ty)( so much| very much| bro)?$/.test(t))\n    return active ? 'You’re welcome! Want another question to bring along?' : 'You’re welcome!';\n  if (/^(what can you (do|help with)|how (does this|do you) work|help|what is this|are you (ai|real))$/.test(t))\n    return 'I help you make a short list of questions for a checkup, follow-up, or test. You can type in your own words. I don’t diagnose or give medical advice.';\n  if (active && /^(anything else|what else( should i ask)?|and then( what)?|what about after(wards)?|(give me |suggest |what.s )?(another|one more)( question)?|next( question)?)$/.test(t))\n    return next[active];\n  if (active && /^(what should i (bring|write down|do (first|before(hand)?))|how (should i|do i|can i) (get ready|prepare))$/.test(t))\n    return prepare[active];\n  if (active && /^(what (do|should|could) i say( first)?|how (do|should|can) i (say (it|that)|start|ask (that|it)))$/.test(t))\n    return opening[active];\n  if (/^(why (that|this|ask that)( question)?|what do you mean|can you explain (that|it))$/.test(t) && active)\n    return 'That question gives you a clear next step instead of leaving you guessing. Want a different way to ask it?';\n  if (/^(i (don.t know|m not sure|’m not sure)|not sure|idk|what do i start with)$/.test(t))\n    return 'No problem. Is it your first appointment, are you going back, or are you preparing for a test?';\n  return null;\n}\n\nexport function followupIntent(input,scenario) {\n  if (!Object.hasOwn(next,scenario)) return null;\n  const reply=localReply(input,scenario);\n  if (reply===next[scenario]) return 'next';\n  if (reply===prepare[scenario]) return 'prepare';\n  if (reply===opening[scenario]) return 'wording';\n  if (reply?.startsWith('That question gives')) return 'explain';\n  return null;\n}\n",false],"/search.js":["text/javascript; charset=utf-8","const form=document.getElementById('health-search-form');\nconst field=document.getElementById('health-topic');\nconst submit=document.getElementById('health-submit');\nconst status=document.getElementById('search-status');\nconst list=document.getElementById('search-results');\nform.addEventListener('submit',async event=>{\n  event.preventDefault();\n  const query=field.value.trim();\n  if(!query||submit.disabled)return;\n  submit.disabled=true;\n  list.replaceChildren();\n  status.textContent='Searching MedlinePlus.gov…';\n  try {\n    const response=await fetch('/api/search',{\n      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query}),\n      signal:AbortSignal.timeout(9000)\n    });\n    const data=await response.json();\n    if(!response.ok){status.textContent=data.error||'Search unavailable.';return;}\n    for(const row of data.results) {\n      const item=document.createElement('li'),link=document.createElement('a');\n      link.href=row.url;link.textContent=row.title;item.append(link);list.append(item);\n    }\n    status.textContent=data.results.length?'Results from MedlinePlus.gov':'No matches on MedlinePlus.gov. Try a shorter topic.';\n  } catch {status.textContent='Couldn’t reach MedlinePlus. Try again shortly.';}\n  finally {submit.disabled=false;}\n});\n\nconst hospitalForm=document.getElementById('hospital-form');\nconst zipInput=document.getElementById('hospital-zip');\nconst hospitalStatus=document.getElementById('hospital-status');\nconst hospitalList=document.getElementById('hospital-results');\nconst hospitalSubmit=document.getElementById('hospital-submit');\nhospitalForm.addEventListener('submit',async e=>{\n  e.preventDefault();\n  const zip=zipInput.value.trim();\n  if(!/^\\d{5}$/.test(zip)||hospitalSubmit.disabled)return;\n  hospitalSubmit.disabled=true;\n  hospitalList.replaceChildren();\n  hospitalStatus.textContent='Checking the Medicare hospital directory…';\n  try {\n    const r=await fetch('/api/hospitals?zip='+zip,{signal:AbortSignal.timeout(9000)});\n    const data=await r.json();\n    if(!r.ok){hospitalStatus.textContent=data.error||'Directory unavailable.';return;}\n    for(const h of data.results){\n      const item=document.createElement('li'),title=document.createElement('strong'),address=document.createElement('p');\n      title.textContent=h.name;address.textContent=[h.address,h.phone,h.emergencyServices===true?'Emergency department listed':h.emergencyServices===false?'No emergency department listed':''].filter(Boolean).join(' · ');\n      item.append(title,address);\n      for(const [label,url] of [['Directions',h.directions],['Medicare listing',h.listing]]){\n        const link=document.createElement('a');link.href=url;link.textContent=label;item.append(link,document.createTextNode('  '));\n      }\n      hospitalList.append(item);\n    }\n    hospitalStatus.textContent=data.results.length\n      ? 'Medicare-listed hospitals in ZIP '+zip+'. Call ahead to confirm services.'\n      : 'No hospitals listed in ZIP '+zip+'. Try a nearby ZIP or use Medicare Care Compare below.';\n  } catch {hospitalStatus.textContent='Couldn’t reach the hospital directory. Use Medicare Care Compare below.';}\n  finally {hospitalSubmit.disabled=false;}\n});\n",false],"/visit-notes-lab-source.zip":["application/zip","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",true],"/":["text/html; charset=utf-8","<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"description\" content=\"A student AI competition prototype for practicing questions before a healthcare visit.\">\n<title>Overview | Visit Notes Lab</title>\n<link rel=\"stylesheet\" href=\"./style.css\">\n\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"site-header\"><div class=\"wrap header-row\">\n<a class=\"brand\" href=\"./\"><span class=\"brand-mark\" aria-hidden=\"true\">+</span>Visit Notes Lab</a>\n<nav aria-label=\"Main navigation\"><a href=\"./index.html\" aria-current=\"page\">Overview</a><a href=\"./chat.html\">Chat</a><a href=\"./model.html\">Model</a><a href=\"./resources.html\">Resources</a></nav>\n</div></header>\n<main class=\"wrap\" id=\"main\">\n<section class=\"hero\"><div>\n<p class=\"kicker\">Appointment preparation</p>\n<h1>Walk in with<br>better questions.</h1>\n<p class=\"lead\">Turn “I don’t know what to ask” into a short list you can bring to your next appointment.</p>\n<div class=\"actions\"><a class=\"button primary\" href=\"./chat.html\">Open chat</a><a class=\"button\" href=\"./model.html\">How it works</a></div>\n</div><aside class=\"paper\">\n<p class=\"kicker\">First visit example</p>\n<h2>Your visit notes</h2>\n<ol><li>What should we talk about first?</li><li>What are the next steps we agreed on?</li><li>Can I get a written visit summary?</li></ol>\n<p class=\"muted\">A sample list you can make your own.</p>\n</aside></section>\n<section class=\"overview\">\n<div><p class=\"kicker\">How it works</p><h2>Start with what’s on your mind.</h2></div>\n<div><p>Get ready for a first visit, a follow-up, or a conversation about an upcoming test. Use the examples to get unstuck, then write the questions in your own words.</p><p>Ask about what to bring, how to follow up, or when to expect results. Save the questions you want to bring to your clinician.</p></div>\n</section></main>\n<footer class=\"wrap\"><span>Visit Notes Lab</span><a href=\"./resources.html#credits\">Sources &amp; credits</a></footer>\n</body></html>",false]}, {"visit":["What should we talk about first?","What are the next steps we agreed on?","Can I get a written visit summary?"],"follow":["What are we checking at this visit?","What should I write down before my next visit?","How can I ask a question after I leave?"],"test":["What is the test meant to show?","Do I need to do anything before it?","When and how should I expect results?","Who should I ask if I have questions afterward?"]});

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

test('hospital finder uses a valid ZIP only and returns directory results',async()=>{
 const handler=createHandler({}, {}, null, null, null, async zip=>{assert.equal(zip,'92882');return [{name:'Test hospital',listing:'https://www.medicare.gov/care-compare/details/hospital/050329/'}];});
 assert.equal((await handler.fetch(new Request(base+'/api/hospitals?zip=nope'))).status,400);
 assert.equal((await handler.fetch(new Request(base+'/api/hospitals?zip=92882&query=extra'))).status,400);
 const r=await handler.fetch(new Request(base+'/api/hospitals?zip=92882'));
 assert.equal((await r.json()).results[0].name,'Test hospital');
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
