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
        try {return json({source:'Medicare Provider Data Catalog',snapshotRetrieved:'2026-12-13',results:await hospitals(zip)});}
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
