// ---- Writes (create / delete / update), all through the gated proxy endpoint. ----
// What "Generate app description" last returned for the open form. Sent with the save so the
// server can log every field the admin changed as scraper training data (scrape_corrections),
// then cleared: one generation is compared with one save.
let lastGenerated=null;
const takeGenerated=()=>{const g=lastGenerated;lastGenerated=null;return g;};
async function createRecord(fields){
  const r=await fetch(apiUrl(CONFIG.proxyUrl),{method:'POST',headers:{'Content-Type':'application/json',...devHeaders()},body:JSON.stringify({fields,generated:takeGenerated()})});
  if(!r.ok){ let m=''; try{m=(await r.json()).error||'';}catch(e){} throw new Error(m||`request failed (${r.status})`); }
  const rec=await r.json(); return normalize(rec.fields||rec, rec.id);
}
async function deleteRecord(id){
  const r=await fetch(apiUrl(`${CONFIG.proxyUrl}/${encodeURIComponent(id)}`),{method:'DELETE',headers:devHeaders()});
  if(!r.ok){ let m=''; try{m=(await r.json()).error||'';}catch(e){} throw new Error(m||`request failed (${r.status})`); }
}
// `unreviewed`: a save no person looked at first, which the scraper doesn't learn from (server.js).
async function updateRecord(id,fields,{unreviewed=false}={}){
  const r=await fetch(apiUrl(`${CONFIG.proxyUrl}/${encodeURIComponent(id)}`),{method:'PATCH',headers:{'Content-Type':'application/json',...devHeaders()},body:JSON.stringify({fields,...(unreviewed?{unreviewed:true}:{}),generated:takeGenerated()})});
  if(!r.ok){let m='';try{m=(await r.json()).error||'';}catch(e){}throw new Error(m||`request failed (${r.status})`);}
  const rec=await r.json();return normalize(rec.fields||rec,rec.id);
}
