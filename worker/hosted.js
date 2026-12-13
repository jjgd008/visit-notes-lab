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
