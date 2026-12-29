// Reset the width modifier too — the request views widen the modal, and the next opener
// (an app detail, say) must not inherit that.
function closeModal(){$('#overlay').classList.remove('open');const m=$('#modal');m.className='modal';m.style.maxWidth='';document.body.style.overflow='';}
// ---- Unsaved-changes guard -------------------------------------------------
// Every popup form (Edit/Add App, contracts, requests) is rebuilt with m.innerHTML, so the
// observer re-baselines the form whenever the modal's content is replaced; that runs after the
// open function finishes, so its own prefills count as the starting point, not as edits.
// Comparing values rather than listening for input events also catches edits made by clicks
// (Generate description, adding a pricing row, dragging plans) and undone edits.
let modalBaseline=null;
const modalFormState=()=>[...$('#modal').querySelectorAll('input,select,textarea')]
  .filter(el=>el.type!=='search')   // filtering a picker isn't an edit
  .map(el=>el.type==='checkbox'||el.type==='radio'?el.checked:el.value).join('\u0001');
const markModalClean=()=>{modalBaseline=modalFormState();};
new MutationObserver(markModalClean).observe($('#modal'),{childList:true});
const modalDirty=()=>$('#overlay').classList.contains('open')&&modalBaseline!==null&&modalFormState()!==modalBaseline;
// True when it's fine to throw the form away: nothing changed, or the admin said so.
const confirmLeave=()=>!modalDirty()||confirm('You have unsaved changes. Are you sure you want to leave without saving?');
// ✕, Cancel, outside click and Escape. Code that closes after a save calls closeModal directly.
function requestCloseModal(){ if(confirmLeave()) closeModal(); }
window.addEventListener('beforeunload',e=>{ if(modalDirty()){ e.preventDefault(); e.returnValue=''; } });

function updateDirLabel(){
  let txt;
  if(fSort.value==='infosec') txt=descending?'Newest first':'Oldest first';
  else txt=descending?'Z–A':'A–Z';
  dirBtn.innerHTML=`<span id="dirIcon">${descending?'↓':'↑'}</span> ${txt}`;
}

function toggleFamily(fam){
  const set=qEl.value.trim()?closedWhileSearching:openFamilies;
  set.has(fam)?set.delete(fam):set.add(fam);
  // Flip just this folder in place; the CSS slides its products open or shut.
  const box=list.querySelector(`.family[data-family="${CSS.escape(fam)}"]`);
  if(!box){render();return;}
  const open=qEl.value.trim()?!closedWhileSearching.has(fam):openFamilies.has(fam);
  box.classList.toggle('open',open);
  box.querySelector('.family-head').setAttribute('aria-expanded',String(open));
  box.querySelector('.family-body').inert=!open;
}
list.addEventListener('click',e=>{
  const head=e.target.closest('.family-head');if(head){toggleFamily(head.dataset.family);return;}
  const vr=e.target.closest('.vendor-row');if(vr){openVendorModal(vr.dataset.vendor);return;}
  const r=e.target.closest('.row[data-i]');if(r)openModal(APPS[+r.dataset.i]);
});
list.addEventListener('keydown',e=>{
  const vr=e.target.closest('.vendor-row');if(vr&&(e.key==='Enter'||e.key===' ')){e.preventDefault();openVendorModal(vr.dataset.vendor);return;}
  const head=e.target.closest('.family-head');if(!head||(e.key!=='Enter'&&e.key!==' '))return;
  e.preventDefault();const fam=head.dataset.family;toggleFamily(fam);
  list.querySelector(`.family-head[data-family="${CSS.escape(fam)}"]`)?.focus();
});
$('#overlay').addEventListener('click',e=>{if(e.target.id==='overlay'||e.target.id==='modal')requestCloseModal();});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('#overlay').classList.contains('open'))requestCloseModal();});
// Arrow keys page through apps while a detail view is open. The buttons only exist in the detail
// view (not the edit form or request views), and typing in a field keeps its own arrow keys.
document.addEventListener('keydown',e=>{
  if((e.key!=='ArrowLeft'&&e.key!=='ArrowRight')||e.altKey||e.ctrlKey||e.metaKey) return;
  if(!$('#overlay').classList.contains('open')) return;
  if(e.target.closest&&e.target.closest('input,textarea,select,[contenteditable]')) return;
  const b=$(e.key==='ArrowLeft'?'#navPrev':'#navNext');
  if(b&&!b.disabled){ e.preventDefault(); b.click(); }
});
// The dashboard's active-card highlight mirrors the filter bar, so a filter changed
// directly from the dropdowns has to re-render it — otherwise the highlight sticks to
// whichever card was last clicked and contradicts the list below it.
function renderAndSyncDashboard(){
  render();
  if($('#dashboard').style.display!=='none'&&isAdminView()&&APPS.length) renderDashboard();
}
qEl.addEventListener('input',()=>closedWhileSearching.clear());   // a new search reopens every match
[qEl,fCategory,fHelpdesk].forEach(el=>el.addEventListener('input',render));   // Entity filter events are handled in buildEntityFilter()
fOkta.addEventListener('input',renderAndSyncDashboard);
fApproved.addEventListener('input',()=>{
  renderAndSyncDashboard();
});
fSort.addEventListener('input',()=>{updateDirLabel();render();});
dirBtn.onclick=()=>{descending=!descending;updateDirLabel();render();};
fEntity.addEventListener('input',renderAndSyncDashboard);
// All apps / Core business: two buttons, one state.
function setCoreView(on){
  coreOnly=on;
  $('#coreBtn').setAttribute('aria-pressed',String(on));
  $('#viewAll').setAttribute('aria-pressed',String(!on));
  render();
}
$('#viewAll').onclick=()=>setCoreView(false);
$('#coreBtn').onclick=()=>setCoreView(true);

