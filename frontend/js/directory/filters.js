// Build the entity filter dropdown
function buildEntityFilter(){
  fEntity.innerHTML=`<option value="">Any</option>${activeEntityNames().map(e=>`<option value="${esc(e)}">${esc(e)}</option>`).join('')}`;
}

async function loadCategories(){
  try{
    const r=await fetch(apiUrl('/api/categories'),{headers:devHeaders()});
    const body=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(body.error||`request failed (${r.status})`);
    CATEGORY_LIST=body.categories||[];
    if(CATEGORY_LIST.length) CATEGORIES=CATEGORY_LIST.map(c=>c.name);
    categoriesError='';
  }catch(e){ CATEGORY_LIST=[]; categoriesError=e.message||String(e); }
  buildCategoryFilter();
}
async function loadFolders(){
  try{
    const r=await fetch(apiUrl('/api/folders'),{headers:devHeaders()});
    const body=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(body.error||`request failed (${r.status})`);
    FOLDER_LIST=body.folders||[];
    VENDOR_NAMES=body.vendorNames||[];
    VENDOR_OPTIONS=body.vendorOptions||VENDOR_NAMES.map(name=>({name}));   // admins only: vendor_information rows for the Add a vendor search
    VENDOR_TABLE=body.vendorTable||null;   // admins only: names in vendor_information, for New vendor
    foldersError='';
  }catch(e){ FOLDER_LIST=[]; foldersError=e.message||String(e); }
}
async function loadEntities(){
  try{
    const r=await fetch(apiUrl('/api/entities'),{headers:devHeaders()});
    const body=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(body.error||`request failed (${r.status})`);
    ENTITY_LIST=body.entities||[];
    entitiesError='';
  }catch(e){ ENTITY_LIST=[]; entitiesError=e.message||String(e); }
  buildEntityFilter();
}

// Populated once app data is in: the canonical taxonomy plus any other category an app record uses.
function buildCategoryFilter(){
  const cur=fCategory.value;
  const cats=[...new Set([...CATEGORIES,...APPS.map(a=>a.category).filter(Boolean)])].sort((a,b)=>a.localeCompare(b));
  fCategory.innerHTML='<option value="">Any</option>'+cats.map(c=>`<option>${esc(c)}</option>`).join('');
  if(cats.includes(cur)) fCategory.value=cur;
}
// The core business applications, in the four groups of IT's "SaaS categories for core business
// applications". Membership is the app's Core Group field (admins set it in Add/Edit App); the
// ids are what is stored, so a label can be reworded without touching the data.
const CORE_GROUPS=[
  {id:'identity',label:'Identity & access / Core / AI enablers',color:'#2f7d5b'},
  {id:'business',label:'Business functions (Systems of record)',color:'#b45f1a'},
  {id:'security',label:'Security & infrastructure',color:'#3f7d8f'},
  {id:'productivity',label:'Work & Productivity',color:'#3b6a8f'},
];
const coreGroupOf=a=>CORE_GROUPS.find(g=>g.id===a.coreGroup)||null;
// Add/Edit App: "Core business application" Yes/No, and when Yes, which of the four groups.
// The group is suggested (suggestCoreGroup) until the admin picks one themselves; what's saved is
// still just the Core Group field, "" for No. The hidden "" option is what No leaves selected.
const coreFieldHtml=(p,cur)=>`<label>Core business application</label>
      <select id="${p}_isCore"><option value="No"${cur?'':' selected'}>No</option><option value="Yes"${cur?' selected':''}>Yes</option></select>
      <div id="${p}_coreWrap"${cur?'':' hidden'}><label>Core business group</label>
      <select id="${p}_core"><option value="" hidden${cur?'':' selected'}></option>${CORE_GROUPS.map((g,i)=>`<option value="${g.id}"${g.id===cur?' selected':''}>${i+1}. ${esc(g.label)}</option>`).join('')}</select>
      <div class="field-note" id="${p}_coreNote"></div></div>`;
