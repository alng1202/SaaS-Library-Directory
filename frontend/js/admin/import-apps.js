// ---- Import apps (admin) ---------------------------------------------------------------------
// Paste or upload a list of apps; the server reads each vendor's site, writes the description,
// category and vendor, adds the app and groups apps by vendor (api/import/import-jobs.js). This
// page starts the job, polls it for progress and time left, and shows what was added, with Undo.
let IMPORT_JOB=null, importPoll=null, importError='', importDraft='', importApproved='Yes', importMax=200;

const importApi=(path,opts)=>fetch(apiUrl('/api/import/jobs'+path),
  {...opts,headers:{'Content-Type':'application/json',...devHeaders()}})
  .then(async r=>{const b=await r.json().catch(()=>({}));if(!r.ok)throw new Error(b.error||`request failed (${r.status})`);return b;});

const importActive=job=>job&&(job.status==='running'||job.status==='grouping');

// Rough count for the button label; the server does the real parsing (and skips duplicates).
function importCount(text){
  const lines=String(text||'').split(/\r?\n/).map(l=>l.trim()).filter(l=>l&&!l.startsWith('#'));
  if(lines.length&&/^(app|name|app name|application)\s*(,|\t|$)/i.test(lines[0])) lines.shift();
  return new Set(lines.map(l=>l.toLowerCase())).size;
}

function fmtDuration(ms){
  const s=Math.max(1,Math.round(ms/1000));
  if(s<60) return `${s} s`;
  const m=Math.floor(s/60), r=s%60;
  return r?`${m} min ${r} s`:`${m} min`;
}

async function openImportApps(){
  renderImportApps();
  if(IMPORT_JOB&&!importActive(IMPORT_JOB)) return;
  try{
    const b=await importApi('');
    importMax=b.maxItems||importMax;
    if(b.job){ IMPORT_JOB=b.job; if(importActive(b.job)) startImportPolling(); }
  }catch(e){ importError=e.message; }
  renderImportApps();
}

function startImportPolling(){
  clearInterval(importPoll);
  importPoll=setInterval(async()=>{
    if(!IMPORT_JOB){ clearInterval(importPoll); return; }
    try{
      const {job}=await importApi('/'+IMPORT_JOB.id);
      const wasActive=importActive(IMPORT_JOB);
      IMPORT_JOB=job;
      if(!importActive(job)){
        clearInterval(importPoll);
        // The directory and its vendor folders changed: refresh them for the rest of the page.
        if(wasActive) await Promise.all([load(),loadFolders(),loadCategories()]).catch(()=>{});
      }
    }catch(e){ importError=e.message; clearInterval(importPoll); }
    if(routeName()==='import') renderImportApps();
  },1000);
}

async function startImport(){
  importError='';
  const text=$('#impText').value;
  importDraft=text; importApproved=$('#impApproved').value;
  if(!importCount(text)){ importError='Add at least one app, one per line.'; renderImportApps(); return; }
  const btn=$('#impStart'); btn.disabled=true; btn.textContent='Starting…';
  try{
    const {job}=await importApi('',{method:'POST',body:JSON.stringify({text,approved:importApproved})});
    IMPORT_JOB=job; importDraft='';
    startImportPolling();
  }catch(e){ importError=e.message; }
  renderImportApps();
}

async function importAction(verb){
  if(!IMPORT_JOB) return;
  if(verb==='undo'&&!confirm(`Remove the ${IMPORT_JOB.added.length} app${IMPORT_JOB.added.length===1?'':'s'} this import added, and put moved apps back where they were?`)) return;
  importError='';
  try{
    const {job}=await importApi(`/${IMPORT_JOB.id}/${verb}`,{method:'POST'});
    IMPORT_JOB=job;
    if(verb==='undo') await Promise.all([load(),loadFolders(),loadCategories()]).catch(()=>{});
  }catch(e){ importError=e.message; }
  renderImportApps();
}

function importForm(){
  const n=importCount(importDraft);
  return `<div class="imp-card">
    <label class="imp-label" for="impText">Apps to add <span>one per line &middot; a website after a comma is optional</span></label>
    <textarea id="impText" rows="10" spellcheck="false" placeholder="Figma&#10;Notion, notion.so&#10;Microsoft Teams, teams.microsoft.com&#10;Trello&#10;linear.app">${esc(importDraft)}</textarea>
    <div class="imp-row">
      <label class="btn ghost imp-file">Upload a .csv or .txt<input type="file" id="impFile" accept=".csv,.txt,text/plain,text/csv" hidden></label>
      <span class="imp-hint">A CSV can have a header row (name, url). Up to ${importMax} apps.</span>
    </div>
    <div class="imp-row imp-options">
      <label for="impApproved">Add them as</label>
      <select id="impApproved">
        <option value="Yes"${importApproved==='Yes'?' selected':''}>Approved (everyone sees them)</option>
        <option value="Pending"${importApproved==='Pending'?' selected':''}>Pending (only admins see them)</option>
      </select>
    </div>
    <ul class="imp-notes">
      <li>Each app's website is found if you don't give one, then its description, category and vendor are written from it.</li>
      <li>Apps from the same vendor go into that vendor's folder, joining apps already there.</li>
      <li>Apps already in the directory are skipped. You can undo the whole import afterwards.</li>
    </ul>
    <div class="imp-actions">
      <button class="btn" id="impStart"${n?'':' disabled'}>${n?`Import ${n} app${n===1?'':'s'}`:'Import apps'}</button>
    </div>
  </div>`;
}

