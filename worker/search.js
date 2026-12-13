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
