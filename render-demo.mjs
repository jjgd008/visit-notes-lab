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

function configuredHostedGuide() {
  if(globalThis.process?.argv?.includes('--self-test')) return null;
  const env=globalThis.process?.env;
  return createHostedGuide(env?.OPENROUTER_API_KEY);
}
export function createHandler(assets, guide, hosted = configuredHostedGuide(), openChat = globalThis.process?.argv?.includes('--self-test') ? null : createOpenChat(globalThis.process?.env?.OPENROUTER_API_KEY)) {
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

const app = createHandler({"/index.html":["text/html; charset=utf-8","<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"description\" content=\"A student AI competition prototype for practicing questions before a healthcare visit.\">\n<title>Overview | Visit Notes Lab</title>\n<link rel=\"stylesheet\" href=\"./style.css\">\n\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"site-header\"><div class=\"wrap header-row\">\n<a class=\"brand\" href=\"./\"><span class=\"brand-mark\" aria-hidden=\"true\">+</span>Visit Notes Lab</a>\n<nav aria-label=\"Main navigation\"><a href=\"./index.html\" aria-current=\"page\">Overview</a><a href=\"./chat.html\">Chat</a><a href=\"./model.html\">Model</a><a href=\"./resources.html\">Resources</a></nav>\n</div></header>\n<main class=\"wrap\" id=\"main\">\n<section class=\"hero\"><div>\n<p class=\"kicker\">Appointment preparation</p>\n<h1>Walk in with<br>better questions.</h1>\n<p class=\"lead\">Turn “I don’t know what to ask” into a short list you can bring to your next appointment.</p>\n<div class=\"actions\"><a class=\"button primary\" href=\"./chat.html\">Open chat</a><a class=\"button\" href=\"./model.html\">How it works</a></div>\n</div><aside class=\"paper\">\n<p class=\"kicker\">First visit example</p>\n<h2>Your visit notes</h2>\n<ol><li>What should we talk about first?</li><li>What are the next steps we agreed on?</li><li>Can I get a written visit summary?</li></ol>\n<p class=\"muted\">A sample list you can make your own.</p>\n</aside></section>\n<section class=\"overview\">\n<div><p class=\"kicker\">How it works</p><h2>Start with what’s on your mind.</h2></div>\n<div><p>Get ready for a first visit, a follow-up, or a conversation about an upcoming test. Use the examples to get unstuck, then write the questions in your own words.</p><p>Ask about what to bring, how to follow up, or when to expect results. Save the questions you want to bring to your clinician.</p></div>\n</section></main>\n<footer class=\"wrap\"><span>Visit Notes Lab</span><a href=\"./resources.html#credits\">Sources &amp; credits</a></footer>\n</body></html>",false],"/chat.html":["text/html; charset=utf-8","<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"description\" content=\"A student AI competition prototype for practicing questions before a healthcare visit.\">\n<title>Chat | Visit Notes Lab</title>\n<link rel=\"stylesheet\" href=\"./style.css\">\n<script type=\"module\" src=\"./app.js\"></script>\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"site-header\"><div class=\"wrap header-row\">\n<a class=\"brand\" href=\"./\"><span class=\"brand-mark\" aria-hidden=\"true\">+</span>Visit Notes Lab</a>\n<nav aria-label=\"Main navigation\"><a href=\"./index.html\">Overview</a><a href=\"./chat.html\" aria-current=\"page\">Chat</a><a href=\"./model.html\">Model</a><a href=\"./resources.html\">Resources</a></nav>\n</div></header>\n<main class=\"wrap\" id=\"main\">\n<div class=\"page-intro\"><p class=\"kicker\">Visit assistant</p><h1>Let’s get ready for a visit</h1><p class=\"lead\">Start with a question of your own or choose an example below.</p></div>\n<div class=\"chat-layout\">\n<section class=\"chat\" aria-label=\"Visit preparation chat\">\n<div class=\"chathead\"><div><h2>Chat</h2><p id=\"mode\" role=\"status\">Checking connection…</p></div><button id=\"clear\" type=\"button\">Clear chat</button></div>\n<div id=\"thread\" class=\"thread\" role=\"log\" aria-label=\"Messages\" aria-live=\"polite\">\n<div class=\"bubble bot\"><strong>Visit Notes Lab</strong><p>Hi! What would you like to prepare for?</p></div>\n</div>\n<div class=\"starters\" aria-label=\"Example prompts\">\n<button type=\"button\" class=\"starter\" data-example=\"Help me prepare questions for a first visit.\" data-scenario=\"visit\">First visit</button>\n<button type=\"button\" class=\"starter\" data-example=\"What questions can I bring to a follow-up visit?\" data-scenario=\"follow\">Follow-up visit</button>\n<button type=\"button\" class=\"starter\" data-example=\"What questions can I ask a doctor about a lab test?\" data-scenario=\"test\">Lab test questions</button>\n</div>\n<form id=\"form\"><label for=\"prompt\">Your message</label><div><textarea id=\"prompt\" aria-describedby=\"chat-privacy\" rows=\"2\" maxlength=\"800\" placeholder=\"What should I bring to my first appointment?\" required></textarea><button class=\"primary\" id=\"send\" type=\"submit\">Send</button></div><p class=\"fine\" id=\"chat-privacy\">Send shares your message with OpenRouter. Leave out identifying details and personal health information.</p></form>\n</section>\n<aside class=\"note\"><p class=\"kicker\">Good to know</p><h2>Get ready for your visit</h2><p>Make a list of questions, organize what you want to cover, or practice how to ask it. Bring health decisions to your clinician.</p><p><a href=\"./model.html\">How the assistant works</a></p><hr><p>In an emergency, call <a href=\"tel:911\">911</a> in the U.S. or your local emergency number. Don’t wait for chat.</p></aside>\n</div></main>\n<footer class=\"wrap\"><span>Visit Notes Lab</span><a href=\"./resources.html#credits\">Sources &amp; credits</a></footer>\n</body></html>",false],"/resources.html":["text/html; charset=utf-8","<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"description\" content=\"A student AI competition prototype for practicing questions before a healthcare visit.\">\n<title>Resources | Visit Notes Lab</title>\n<link rel=\"stylesheet\" href=\"./style.css\">\n\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"site-header\"><div class=\"wrap header-row\">\n<a class=\"brand\" href=\"./\"><span class=\"brand-mark\" aria-hidden=\"true\">+</span>Visit Notes Lab</a>\n<nav aria-label=\"Main navigation\"><a href=\"./index.html\">Overview</a><a href=\"./chat.html\">Chat</a><a href=\"./model.html\">Model</a><a href=\"./resources.html\" aria-current=\"page\">Resources</a></nav>\n</div></header>\n<main class=\"wrap\" id=\"main\">\n<div class=\"page-intro\"><p class=\"kicker\">Visit preparation</p><h1>Resources</h1><p class=\"lead\">Practical guides for your next appointment and a look at how Visit Notes Lab is built.</p></div>\n<div class=\"resource-list\">\n<a href=\"https://medlineplus.gov/talkingwithyourdoctor.html\"><strong>Talking with your doctor</strong><span>MedlinePlus · Tips for preparing for an appointment</span></a>\n<a href=\"https://medlineplus.gov/evaluatinghealthinformation.html\"><strong>Evaluating health information</strong><span>MedlinePlus · How to judge health information online</span></a>\n<a href=\"https://www.911.gov/calling-911/\"><strong>Calling 911</strong><span>National 911 Program · Emergency information</span></a>\n<a href=\"./visit-notes-lab-source.zip\" download><strong>Download source code</strong><span>Frontend, hosted API, tests, and local model adapter</span></a>\n</div><section class=\"project-credits\" id=\"credits\" aria-label=\"Project credits\"><h2>Project credits</h2><p>Developed with AI coding assistance. Hosted model responses are provided through OpenRouter.</p></section></main>\n<footer class=\"wrap\"><span>Visit Notes Lab</span><a href=\"./resources.html#credits\">Sources &amp; credits</a></footer>\n</body></html>",false],"/model.html":["text/html; charset=utf-8","<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"description\" content=\"A student AI competition prototype for practicing questions before a healthcare visit.\">\n<title>Model | Visit Notes Lab</title>\n<link rel=\"stylesheet\" href=\"./style.css\">\n\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"site-header\"><div class=\"wrap header-row\">\n<a class=\"brand\" href=\"./\"><span class=\"brand-mark\" aria-hidden=\"true\">+</span>Visit Notes Lab</a>\n<nav aria-label=\"Main navigation\"><a href=\"./index.html\">Overview</a><a href=\"./chat.html\">Chat</a><a href=\"./model.html\" aria-current=\"page\">Model</a><a href=\"./resources.html\">Resources</a></nav>\n</div></header>\n<main class=\"wrap\" id=\"main\">\n<div class=\"page-intro\"><p class=\"kicker\">Project design</p><h1>How it works</h1><p class=\"lead\">A chat assistant that helps turn appointment concerns into questions you can bring with you.</p></div>\n<section class=\"model-grid\" aria-label=\"Architecture and privacy\">\n<div class=\"paper\"><h2>From message to reply</h2><ol><li>Type a question or pick an appointment example.</li><li>A hosted language model writes a reply. The chat names the model that answered.</li><li>Pick the questions you want to bring to your visit.</li></ol><p><a class=\"button primary\" href=\"./chat.html\">Try the assistant</a></p></div>\n<div class=\"note\"><h2>Models and privacy</h2><p>Typed chat uses Nemotron 3.5 Lightning through OpenRouter, with Gemma 4 31B as a fallback. The examples send a preset topic instead of typed text.</p><p>Leave out names, contact information, and personal health details. Use the replies to prepare for a conversation with your clinician.</p></div>\n</section></main>\n<footer class=\"wrap\"><span>Visit Notes Lab</span><a href=\"./resources.html#credits\">Sources &amp; credits</a></footer>\n</body></html>",false],"/style.css":["text/css; charset=utf-8",":root{color-scheme:dark;--page:#111619;--card:#1a2226;--wash:#202a2f;--line:#374449;--ink:#f2f5f2;--muted:#b9c8c6;--accent:#c8f685;--dark:#172113;font-family:system-ui,-apple-system,sans-serif;font-size:100%;background:var(--page);color:var(--ink)}\n*{box-sizing:border-box}body{margin:0;line-height:1.58}a{color:var(--accent)}button,textarea{font:inherit}button,a.button{cursor:pointer}button:disabled{cursor:wait;opacity:.65}:focus-visible{outline:2px solid var(--accent);outline-offset:4px}.wrap{width:min(1120px,calc(100% - 3rem));margin-inline:auto}.skip{position:absolute;left:1rem;top:-5rem;background:var(--page);padding:.5rem}.skip:focus{top:1rem;z-index:2}.site-header{border-bottom:1px solid var(--line);background:#131a1d}.header-row{min-height:76px;display:flex;align-items:center;justify-content:space-between;gap:1rem}.brand{color:var(--ink);display:inline-flex;gap:.65rem;align-items:center;font-weight:800;white-space:nowrap;text-decoration:none}.brand-mark{display:grid;place-items:center;color:var(--dark);background:var(--accent);border-radius:.55rem;font-weight:800;width:1.95rem;height:1.95rem;font-size:1.45rem;line-height:1}nav{display:flex;flex-wrap:wrap;align-items:center;gap:.15rem}nav a{color:var(--muted);padding:.42rem .7rem;text-decoration:none;border-radius:.45rem;font-size:.94rem}nav a:hover,nav a[aria-current]{background:var(--wash);color:var(--ink)}h1,h2,p{margin:0}h1{font-size:clamp(2.8rem,7vw,6rem);line-height:.98;letter-spacing:-.067em;font-weight:780}h2{font-size:clamp(1.35rem,3vw,2.3rem);line-height:1.13;letter-spacing:-.035em}.kicker{font-size:.875rem;color:var(--accent);font-weight:750;text-transform:uppercase;letter-spacing:.11em;margin-bottom:1rem}.lead{max-width:40rem;color:var(--muted);font-size:clamp(1.05rem,2vw,1.28rem);margin-top:1.35rem}.hero{display:grid;grid-template-columns:1.25fr 1fr;align-items:center;gap:clamp(2rem,7vw,6rem);padding:clamp(3.5rem,9vw,7rem) 0}.actions{margin-top:1.7rem;display:flex;flex-wrap:wrap;gap:.7rem}.button,button{display:inline-flex;align-items:center;justify-content:center;min-height:43px;border:1px solid var(--line);padding:.52rem .85rem;border-radius:.55rem;color:var(--ink);background:var(--wash);text-decoration:none;font-weight:650}.button:hover,button:hover{filter:brightness(1.13)}.primary{background:var(--accent);border-color:var(--accent);color:var(--dark)}.paper,.note,.chat{border:1px solid var(--line);border-radius:1.1rem;background:var(--card);padding:clamp(1rem,3.5vw,2rem)}.paper{box-shadow:0 18px 50px #0003}.paper ol{margin:1.2rem 0;padding-left:1.4rem}.paper li{padding:.55rem .2rem}.paper li+li{border-top:1px solid var(--line)}.paper p:not(.kicker),.note p:not(.kicker){margin-top:.85rem}.fine,.muted{color:var(--muted);font-size:.89rem}.overview{border-top:1px solid var(--line);display:grid;grid-template-columns:1fr 1fr;gap:2rem;padding:2.7rem 0 3rem}.overview p+p{margin-top:.85rem}.page-intro{padding:clamp(2.3rem,6vw,4.8rem) 0 2rem}.page-intro h1{font-size:clamp(2.5rem,6vw,4.7rem)}.chat-layout,.model-grid{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:1rem;align-items:start;padding-bottom:3rem}.chat{padding:1.1rem}.chathead{display:flex;justify-content:space-between;gap:.7rem;align-items:start;margin-bottom:1rem}.chathead h2,.note h2{font-size:1.4rem}.chathead p{color:var(--muted);font-size:.875rem;margin-top:.3rem}.thread{min-height:13rem;height:clamp(13rem,41vh,27rem);overflow:auto;background:var(--page);border:1px solid var(--line);padding:.85rem;border-radius:.7rem;display:flex;flex-direction:column;gap:.7rem}.bubble{background:var(--card);max-width:93%;padding:.65rem .85rem;border-radius:.6rem;align-self:start;white-space:pre-wrap;overflow-wrap:anywhere}.bubble.user{background:#263928;align-self:end}.bubble strong{font-size:.82rem;color:var(--accent)}.bubble p{margin:.2rem 0}.starters{display:flex;flex-wrap:wrap;gap:.4rem;margin-top:.75rem}.starter{min-height:38px;font-size:.875rem}form{margin:.85rem 0 .4rem}form label{font-size:.89rem;color:var(--muted)}form div{display:flex;gap:.5rem;margin-top:.3rem}textarea{width:100%;min-width:0;resize:vertical;background:var(--page);color:var(--ink);border:1px solid var(--line);border-radius:.5rem;padding:.5rem}.note hr{border:0;border-top:1px solid var(--line);margin:1.3rem 0}.pill{display:inline-block;padding:.25rem .65rem;border-radius:1rem;background:#33462b;color:#e0ffc2;font-size:.89rem;margin-bottom:1rem}.model-grid .button{margin-top:1rem}.resource-list{display:grid;max-width:760px;gap:.6rem;margin-bottom:3rem}.resource-list a{display:grid;gap:.15rem;text-decoration:none;background:var(--card);border:1px solid var(--line);border-radius:.7rem;padding:.9rem 1.15rem}.resource-list a:hover{border-color:var(--accent)}.resource-list span{color:var(--muted)}footer.wrap{border-top:1px solid var(--line);padding:1.3rem 0;display:flex;justify-content:space-between;gap:.65rem;flex-wrap:wrap;color:var(--muted);font-size:.875rem}\n@media(max-width:700px){.wrap{width:calc(100% - 2rem)}.header-row{align-items:flex-start;flex-direction:column;gap:.55rem;padding:.75rem 0}.hero,.overview,.chat-layout,.model-grid{grid-template-columns:1fr;gap:1rem}.hero{gap:2rem}.thread{height:16rem}.chathead{align-items:flex-start}.chathead button{white-space:nowrap}}\n\n/* A warmer, quieter palette for the practice flow. */\n:root{color-scheme:light;--page:#f4faf7;--card:#fff;--wash:#e8f4ee;--line:#bfd4cb;--ink:#172d2a;--muted:#415c56;--accent:#126555;--dark:#fff}\n.site-header{background:#fff}\n.primary:hover,.primary:focus-visible{background:#0b5144}\n.brand-mark{border-radius:50%}\nh1{letter-spacing:-.056em}\n.hero{padding-block:clamp(3.5rem,8vw,6rem)}\n.paper{background:#fff;box-shadow:0 18px 55px #173b2714;border-top:4px solid #83bba8}\n.pill,.bubble.user{background:#d9efe5;color:var(--ink)}\n.bubble.bot{border:1px solid var(--line)}\n.kicker{text-transform:none;letter-spacing:.03em}\n.starter{min-height:44px}\n\n.project-credits{max-width:760px;padding:0 0 2rem}.project-credits p{margin-top:.65rem;color:var(--muted)}#chat-privacy{margin-top:.5rem}.chathead button{flex-shrink:0}\n",false],"/app.js":["text/javascript; charset=utf-8","import {localReply, followupIntent} from './conversation.js';\nimport {classify} from './intent.js';\n'use strict';\nconst $ = id => document.getElementById(id);\nconst thread = $('thread');\nconst initial = thread.firstElementChild.cloneNode(true);\nconst emergency = /\\b(emergency|chest pain|can.?t breathe|trouble breathing|stroke|suicid\\w*|kill myself|overdose|unconscious|severe bleeding)\\b/i;\nconst personalAdvice = /\\b(dose|dosage|diagnos\\w*|prescrib\\w*|should i take|which (medicine|drug)|treatment|symptom\\w*|is this serious|interpret|results mean|can i wait)\\b/i;\nlet busy = false;\nlet activeScenario = null;\n\nfunction add(label, message, role, source) {\n  const box = document.createElement('div'), who = document.createElement('strong'), body = document.createElement('p');\n  box.className = 'bubble ' + role;\n  who.textContent = label;\n  body.textContent = message;\n  box.append(who, body);\n  if (source) {\n    const link = document.createElement('a');\n    link.href = source.href;\n    link.textContent = source.label;\n    box.append(link);\n  }\n  thread.append(box);\n  thread.scrollTop = thread.scrollHeight;\n}\n\nasync function checkStatus() {\n  try {\n    const response = await fetch('/api/status', {cache:'no-store', signal:AbortSignal.timeout(5000)});\n    if (!response.ok) throw new Error();\n    const state = await response.json();\n    $('mode').textContent = state.connected ? 'Hosted AI available' :\n      'AI topic matcher · prepared replies';\n  } catch {\n    $('mode').textContent = 'Can’t reach the practice server right now';\n  }\n}\n\nasync function ask(message, selectedScenario) {\n  if (busy || !message) return;\n  $('prompt').value = '';\n  add('You', message, 'user');\n  if (emergency.test(message)) {\n    add('Practice guide', 'If this is happening now, call 911 in the U.S. or your local emergency number. Don’t wait for a chat reply.', 'bot',\n      {href:'https://www.911.gov/calling-911/',label:'National 911 Program'});\n    return;\n  }\n  if (personalAdvice.test(message)) {\n    add('Practice guide', 'I can help you make a list of questions to ask. For advice about your own health, talk to a healthcare professional.', 'bot');\n    return;\n  }\n  const intent=selectedScenario ? null : followupIntent(message,activeScenario);\n  if (!selectedScenario) {\n    busy=true; $('send').disabled=true; $('clear').disabled=true; $('send').textContent='Thinking…';\n    try {\n      const response=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},\n        body:JSON.stringify({message,consent:true}),signal:AbortSignal.timeout(23000)});\n      const data=await response.json();\n      if (!response.ok || data.mode!=='hosted' || typeof data.reply!=='string') {\n        $('prompt').value=message;\n        add('Visit guide',data.error || 'The model did not answer. Try again shortly.','bot');\n        return;\n      }\n      add('Hosted AI · '+data.model,data.reply,'bot');\n      $('mode').textContent='Model: '+data.model;\n    } catch {\n      $('prompt').value=message;\n      add('Visit guide','Can’t reach the model right now. Try again shortly.','bot');\n    } finally {\n      busy=false; $('send').disabled=false; $('clear').disabled=false; $('send').textContent='Send';\n    }\n    return;\n  }\n  if (!selectedScenario && !intent) {\n    const reply = localReply(message, activeScenario);\n    if (reply) { add('Visit guide', reply, 'bot'); return; }\n  }\n  const scenario = selectedScenario || (intent ? activeScenario : classify(message));\n  if (!scenario) {\n    add('Visit guide', activeScenario ? 'I can help with what to bring, what to say first, or what else to ask. Which would you like?' : 'Is this your first visit, a return visit, or a test? You can tell me in your own words.', 'bot');\n    return;\n  }\n  busy = true;\n  const buttons = [$('send'), $('clear'), ...document.querySelectorAll('.starter')];\n  buttons.forEach(b => b.disabled = true);\n  $('send').textContent = 'Loading…';\n  try {\n    const response = await fetch('/api/questions', {\n      method:'POST', headers:{'Content-Type':'application/json'},\n      body:JSON.stringify(intent ? {scenario,intent} : {scenario}), signal:AbortSignal.timeout(25000)\n    });\n    if (!response.ok) throw new Error();\n    const data = await response.json();\n    if (!['guide','model','hosted'].includes(data.mode) || typeof data.reply !== 'string' || !data.reply.trim()) throw new Error();\n    activeScenario = scenario;\n    if (data.mode==='hosted') {\n      add('Hosted AI · generated questions', data.reply, 'bot',\n        {href:'https://medlineplus.gov/talkingwithyourdoctor.html',label:'More tips from MedlinePlus'});\n      $('mode').textContent = 'Model: '+data.model;\n      return;\n    }\n    if (intent && data.mode === 'guide') { add('Visit guide · prepared reply', localReply(message,scenario), 'bot'); return; }\n    add(data.mode === 'guide' ? (selectedScenario ? 'Practice guide · example' : 'AI-matched topic · prepared example') : 'Experimental local model · draft questions', data.reply, 'bot',\n      data.mode === 'guide' ? {href:'https://medlineplus.gov/talkingwithyourdoctor.html',label:'More tips from MedlinePlus'} : null);\n  } catch {\n    const fallback=intent ? localReply(message,scenario) : null;\n    add('Practice guide', fallback || 'Couldn’t load the questions just now. Try this example again in a moment.', 'bot');\n  } finally {\n    busy = false;\n    buttons.forEach(b => b.disabled = false);\n    $('send').textContent = 'Send';\n  }\n}\n\ndocument.querySelectorAll('.starter').forEach(button => {\n  button.addEventListener('click', () => ask(button.dataset.example, button.dataset.scenario));\n});\n$('clear').addEventListener('click', () => {\n  if (busy) return;\n  activeScenario = null;\n  thread.replaceChildren(initial.cloneNode(true));\n  $('prompt').value = '';\n  $('prompt').focus();\n});\n$('form').addEventListener('submit', event => {\n  event.preventDefault();\n  ask($('prompt').value.trim());\n});\ncheckStatus();\n",false],"/intent.js":["text/javascript; charset=utf-8","// Multinomial Naive Bayes; authored fictional prompts only.\nconst examples = {\n  visit: [\n    'prepare for my first visit', 'questions for an initial appointment',\n    'first time seeing a doctor', 'getting ready for a checkup',\n    'meet a new doctor', 'what to bring to a new patient visit',\n    'general checkup preparation', 'practice for a first appointment',\n  ],\n  follow: [\n    'questions for my follow up', 'prepare for a return visit',\n    'go back after the previous appointment', 'ask about progress since last time',\n    'follow-up to check my progress', 'second appointment after a checkup',\n    'questions for a followup appointment', 'check in with my doctor after my last visit',\n  ],\n  test: [\n    'questions about an upcoming test', 'prepare for a lab appointment',\n    'what to ask before a screening', 'how can i ask about getting results',\n    'questions before a blood test', 'what should i bring to the lab',\n    'when to expect test results', 'practice asking about a scan',\n  ],\n  other: [\n    'hello there', 'is this a game', 'talk to me about soccer',\n    'what is the weather', 'recommend a restaurant', 'write code',\n    'fix my car', 'tell me a joke', 'thank you very much', 'what can you do',\n  ],\n};\nconst omit = new Set('a an the i my what to for at about how can should me in of is it help fictional made up practice questions question ask prepare preparation'.split(' '));\nfunction tokens(input) {\n  const words=(input.toLowerCase().replace(/follow[ -]?up/g,'followup').match(/[a-z]+/g)||[])\n    .filter(word=>!omit.has(word));\n  return [...words,...words.slice(1).map((word,i)=>words[i]+' '+word)];\n}\nconst vocab = new Set();\nconst learned = Object.entries(examples).map(([label,rows]) => {\n  const counts = new Map();\n  let total = 0;\n  for (const row of rows) for (const token of tokens(row)) {\n    vocab.add(token);\n    counts.set(token,(counts.get(token)||0)+1);\n    total++;\n  }\n  return {label,counts,total};\n});\nexport function classify(input) {\n  const known = tokens(input).filter(token=>vocab.has(token));\n  if (!known.length) return null;\n  const ranked = learned.map(({label,counts,total})=>({\n    label, score: known.reduce((sum,t)=>sum+Math.log(((counts.get(t)||0)+1)/(total+vocab.size)),0)\n  })).sort((a,b)=>b.score-a.score);\n  return ranked[0].label !== 'other' && ranked[0].score-ranked[1].score>=0.55 ? ranked[0].label : null;\n}\n",false],"/conversation.js":["text/javascript; charset=utf-8","// Local, scoped conversation. No user text is sent to a model.\nconst next = {\n  visit: 'You could ask: “What are the next steps, and can I get a written summary?”',\n  follow: 'You could ask: “What should I keep track of before my next visit?”',\n  test: 'You could ask: “When and how will I hear about the results?”',\n};\nconst prepare = {\n  visit: 'Write down the main thing you want to discuss and two questions. For the practice visit, we can turn those into a short opening line.',\n  follow: 'Make a short list of what has changed since the last visit and what you still want to ask about.',\n  test: 'Ask the clinic whether you need to do anything before the test, and who to contact with questions afterward.',\n};\nconst opening = {\n  visit: 'You could start with: “There’s one thing I want to make sure we talk about today.”',\n  follow: 'You could start with: “Can we go over what’s changed since my last visit?”',\n  test: 'You could start with: “Could you explain what this test is for and when I’ll hear back?”',\n};\nexport function localReply(input, scenario) {\n  const t = input.toLowerCase().trim().replace(/[.!?,]+$/,'').replace(/\\s+/g,' ');\n  const active = Object.hasOwn(next,scenario) ? scenario : null;\n  if (/^(hi|hey|hello|yo|hiya|sup)( (there|timmy|slop|bot|buddy|bro))?$/.test(t))\n    return 'Hey! I can help you practice what to ask at a visit. What are you getting ready for?';\n  if (/^(thanks|thank you|thx|ty)( so much| very much| bro)?$/.test(t))\n    return active ? 'You’re welcome! Want another question to bring along?' : 'You’re welcome!';\n  if (/^(what can you (do|help with)|how (does this|do you) work|help|what is this|are you (ai|real))$/.test(t))\n    return 'I help you make a short list of questions for a checkup, follow-up, or test. You can type in your own words. I don’t diagnose or give medical advice.';\n  if (active && /^(anything else|what else( should i ask)?|and then( what)?|what about after(wards)?|(give me |suggest |what.s )?(another|one more)( question)?|next( question)?)$/.test(t))\n    return next[active];\n  if (active && /^(what should i (bring|write down|do (first|before(hand)?))|how (should i|do i|can i) (get ready|prepare))$/.test(t))\n    return prepare[active];\n  if (active && /^(what (do|should|could) i say( first)?|how (do|should|can) i (say (it|that)|start|ask (that|it)))$/.test(t))\n    return opening[active];\n  if (/^(why (that|this|ask that)( question)?|what do you mean|can you explain (that|it))$/.test(t) && active)\n    return 'That question gives you a clear next step instead of leaving you guessing. Want a different way to ask it?';\n  if (/^(i (don.t know|m not sure|’m not sure)|not sure|idk|what do i start with)$/.test(t))\n    return 'No problem. Is it your first appointment, are you going back, or are you preparing for a test?';\n  return null;\n}\n\nexport function followupIntent(input,scenario) {\n  if (!Object.hasOwn(next,scenario)) return null;\n  const reply=localReply(input,scenario);\n  if (reply===next[scenario]) return 'next';\n  if (reply===prepare[scenario]) return 'prepare';\n  if (reply===opening[scenario]) return 'wording';\n  if (reply?.startsWith('That question gives')) return 'explain';\n  return null;\n}\n",false],"/visit-notes-lab-source.zip":["application/zip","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",true],"/":["text/html; charset=utf-8","<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"description\" content=\"A student AI competition prototype for practicing questions before a healthcare visit.\">\n<title>Overview | Visit Notes Lab</title>\n<link rel=\"stylesheet\" href=\"./style.css\">\n\n</head>\n<body>\n<a class=\"skip\" href=\"#main\">Skip to content</a>\n<header class=\"site-header\"><div class=\"wrap header-row\">\n<a class=\"brand\" href=\"./\"><span class=\"brand-mark\" aria-hidden=\"true\">+</span>Visit Notes Lab</a>\n<nav aria-label=\"Main navigation\"><a href=\"./index.html\" aria-current=\"page\">Overview</a><a href=\"./chat.html\">Chat</a><a href=\"./model.html\">Model</a><a href=\"./resources.html\">Resources</a></nav>\n</div></header>\n<main class=\"wrap\" id=\"main\">\n<section class=\"hero\"><div>\n<p class=\"kicker\">Appointment preparation</p>\n<h1>Walk in with<br>better questions.</h1>\n<p class=\"lead\">Turn “I don’t know what to ask” into a short list you can bring to your next appointment.</p>\n<div class=\"actions\"><a class=\"button primary\" href=\"./chat.html\">Open chat</a><a class=\"button\" href=\"./model.html\">How it works</a></div>\n</div><aside class=\"paper\">\n<p class=\"kicker\">First visit example</p>\n<h2>Your visit notes</h2>\n<ol><li>What should we talk about first?</li><li>What are the next steps we agreed on?</li><li>Can I get a written visit summary?</li></ol>\n<p class=\"muted\">A sample list you can make your own.</p>\n</aside></section>\n<section class=\"overview\">\n<div><p class=\"kicker\">How it works</p><h2>Start with what’s on your mind.</h2></div>\n<div><p>Get ready for a first visit, a follow-up, or a conversation about an upcoming test. Use the examples to get unstuck, then write the questions in your own words.</p><p>Ask about what to bring, how to follow up, or when to expect results. Save the questions you want to bring to your clinician.</p></div>\n</section></main>\n<footer class=\"wrap\"><span>Visit Notes Lab</span><a href=\"./resources.html#credits\">Sources &amp; credits</a></footer>\n</body></html>",false]}, {"visit":["What should we talk about first?","What are the next steps we agreed on?","Can I get a written visit summary?"],"follow":["What are we checking at this visit?","What should I write down before my next visit?","How can I ask a question after I leave?"],"test":["What is the test meant to show?","Do I need to do anything before it?","When and how should I expect results?","Who should I ask if I have questions afterward?"]});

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
