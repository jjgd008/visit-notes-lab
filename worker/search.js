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

// Public CMS Hospital General Information snapshot retrieved 2026-12-13.
async function searchHospitals(zip) {
  return (Object.hasOwn(hospitalDirectory,zip)?hospitalDirectory[zip]:[]).map(
    ([id,name,street,city,state,phone,emergency])=>{
      const address=[street,city,state,zip].filter(Boolean).join(', ');
      return {name,address,phone,emergencyServices:emergency==='Yes'?true:emergency==='No'?false:null,
        listing:'https://www.medicare.gov/care-compare/details/hospital/'+id+'/',
        directions:'https://www.google.com/maps/dir/?'+new URLSearchParams({api:'1',destination:name+' '+address})};
    });
}
