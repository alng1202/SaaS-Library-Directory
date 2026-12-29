const snapshotApi=(path,opts)=>fetch(apiUrl('/api/snapshots'+path),
  {...opts,headers:{'Content-Type':'application/json',...devHeaders()}})
  .then(async r=>{const b=await r.json().catch(()=>({}));if(!r.ok)throw new Error(b.error||`request failed (${r.status})`);return b;});

async function loadSnapshots(){
  try{
    const body=await snapshotApi('');
    SNAPSHOTS=(body.manifests||[]).filter(s=>!SNAP_DELETED.has(s.id)).sort((a,b)=>String(b.requestedAt||'').localeCompare(String(a.requestedAt||'')));
    SNAP_BUCKET=body.bucket||'';
    snapshotError='';
  }catch(e){ snapshotError=e.message||String(e); SNAPSHOTS=[]; }
  snapshotsLoaded=true;
}
// /snapshots lands on the snapshot types; /snapshots/<kind> opens that type (see openSnapKind()).
// Always re-fetched — the list was once loaded only on first visit, so exports other admins made
// later never appeared until a full reload. Anything already cached is drawn first so the page
// doesn't sit blank while the fresh list arrives.
async function openSnapshots(){
  const kind=snapKindFromPath();
  if(kind){
    if(snapKind!==kind) showSnapKind(kind);
    else loadSnapshots().then(()=>{ if(snapKind===kind) renderSnapHistory(); });   // back on a kept page: refresh history only
    return;
  }
  snapKind=null; snapExpandedId=null;
  if(snapshotsLoaded) renderSnapshots();
  await loadSnapshots();
  if(snapKind===null&&!snapKindFromPath()) renderSnapshots();   // only if the admin hasn't already clicked into a type
}

