const form=document.getElementById('health-search-form');
const field=document.getElementById('health-topic');
const submit=document.getElementById('health-submit');
const status=document.getElementById('search-status');
const list=document.getElementById('search-results');
form.addEventListener('submit',async event=>{
  event.preventDefault();
  const query=field.value.trim();
  if(!query||submit.disabled)return;
  submit.disabled=true;
  list.replaceChildren();
  status.textContent='Searching MedlinePlus.gov…';
  try {
    const response=await fetch('/api/search',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query}),
      signal:AbortSignal.timeout(9000)
    });
    const data=await response.json();
    if(!response.ok){status.textContent=data.error||'Search unavailable.';return;}
    for(const row of data.results) {
      const item=document.createElement('li'),link=document.createElement('a');
      link.href=row.url;link.textContent=row.title;item.append(link);list.append(item);
    }
    status.textContent=data.results.length?'Results from MedlinePlus.gov':'No matches on MedlinePlus.gov. Try a shorter topic.';
  } catch {status.textContent='Couldn’t reach MedlinePlus. Try again shortly.';}
  finally {submit.disabled=false;}
});
