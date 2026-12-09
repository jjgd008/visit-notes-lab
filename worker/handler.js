export function createHandler(assets, guide) {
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
        return json({mode:'guide', connected:false});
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
              Object.keys(data).length !== 1 || !Object.hasOwn(guide, data.scenario)) throw new Error('Unknown scenario');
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