// The Filters panel. Stays open while filters are changed (each change re-renders the list behind
// it), and closes on Escape, a click outside, or the button again.
const filterBtn=$('#filterBtn'), filterPanel=$('#filterPanel');
function setFilterPanel(open){
  filterPanel.hidden=!open;
  filterBtn.setAttribute('aria-expanded',String(open));
  if(open) filterPanel.querySelector('.fp-field:not([style*="none"]) select')?.focus();
}
filterBtn.onclick=()=>setFilterPanel(filterPanel.hidden);
// Phones: Sort lives in the Filters panel; it moves back beside Filters on wider screens.
const phoneQuery=matchMedia('(max-width:640px)'), sortCtl=$('.sort-ctl'), toolGroup=$('.tool-group');
const placeSort=()=>{ const phone=phoneQuery.matches; $('#fpSort').hidden=!phone; (phone?$('#fpSort'):toolGroup).appendChild(sortCtl); };
placeSort(); phoneQuery.addEventListener('change',placeSort);
// Phones: the account and connection row opens from the button by the title.
const acctBtn=$('#acctBtn'), pageHeader=acctBtn.closest('header');
const setAcct=open=>{ pageHeader.classList.toggle('acct-open',open); acctBtn.setAttribute('aria-expanded',String(open)); };
acctBtn.onclick=()=>setAcct(!pageHeader.classList.contains('acct-open'));
document.addEventListener('click',e=>{ if(pageHeader.classList.contains('acct-open')&&!e.target.closest('#acctBtn,#src')) setAcct(false); });
document.addEventListener('click',e=>{
  if(!filterPanel.hidden&&!e.target.closest('.filter-wrap')) setFilterPanel(false);
});
// Contracts' Filter panel closes the same way: a click outside it, or Escape.
document.addEventListener('click',e=>{
  if(ctFiltersOpen&&!e.target.closest('.ct-filter')){ ctFiltersOpen=false; renderContractsAdmin(); }
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&ctFiltersOpen){ ctFiltersOpen=false; renderContractsAdmin(); $('#ctFilterBtn')?.focus(); }
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!filterPanel.hidden){ setFilterPanel(false); filterBtn.focus(); }
});
// A chip removes its own filter the same way picking "Any" would, so every side effect a filter
// change has (the dashboard highlight) runs exactly as it does from the panel.
$('#filterChips').addEventListener('click',e=>{
  const chip=e.target.closest('.chip'); if(!chip) return;
  const el=$('#'+chip.dataset.filter); if(!el) return;
  el.value=''; el.dispatchEvent(new Event('input'));
});
fAlert.addEventListener('input',()=>{
  fAlert.classList.toggle('on',!!fAlert.value);
  renderAndSyncDashboard();
});
// Clearing filters keeps the admin panel open if it is open — it clears the directory, and closing
// the panel is what the header toggle is for.
$('#clear').onclick=()=>{clearDirectoryFilters();fSort.value='name';descending=false;updateDirLabel();navigateTo(directoryRoute());qEl.focus();};
reloadBtn.onclick=load;
addBtn.onclick=()=>openAddForm();
window.addEventListener('popstate',()=>{syncRouteState();if(APPS.length)render();});