const snapWhen=iso=>{
  if(!iso) return '—';
  const d=new Date(iso); if(isNaN(d)) return esc(iso);
  return d.toLocaleString([], {year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
};

// Only shown for buckets this snapshot actually contains — an export with no deletions shouldn't
// show an empty red pill.
// Color key -> the SNAP_QUICK_SETS entry a click on that badge should apply.
const SNAP_BADGE_QUICK_SET={ok:'additions',no:'deletions',warn:'infosec',neutral:'other'};
function snapBadges(counts){
  const c=counts||{};
  return [['ok','additions'],['no','deletions'],['warn','InfoSec'],['neutral','other']]
    .filter(([k])=>c[k])
    .map(([k,label])=>`<span class="snap-badge ${k}" data-snap-badge-filter="${SNAP_BADGE_QUICK_SET[k]}" role="button" tabindex="0" title="Filter the form above to just ${label}">${c[k]} ${label}</span>`).join('');
}
// Same idea for an apps export: each badge jumps the app labels to its matching preset.
function snapAppBadges(counts){
  const c=counts||{};
  return [['approved','ok','approved','approved'],['pending','neutral','awaiting approval','pending'],
    ['notApproved','no','not approved','notApproved'],['stale','warn','stale InfoSec','stale']]
    .filter(([k])=>c[k])
    .map(([k,color,label,set])=>`<span class="snap-badge ${color}" data-snap-app-badge="${set}" role="button" tabindex="0" title="Filter the form above to just ${label}">${c[k]} ${label}</span>`).join('');
}

// Fetched with the same auth headers as everything else and turned into a Blob, rather than a
// plain <a href>, because local dev auth rides on x-dev-* headers, not a cookie a bare navigation
// would carry.
// Ids whose download is in flight. Kept outside the button so a re-render mid-download (expanding
// a row rebuilds the table) still draws that row's button as loading.
const SNAP_DOWNLOADING=new Set();
// Deletes in flight, kept outside the DOM like downloads: finishing one delete redraws the history,
// and a second row's "Deleting…" spinner must survive that.
const SNAP_DELETING=new Set();
const snapDeleteButtonInner=id=>SNAP_DELETING.has(id)?'<span class="snap-dl-spin" aria-hidden="true"></span>Deleting…':'Delete';
const SNAP_DL_ICON='<svg class="snap-dl-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>';
const snapDownloadButtonInner=id=>SNAP_DOWNLOADING.has(id)
  ? '<span class="snap-dl-spin" aria-hidden="true"></span>Download'
  : `${SNAP_DL_ICON}Download`;
function syncSnapDownloadButton(id){
  document.querySelectorAll('[data-snap-download]').forEach(b=>{
    if(b.dataset.snapDownload!==id) return;
    const busy=SNAP_DOWNLOADING.has(id);
    b.innerHTML=snapDownloadButtonInner(id); b.disabled=busy; b.classList.toggle('loading',busy);
    b.setAttribute('aria-busy',busy?'true':'false');
  });
}
async function downloadSnapshot(id,filename){
  if(SNAP_DOWNLOADING.has(id)) return;
  SNAP_DOWNLOADING.add(id); syncSnapDownloadButton(id);
  try{
    const r=await fetch(apiUrl(`/api/snapshots/${encodeURIComponent(id)}/download`),{headers:devHeaders()});
    if(!r.ok){ let m=''; try{m=(await r.json()).error||'';}catch(e){} throw new Error(m||`request failed (${r.status})`); }
    const blob=await r.blob(), url=URL.createObjectURL(blob);
    const a=document.createElement('a'); a.href=url; a.download=filename||'snapshot'; document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }catch(e){ alert('Could not download: '+(e.message||e)); }
  finally{ SNAP_DOWNLOADING.delete(id); syncSnapDownloadButton(id); }
}

// Deletes both the export file and its manifest from Cloud Storage; the deletion itself is
// logged server-side (see exports-handlers.js handleDelete), same as a download.
async function deleteSnapshot(id,filename){
  if(!confirm(`Delete this snapshot${filename?` (${filename})`:''} permanently? This cannot be undone.`)) return;
  // Always look the button and row up fresh: another delete finishing may have redrawn them.
  const sel=`[data-snap-delete="${CSS.escape(id)}"]`, rowOf=()=>document.querySelector(`.snap-row[data-snap-id="${CSS.escape(id)}"]`);
  const sync=()=>{
    const b=document.querySelector(sel); if(b){ b.disabled=SNAP_DELETING.has(id); b.innerHTML=snapDeleteButtonInner(id); b.toggleAttribute('aria-busy',SNAP_DELETING.has(id)); }
    const r=rowOf(); if(r) r.classList.toggle('snap-row-busy',SNAP_DELETING.has(id));
  };
  SNAP_DELETING.add(id); sync();
  try{
    await snapshotApi(`/${encodeURIComponent(id)}`,{method:'DELETE'});
    // Fade the row out, then drop it rather than waiting on a re-list, and remember the id so a
    // list fetched before the delete landed (a refresh in flight) can't put it back.
    const row=rowOf(); if(row){ row.classList.add('snap-row-out'); await new Promise(r=>setTimeout(r,320)); }
    SNAP_DELETED.add(id); SNAP_DELETING.delete(id);
    SNAPSHOTS=SNAPSHOTS.filter(s=>s.id!==id);
    if(snapExpandedId===id) snapExpandedId=null;
    renderSnapHistory();
    loadSnapshots().then(()=>renderSnapHistory());
  }catch(e){
    SNAP_DELETING.delete(id); sync();
    alert('Could not delete: '+(e.message||e));
  }
}

// A date filter only counts as chosen once the admin explicitly picked one: the "All time"
// button (fields stay blank but snapDateMode records the choice), or any value in From/To,
// however it got there (typed, or the "Today" button).
function snapDateFilterChosen(){
  if(snapKind==='apps') return true;   // an apps export is the library as it is now — no dates
  if(snapDateMode==='allTime') return true;
  const from=$('#snapFrom'), to=$('#snapTo');
  return !!((from&&from.value)||(to&&to.value));
}
// A quick-select button lights up only while the current selection is EXACTLY its preset —
// not a superset or subset — so the highlight always tells the truth about what's chosen. Any
// manual edit that moves off a preset (checking/unchecking a box, typing a date) drops the
// highlight on the next call, since it's recomputed from scratch every time.
const snapSameSet=(a,b)=>a.length===b.length&&a.every(k=>b.includes(k));

function updateSnapGate(){
  const btn=$('#snapGenerate'); if(!btn) return;
  // Select all prices mirrors whether every pricing option is ticked.
  const prAll=$('#snapPricingAll');
  if(prAll){ const boxes=[...document.querySelectorAll('input[name^="snap_pr_"]')]; prAll.checked=boxes.length>0&&boxes.every(cb=>cb.checked); }
  // Core apps is on, and its groups shown, exactly when a core group is picked; otherwise All apps.
  const coreAll=$('#snapCoreAll');
  if(coreAll){
    const core=checkedValues(snapAppInput('core')).length>0;
    coreAll.checked=!core; $('#snapCoreOnly').checked=core; $('#snapCoreGroups').hidden=!core;
    // Core apps span every entity and their categories are the four groups above, so Category and
    // Entity fold away and count as "everything" (both are required, so they're ticked, not emptied).
    const pickers=$('#snapAppPickers');
    if(pickers){
      pickers.hidden=core;
      if(core) pickers.querySelectorAll('input[type=checkbox]').forEach(cb=>{cb.checked=true;});
    }
  }
  const checked=checkedValues('snap_cat');
  const needCats=snapKind==='actions', needApps=snapKind==='apps';
  const hasCats=!needCats||checked.length>0, hasDate=snapDateFilterChosen();
  const hasAppCat=!needApps||checkedValues(snapAppInput('categories')).length>0;
  const hasAppEnt=!needApps||checkedValues(snapAppInput('entities')).length>0;
  const ready=hasCats&&hasAppCat&&hasAppEnt&&hasDate;
  btn.disabled=snapshotBusy||!ready;

  const missing=[!hasCats&&'at least one activity category',!hasAppCat&&'at least one category',!hasAppEnt&&'at least one entity',!hasDate&&'a date range (or "All time")'].filter(Boolean);
  const msg=missing.length?`Select ${missing.join(' and ')} to enable Generate.`:'';
  btn.title=msg;
  const err=$('#snapGateError'); if(err) err.textContent=msg;

  document.querySelectorAll('[data-snap-quick]').forEach(b=>{
    b.classList.toggle('on',snapSameSet(checked,SNAP_QUICK_SETS[b.dataset.snapQuick]||[]));
  });
  // With pricing on, "Select all"/"Clear all" are only active when the pricing boxes agree too.
  const prBoxes=snapIncludePricing?[...document.querySelectorAll('input[name^="snap_pr_"]')]:[];
  const prMatch={all:prBoxes.every(cb=>cb.checked),none:prBoxes.every(cb=>!cb.checked)};
  document.querySelectorAll('[data-snap-app-quick]').forEach(b=>{
    const k=b.dataset.snapAppQuick, on=snapAppSetMatches(k)&&(prMatch[k]!==false);
    b.classList.toggle('on',on); b.setAttribute('aria-pressed',String(on));
  });
  document.querySelectorAll('[data-snap-quick]').forEach(b=>b.setAttribute('aria-pressed',String(b.classList.contains('on'))));
  document.querySelectorAll('[data-snap-pick]').forEach(p=>{
    const n=p.querySelectorAll('input[type=checkbox]:checked').length;
    p.querySelector('[data-snap-pick-count]').textContent=`(${n} of ${p.querySelectorAll('input[type=checkbox]').length})`;
    const warn=p.querySelector('[data-snap-pick-warn]'); if(warn) warn.hidden=n>0;
  });

  const from=($('#snapFrom')||{}).value||'', to=($('#snapTo')||{}).value||'', today=new Date().toISOString().slice(0,10);
  document.querySelectorAll('[data-snap-date-quick]').forEach(b=>{
    const kind=b.dataset.snapDateQuick;
    const on=kind==='allTime'?(snapDateMode==='allTime'&&!from&&!to):kind==='today'?(from===today&&to===today):false;
    b.classList.toggle('on',on);
  });
}

// Disables every control in the request form while a snapshot generates, so the filters can't be
// changed mid-request — done in place rather than via renderSnapshots(), because a re-render
// rebuilds the form from scratch and would wipe the selection before the file is made.
function setSnapFormLocked(locked){
  const form=$('.snap-request'); if(!form) return;
  form.classList.toggle('busy',locked);
  form.querySelectorAll('input,select,button').forEach(el=>{el.disabled=locked;});
  document.querySelectorAll('.snap-apps-tools select,.snap-apps-tools button').forEach(el=>{el.disabled=locked;});
  const gen=$('#snapGenerate'); if(gen) gen.textContent=locked?'Generating…':'Generate snapshot';
  // Refresh and Delete re-render the page too, which would reset the locked form underneath us.
  document.querySelectorAll('#snapRefresh,[data-snap-delete]').forEach(b=>{b.disabled=locked;});
  if(!locked) updateSnapGate();
}

async function requestSnapshot(){
  if(snapshotBusy) return;
  const format=$('#snapFormat').value;
  const kind=snapKind||'actions';
  const categories=kind==='actions'?checkedValues('snap_cat'):[];
  const appFilters=kind==='apps'?snapAppChecked():undefined;
  const includePricing=kind==='apps'&&snapIncludePricing;
  const pricingFilters=includePricing?snapPricingChecked():undefined;
  const pricingOnly=includePricing&&snapPricingOnly;
  // Dates filter the activity log by when, and (with pricing) apps by contract end date.
  const dated=kind==='actions'||includePricing;
  const from=dated?$('#snapFrom').value:'', to=dated?$('#snapTo').value:'';
  snapshotBusy=true; snapFormError='';
  const oldErr=$('.snap-request > .form-err:not(#snapGateError)'); if(oldErr) oldErr.remove();
  setSnapFormLocked(true);
  let made=null;
  try{
    made=(await snapshotApi('',{method:'POST',body:JSON.stringify({kind,format,categories,appFilters,includePricing,pricingOnly,pricingFilters,from,to})})||{}).manifest||null;
    snapshotsLoaded=false; await loadSnapshots();
  }catch(e){ snapFormError=e.message||String(e); }
  snapshotBusy=false;
  // Only once the file exists (or failed): re-render, which resets the filters to blank for the next
  // export. On failure the selection is kept instead, so the admin can retry without re-picking.
  if(snapFormError){ setSnapFormLocked(false); const actions=$('.snap-request-actions');
    if(actions) actions.insertAdjacentHTML('afterend',`<div class="form-err">${esc(snapFormError)}</div>`); }
  // Success puts the whole form back to its defaults: Excel, pricing off, nothing picked.
  else { snapDateMode=null; snapIncludePricing=false; snapPricingOnly=false; snapFormatChoice='xlsx'; renderSnapshots(); snapCreatedCelebration(made); }
}
// A snapshot just finished: a checkmark toast that draws itself in, and the new row in Export
// history flashes, so it's clear it worked and where it went. Gone by itself after a few seconds.
function snapCreatedCelebration(m){
  document.querySelectorAll('.snap-toast').forEach(t=>t.remove());
  const rows=m&&m.appRowCount!=null?m.appRowCount:m&&m.rowCount;
  const t=document.createElement('div');
  t.className='snap-toast'; t.setAttribute('role','status');
  t.innerHTML=`<svg class="snap-toast-check" viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="23"/><path d="m15 27 7 7 15-16"/></svg>
    <div><b>Snapshot created</b><span>${esc([m&&m.format&&m.format.toUpperCase(),rows!=null&&`${rows} ${rows===1?'row':'rows'}`].filter(Boolean).join(' · ')||'Ready to download')} &mdash; it&rsquo;s at the top of Export history.</span></div>`;
  document.body.appendChild(t);
  setTimeout(()=>t.classList.add('out'),4200);
  setTimeout(()=>t.remove(),4700);
  const row=m&&m.id&&document.querySelector(`.snap-row[data-snap-id="${CSS.escape(m.id)}"]`);
  if(row){ row.classList.add('snap-row-new'); setTimeout(()=>row.classList.remove('snap-row-new'),2600); }
}

