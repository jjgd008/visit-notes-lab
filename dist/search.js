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

const hospitalForm=document.getElementById('hospital-form');
const zipInput=document.getElementById('hospital-zip');
const hospitalStatus=document.getElementById('hospital-status');
const hospitalList=document.getElementById('hospital-results');
const hospitalSubmit=document.getElementById('hospital-submit');
hospitalForm.addEventListener('submit',async e=>{
  e.preventDefault();
  const zip=zipInput.value.trim();
  if(!/^\d{5}$/.test(zip)||hospitalSubmit.disabled)return;
  hospitalSubmit.disabled=true;
  hospitalList.replaceChildren();
  hospitalStatus.textContent='Checking the Medicare hospital directory…';
  try {
    const r=await fetch('/api/hospitals?zip='+zip,{signal:AbortSignal.timeout(9000)});
    const data=await r.json();
    if(!r.ok){hospitalStatus.textContent=data.error||'Directory unavailable.';return;}
    for(const h of data.results){
      const item=document.createElement('li'),title=document.createElement('strong'),address=document.createElement('p');
      title.textContent=h.name;address.textContent=[h.address,h.phone,h.emergencyServices===true?'Emergency department listed':h.emergencyServices===false?'No emergency department listed':''].filter(Boolean).join(' · ');
      item.append(title,address);
      for(const [label,url] of [['Directions',h.directions],['Medicare listing',h.listing]]){
        const link=document.createElement('a');link.href=url;link.textContent=label;item.append(link,document.createTextNode('  '));
      }
      hospitalList.append(item);
    }
    hospitalStatus.textContent=data.results.length
      ? 'Medicare-listed hospitals in ZIP '+zip+'. Call ahead to confirm services.'
      : 'No hospitals listed in ZIP '+zip+'. Try a nearby ZIP or use Medicare Care Compare below.';
  } catch {hospitalStatus.textContent='Couldn’t reach the hospital directory. Use Medicare Care Compare below.';}
  finally {hospitalSubmit.disabled=false;}
});