function importProgress(job){
  const pct=job.total?Math.round(job.finished/job.total*100):0;
  const grouping=job.status==='grouping';
  const left=grouping?'Grouping apps by vendor…'
    : job.etaMs!=null?`About ${fmtDuration(job.etaMs)} left`:'Estimating time left…';
  return `<div class="imp-card">
    <div class="imp-progress-head">
      <strong>${grouping?'Almost done':'Importing'} &middot; ${job.finished} of ${job.total}</strong>
      <span>${esc(left)}</span>
    </div>
    <div class="imp-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${job.total}" aria-valuenow="${job.finished}" aria-label="Import progress">
      <div class="imp-bar-fill${grouping?' pulse':''}" style="width:${grouping?100:Math.max(pct,2)}%"></div>
    </div>
    <div class="imp-progress-foot">
      <span>${job.current.length?`Reading ${job.current.map(esc).join(', ')}`:'&nbsp;'}</span>
      <span>${fmtDuration(job.elapsedMs)} elapsed</span>
    </div>
    ${job.status==='running'?`<div class="imp-actions"><button class="btn ghost" id="impCancel">Cancel</button></div>`:''}
  </div>
  ${importResults(job)}`;
}

function importResults(job){
  const rows=job.added.map(a=>`<tr${job.undone?' class="undone"':''}>
      <td><strong>${esc(a.name)}</strong>${a.note?`<div class="imp-note">${esc(a.note)}</div>`:''}</td>
      <td>${esc(a.vendor)}</td><td>${esc(a.category||'—')}</td>
      <td>${a.folder?`<span class="imp-folder">${esc(a.folder)}</span>`:'<span class="muted-note">top level</span>'}</td>
      <td class="imp-desc">${esc(a.description||'—')}</td></tr>`).join('');
  const others=[...job.skipped.map(s=>`<li><strong>${esc(s.name)}</strong>: skipped, ${esc(s.reason.toLowerCase())}</li>`),
    ...job.failed.map(f=>`<li class="bad"><strong>${esc(f.name)}</strong>: couldn&rsquo;t add, ${esc(f.error)}</li>`)].join('');
  if(!rows&&!others) return '';
  return `<div class="imp-card">
    ${rows?`<div class="imp-table-wrap"><table class="imp-table"><thead><tr><th>App</th><th>Vendor</th><th>Category</th><th>Folder</th><th>Description</th></tr></thead><tbody>${rows}</tbody></table></div>`:''}
    ${others?`<ul class="imp-others">${others}</ul>`:''}
  </div>`;
}

function importSummary(job){
  const n=job.added.length;
  const groups=job.groups.map(g=>`<li><span class="imp-folder">${esc(g.folder)}</span> ${g.apps.map(esc).join(', ')}</li>`).join('');
  const title=job.undone?'Import undone':job.status==='cancelled'?'Import cancelled':job.status==='failed'?'Import stopped':'Import finished';
  const line=job.undone?`The ${n} app${n===1?'':'s'} it added were removed.`
    :`${n} app${n===1?'':'s'} added in ${fmtDuration(job.elapsedMs)}`+(job.skipped.length?`, ${job.skipped.length} skipped`:'')+(job.failed.length?`, ${job.failed.length} couldn&rsquo;t be added`:'')
      +(job.status==='cancelled'&&job.total>job.finished?`, ${job.total-job.finished} not started`:'')+'.';
  return `<div class="imp-card imp-summary${job.undone?' muted':''}">
    <h3>${title}</h3><p>${line}</p>
    ${!job.undone&&groups?`<div class="imp-groups"><div class="imp-label">Grouped by vendor</div><ul>${groups}</ul></div>`:''}
    ${job.warnings.length?`<div class="form-err">${job.warnings.map(esc).join('<br>')}</div>`:''}
    <div class="imp-actions">
      ${!job.undone&&n?`<button class="btn" id="impView">See them in the directory</button><button class="btn ghost" id="impUndo">Undo this import</button>`:''}
      <button class="btn ghost" id="impAgain">Import another list</button>
    </div>
  </div>
  ${importResults(job)}`;
}

function renderImportApps(){
  const v=$('#importView'); if(!v||!isAdminView()) return;
  countEl.textContent='';
  const job=IMPORT_JOB;
  const body=!job?importForm():importActive(job)?importProgress(job):importSummary(job);
  v.innerHTML=`<div class="view-head"><div>
      <button class="btn ghost back-link" id="impBack">&larr; Back to dashboard</button>
      <h2>Import apps</h2>
      <div class="sub">Add a list of apps to see how the directory looks with them. Descriptions are written and vendors grouped automatically.</div>
    </div></div>
    ${importError?`<div class="form-err" style="margin:0 0 12px">${esc(importError)}</div>`:''}
    ${body}`;
  $('#impBack').onclick=()=>navigateTo('dashboard');
  const t=$('#impText');
  if(t){
    const refresh=()=>{ importDraft=t.value; const n=importCount(t.value),b=$('#impStart'); b.disabled=!n; b.textContent=n?`Import ${n} app${n===1?'':'s'}`:'Import apps'; };
    t.oninput=refresh;
    $('#impApproved').onchange=e=>{ importApproved=e.target.value; };
    $('#impFile').onchange=async e=>{ const f=e.target.files[0]; if(!f) return; t.value=(await f.text()).slice(0,200000); refresh(); };
    $('#impStart').onclick=startImport;
  }
  const c=$('#impCancel'); if(c) c.onclick=()=>importAction('cancel');
  const u=$('#impUndo'); if(u) u.onclick=()=>importAction('undo');
  const g=$('#impView'); if(g) g.onclick=()=>navigateTo('dashboard');
  const a=$('#impAgain'); if(a) a.onclick=()=>{ IMPORT_JOB=null; importError=''; renderImportApps(); };
}