// Apps named on IT's list (and close relatives) go to the group the list puts them in; anything
// else goes by its Category. Only a starting point: the admin can pick another group before saving.
const CORE_NAME_HINTS=[
  ['identity',/google workspace|g suite|\bokta\b|\bzoom\b|\bslack\b|docusign|chatgpt|openai|\bclaude\b|anthropic|gemini|microsoft copilot/],
  ['business',/salesforce|netsuite|concur|\bjira\b|atlassian|confluence|lattice|adaptive|\blever\b|procore|trinet|github|malbek|simple ?legal|workday|quickbooks|expensify|bill\.com/],
  ['security',/fleet|sophos|splunk|check ?point|harmony sase|perimeter ?81|palo alto|panorama|1password|lastpass|domotz|open ?path|crowdstrike/],
  ['productivity',/airtable|smartsheet|\basana\b|lucid|figma|canva|adobe|notion|grammarly|calendly|\blinear\b|miro|monday\.com|trello|dropbox|loom/],
];
const CORE_CATEGORY_HINTS={
  'IT & Security':'security','Identity & Fraud Prevention':'security',
  'AI & Automation':'identity','Communication & Meetings':'identity',
  'Finance & Accounting':'business','HR & People':'business','Legal & Compliance':'business','Sales & Marketing':'business',
  'Engineering & CAD Software':'business','Developer Tools & Data':'business','Nonprofit & Grants Management':'business',
  'Aviation':'business','Marine & Yacht Operations':'business',
};
let syncAddCore=()=>{};   // set while Add App is open; re-suggests after Generate fills Category
function suggestCoreGroup(name,category){
  const n=String(name||'').toLowerCase();
  const hit=n&&CORE_NAME_HINTS.find(([,re])=>re.test(n));
  if(hit) return {id:hit[0],why:'its name (IT\u2019s core business applications list)'};
  if(CORE_CATEGORY_HINTS[category]) return {id:CORE_CATEGORY_HINTS[category],why:`its Category, ${category}`};
  return {id:'productivity',why:category?`its Category, ${category}`:'no Category set yet'};
}
// Shows/hides the group and re-suggests it while the admin hasn't chosen one. An app that already
// has a saved group counts as chosen, so editing its Category never moves it on its own.
function wireCoreField(p){
  const yes=$(`#${p}_isCore`),grp=$(`#${p}_core`),wrap=$(`#${p}_coreWrap`),note=$(`#${p}_coreNote`);
  if(!yes||!grp) return ()=>{};
  let chosen=grp.value?'Change the group here if it\u2019s wrong.':'';   // the note to show once chosen
  const sync=()=>{
    const on=yes.value==='Yes';
    wrap.hidden=!on;
    if(!on){ grp.value=''; chosen=''; return; }
    if(chosen){ note.textContent=chosen; return; }
    const s=suggestCoreGroup($(`#${p}_name`)&&$(`#${p}_name`).value,$(`#${p}_cat`)&&$(`#${p}_cat`).value);
    grp.value=s.id;
    note.textContent=`Suggested from ${s.why}. Change it if it\u2019s wrong.`;
  };
  yes.addEventListener('change',sync);
  grp.addEventListener('change',()=>{ chosen='Set by you.'; note.textContent=chosen; });
  $(`#${p}_cat`)&&$(`#${p}_cat`).addEventListener('change',sync);
  $(`#${p}_name`)&&$(`#${p}_name`).addEventListener('input',sync);
  sync();
  return sync;
}
// The Folder dropdown on Add/Edit App. "New folder…" makes the folder on the spot (a real write,
// like Add category) and selects it; the app itself only moves in with Save. A folder the app
// carries that has left the list stays offered, so opening the form doesn't quietly clear it.
const NEW_FOLDER='\u0001new';
function folderOptionsHtml(cur){
  const names=FOLDER_LIST.map(f=>f.name);
  if(cur&&!names.some(n=>n.toLowerCase()===cur.toLowerCase())) names.push(cur);
  names.sort((a,b)=>a.localeCompare(b));
  return `<option value="">None</option>${names.map(n=>`<option${cur&&n.toLowerCase()===cur.toLowerCase()?' selected':''}>${esc(n)}</option>`).join('')}<option value="${NEW_FOLDER}">New vendor…</option>`;
}
const folderFieldHtml=(p,cur)=>`<label>Vendor folder</label><select id="${p}_folder">${folderOptionsHtml(cur)}</select>
      <div class="field-note" id="${p}_folderNote">The directory groups apps from the same vendor under one row. Manage vendors lists them all.</div>`;
// Add App only: an app whose Vendor is a folder's name ("Adobe") goes in it unless the admin
// picked something. Returns the re-suggest function for fills that fire no input event.
function wireFolderField(p,{suggest=false}={}){
  const el=$(`#${p}_folder`),note=$(`#${p}_folderNote`); if(!el) return ()=>{};
  let prev=el.value, chosen=false;
  el.addEventListener('change',async()=>{
    if(el.value!==NEW_FOLDER){ prev=el.value; chosen=true; return; }
    el.value=prev;
    const name=(prompt('Name the new vendor:')||'').trim();
    if(!name) return;
    const known=FOLDER_LIST.find(f=>f.name.toLowerCase()===name.toLowerCase());
    if(!known){
      el.disabled=true;
      try{ await folderApi('',{method:'POST',body:JSON.stringify({name})}); await loadFolders(); }
      catch(e){ alert(`Couldn't add the vendor: ${e.message||e}`); return; }
      finally{ el.disabled=false; }
    }
    const pick=known?known.name:name;
    el.innerHTML=folderOptionsHtml(pick); prev=el.value; chosen=true;
    note.textContent=known?`${pick} already exists, so it\u2019s selected.`:`Made the vendor ${pick}. This app goes under it when you save.`;
  });
  if(!suggest) return ()=>{};
  const sync=()=>{
    if(chosen) return;
    const v=($(`#${p}_vendor`)||{}).value||'', f=FOLDER_LIST.find(x=>x.name.toLowerCase()===v.trim().toLowerCase());
    el.value=f?f.name:''; prev=el.value;
    note.textContent=f?`Suggested because the vendor is ${f.name}. Change it if it\u2019s wrong.`:'The directory groups apps from the same vendor under one row. Manage vendors lists them all.';
  };
  $(`#${p}_vendor`)&&$(`#${p}_vendor`).addEventListener('input',sync);
  sync();
  return sync;
}
let syncAddFolder=()=>{};   // set while Add App is open; re-suggests after a fill sets the Vendor
let coreOnly=false;
// The ⚠ filters, folded into one dropdown so they stop crowding the filter row. Ids match the
// dashboard's Needs action cards, so a card and the dropdown are the same filter. `show` decides
// whether the option is offered at all: contract and pricing data are admin-only, and the InfoSec
// date isn't sent to everyone.
const ALERTS=[
  {id:'stale',label:'Stale InfoSec',show:()=>isAdminView()&&infosecAvailable,test:a=>isStale(a)},
  {id:'contract-expired',label:'Contract expired',show:()=>isAdminView()&&APPS.some(a=>a.contract),test:a=>isAdminView()&&contractExpired(a)},
  {id:'manual-pricing',label:'Needs manual pricing',show:()=>isAdminView()&&APPS.some(needsManualPricing),test:a=>isAdminView()&&needsManualPricing(a)},
];
// Rebuilt rather than hiding <option>s, which Safari ignores. A selected alert that is no longer
// offered (e.g. leaving admin view) drops back to All alerts.
function buildAlertFilter(){
  const shown=ALERTS.filter(x=>x.show());
  const cur=fAlert.value;
  const html='<option value="">Any</option>'+shown.map(x=>`<option value="${x.id}">⚠ ${esc(x.label)}</option>`).join('');
  if(fAlert.innerHTML!==html) fAlert.innerHTML=html;
  fAlert.value=shown.some(x=>x.id===cur)?cur:'';
  fAlert.classList.toggle('on',!!fAlert.value);
  fAlert.closest('.fp-field').style.display=shown.length?'':'none';
}
// Applied filters as chips under the search, and their count on the Filters button. Read from the
// panel's selects, so a filter set anywhere (a dashboard card, a deep link) shows up here too.
const FILTER_FIELDS=[[fOkta,'Okta'],[fApproved,'Approval'],[fHelpdesk,'Helpdesk'],[fEntity,'Entity'],[fCategory,'Category'],[fAlert,'Alert']];
function renderFilterChips(){
  const active=FILTER_FIELDS.filter(([el])=>el.value&&el.closest('.fp-field').style.display!=='none');
  $('#filterChips').innerHTML=active.map(([el,label])=>{
    const text=(el.selectedOptions[0]?.textContent||el.value).replace(/^⚠\s*/,'');
    return `<button type="button" class="chip${el===fAlert?' warn':''}" data-filter="${el.id}" aria-label="Remove ${esc(label)} filter: ${esc(text)}"><b>${esc(label)}</b> ${esc(text)}<span class="x" aria-hidden="true">&times;</span></button>`;
  }).join('');
  $('#filterN').textContent=active.length?String(active.length):'';
  $('#filterRow').hidden=!active.length;
}
// Show/hide InfoSec-dependent controls based on whether the data is present for this user.
function applyAvailability(){
  buildAlertFilter();
  const opt = fSort.querySelector('option[value="infosec"]'); if(opt) opt.style.display = infosecAvailable ? '' : 'none';
  if(!infosecAvailable && fSort.value==='infosec'){ fSort.value='name'; updateDirLabel(); }
}

