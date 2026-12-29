// Entity multi-select, shared by the Add and Edit forms: a box of the entities already picked,
// then a scrolling well of the rest. Ticking or unticking moves an entity between the two.
// Both forms use the name "f_entity"; only one modal is ever open, so they can't collide.
// All Entities leads the list, as the most common pick; the rest keep directory order.
const entityPickerOrder=()=>{const all=activeEntityNames();return [...all.filter(e=>/^all entities$/i.test(e)),...all.filter(e=>!/^all entities$/i.test(e))];};
// For profit / Non profit: one click ticks every entity in that group. Only a shortcut for ticking
// boxes; the app still saves the individual entities. Names not in the entity list are skipped.
const ENTITY_GROUPS=[
  ['For profit',['Northwind Group','Contoso Labs','Fabrikam Marine','Tailspin Aviation']],
  ['Non profit',['Wingtip Foundation']],
];
function entityGroupMembers(names){
  const active=activeEntityNames(),want=new Set(names.map(n=>n.toLowerCase()));
  return active.filter(e=>want.has(e.toLowerCase()));
}
function entityPickerHtml(selected){
  const chosen=selected||[];
  const groups=isAdminView()?ENTITY_GROUPS.map(([label,names])=>[label,entityGroupMembers(names)]).filter(([,m])=>m.length):[];
  return `<div class="entity-card"><input type="search" id="entityPickerSearch" placeholder="Search entities..." class="entity-picker-search" aria-controls="entityPicker">
    ${groups.length?`<div class="entity-groups" role="group" aria-label="Pick a group of entities">${groups.map(([label,m])=>
      `<button type="button" class="entity-group" data-entity-group="${esc(m.join('\n'))}" aria-pressed="false" title="${esc(m.join(', '))}">${esc(label)}<span>${m.length}</span></button>`).join('')}</div>`:''}
    <div class="entity-box-k" id="entitySelectedK">Selected</div>
    <div class="entity-list entity-selected" id="entitySelected" aria-labelledby="entitySelectedK"></div>
    <div class="entity-box-k" id="entityPickerK">Not selected</div>
    <div class="entity-list" id="entityPicker" aria-labelledby="entityPickerK">${entityPickerOrder().map((e,i)=>
    `<label class="opt compact" data-i="${i}"><input type="checkbox" name="f_entity" value="${esc(e)}"${chosen.includes(e)?' checked':''}><span class="opt-text">${esc(e)}</span></label>`
  ).join('')}</div></div>`;
}
function wireEntityPicker(){
  const picked=$('#entitySelected'),rest=$('#entityPicker'),search=$('#entityPickerSearch');
  if(!picked||!rest||!search) return;
  const labels=[...rest.querySelectorAll('label')];   // in directory order; kept that way in both boxes
  // The search narrows only the unpicked list, so what's already chosen always stays in view.
  const filter=()=>{
    const q=search.value.trim().toLowerCase();
    labels.forEach(l=>{l.style.display=l.parentNode===rest&&q&&!l.textContent.toLowerCase().includes(q)?'none':'';});
  };
  const sync=()=>{
    labels.forEach(l=>(l.querySelector('input').checked?picked:rest).appendChild(l));
    const n=picked.children.length;
    picked.classList.toggle('none-picked',!n);   // not .empty: that's the directory's big no-results style
    $('#entitySelectedK').textContent=n?`Selected · ${n}`:'Selected';
    // A group reads as on when every entity in it is ticked.
    groups.forEach(g=>g.setAttribute('aria-pressed',String(groupBoxes(g).every(i=>i.checked))));
    filter();
  };
  const groups=[...document.querySelectorAll('.entity-group')];
  const groupBoxes=g=>{const names=new Set(g.dataset.entityGroup.split('\n'));return labels.map(l=>l.querySelector('input')).filter(i=>names.has(i.value));};
  // Clicking a group ticks all of it, or unticks all of it when it is already fully ticked.
  groups.forEach(g=>g.onclick=()=>{
    const boxes=groupBoxes(g),on=!boxes.every(i=>i.checked);
    boxes.forEach(i=>{i.checked=on;});
    sync();
  });
  // Per-box listeners (not delegated): the Add form's prefill fires a non-bubbling change.
  labels.forEach(l=>l.querySelector('input').addEventListener('change',sync));
  search.addEventListener('input',filter);
  sync();
}
function optionList(key, defaults){
  const s=new Set(defaults);
  APPS.forEach(a=>{const v=sel(a[key]); if(v) s.add(v);});
  return [...s];
}
function optHtml(opts){ return '<option value="">—</option>'+opts.map(o=>`<option>${esc(o)}</option>`).join(''); }

// Opened from the header, blank. The account being added is always independent of any request —
// there is no on-site approval workflow that hands off to this form anymore.
// Date inputs provide the browser's calendar picker. Both admin forms pair that picker with the
// common one-click value, using local time so late-afternoon reviews do not jump to tomorrow in UTC.
// The quick InfoSec field shows and accepts US-style dates; storage stays YYYY-MM-DD.
function isoToUs(v){const m=String(v||'').match(/^(\d{4})-(\d{2})-(\d{2})$/);return m?`${m[2]}/${m[3]}/${m[1]}`:'';}
function usToIso(t){
  t=String(t||'').trim(); if(!t) return '';
  let m=t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/), y,mo,d;
  if(m){[,y,mo,d]=m;}
  else if((m=t.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/))){[,mo,d,y]=m;}
  else if((m=t.match(/^(\d{2})(\d{2})(\d{4})$/))){[,mo,d,y]=m;}
  else return '';
  const dt=new Date(+y,+mo-1,+d);
  if(dt.getFullYear()!==+y||dt.getMonth()!==+mo-1||dt.getDate()!==+d) return '';
  return `${y}-${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
}
function wireReviewedToday(buttonId,inputId){
  const button=$(buttonId),input=$(inputId);
  if(!button||!input) return;
  button.onclick=()=>{ input.value=todayIso(); };
}
// `fromRequest`: a Pending app the admin just approved or unapproved (openPendingAppDetail).
let addFromRequest=null;
function openAddForm({fromRequest=null}={}){
  lastGenerated=null; addFromRequest=fromRequest;
  const fr=fromRequest, frYes=fr&&fr.status==='Approved';
  // Same split as Edit App: the form on the left, pricing in its own box on the right.
  const m=$('#modal'); m.className='modal has-pricing edit-split';
  m.innerHTML=`<div class="detail-main"><div class="modal-head"><button class="close" id="x">&times;</button><h2>Add App</h2></div>
    <div class="modal-body">${fr?`<div class="pa-banner ${frYes?'yes':'no'}">
        <span><b>${frYes?'Approved':'Not approved'}</b> &middot; ${esc(fr.title)}. Generate the description and add it to the library to finish.</span>
        <button type="button" class="btn ghost mini" id="f_undecide">Change decision</button></div>`:''}<div class="form-grid">
      <label>App Name *</label><input id="f_name" type="text" autocomplete="off">
      <label>App URL *</label><input id="f_url" type="url" placeholder="https://...">
      <div class="prefill-actions">
        <div class="legacy-prefill" id="f_step1"><span class="optional-tag">Optional</span>
          <button type="button" class="btn ghost" id="f_sheet">&#8681; Check legacy spreadsheet</button></div>
        <div class="prefill-primary" id="f_step2">
          <button type="button" class="btn" id="f_gen">&#10024; Generate app description</button></div>
      </div>
      <label>Vendor</label><input id="f_vendor" type="text">
      <label>Vendor URL</label><input id="f_vendorurl" type="text" placeholder="https://... (vendor's main site, optional)">
      <label>Vendor Contact</label>${vendorContactsEditorHtml('f')}
      <label>Description</label>
      <textarea id="f_desc"></textarea>
      <label>Homepage Description</label>
      <textarea id="f_homepage" placeholder="e.g. &quot;Cloud-based file storage and sync for teams.&quot;"></textarea>
      <div class="field-note">A short, factual summary shown on the directory homepage card.</div>
      <label>Entity</label>${entityPickerHtml([])}
      <label>Category</label><select id="f_cat">${optHtml(optionList('category',CATEGORIES))}</select>
      ${coreFieldHtml('f','')}
      ${folderFieldHtml('f','')}
      <label>Subscription Model</label><select id="f_sub">${optHtml(optionList('subscription',SUBSCRIPTION_MODELS))}</select>
      <label>Added to Okta</label><select id="f_okta">${optHtml(optionList('okta',['Yes','No','N/A']))}</select>
      <label>Seat requirements</label>
      <label class="opt compact"><input type="checkbox" id="f_managerapproval"><span class="opt-text">Require manager approval</span></label>
      <label>Last Reviewed by InfoSec</label>
      <div class="input-with-action"><input id="f_infosec" type="date"><button type="button" class="btn ghost mini" id="f_infosecToday">Reviewed today</button></div>
      <label>License Reclamation Policy</label><textarea id="f_policy">${esc(LICENSE_RECLAMATION_POLICY)}</textarea>
      <div class="field-note">The standard policy is filled in automatically. Edit it here if this app needs different terms.</div>
      <label>Ticket URL</label><input id="f_ticket" type="text" placeholder="https://...">
      <label>Icon URL</label><div class="input-with-action"><input id="f_icon" type="text" placeholder="https://... (logo image, optional)"><div id="f_icon_preview" style="width:48px;height:48px;border-radius:9px;background:var(--chip);border:1px solid var(--line);display:grid;place-items:center;flex:0 0 auto;color:var(--muted);font-size:24px;overflow:hidden;">❓</div></div>
      <label>Admin Notes</label>
      <textarea id="f_adminnotes" placeholder="(optional)"></textarea>
      <div class="field-note">Admin-facing only. End users cannot see these notes.</div>
    </div></div>
    ${approvalChoiceHtml('f','')}
    <div class="form-err" id="f_err" style="display:none"></div>
    <div class="modal-foot">
      <div class="foot-left"></div>
      <button class="btn" id="f_save">Add App</button>
    </div></div>
    <aside class="pricing-card pricing-edit-card" aria-labelledby="peTitle"><div class="form-grid">
      <div class="pc-head"><h3 id="peTitle">Pricing</h3></div>
      ${pricingEditorHtml(null)}
    </div></aside>`;
  $('#overlay').classList.add('open');document.body.style.overflow='hidden';
  $('#x').onclick=requestCloseModal; $('#f_save').onclick=submitAdd;
  wireApprovalChoice('f');
  wirePricingEditor({},'f');
  $('#f_gen').onclick=generateDetails;
  $('#f_sheet').onclick=()=>pullFromSheet();
  // Picking the AI category defaults both requirements on. Wrapped rather than passed
  // straight to addEventListener, which would hand syncAddSeatRequirements the Event as its options.
  $('#f_cat').addEventListener('change',()=>syncAddSeatRequirements({applyAiDefaults:true}));
  syncAddSeatRequirements();
  syncAddCore=wireCoreField('f');
  syncAddFolder=wireFolderField('f',{suggest:true});
  wireEntityPicker();
  wireReviewedToday('#f_infosecToday','#f_infosec');
  wireVendorContacts('f');
  // Icon preview updates as user types
  const iconInput=$('#f_icon'),iconPreview=$('#f_icon_preview');
  if(iconInput&&iconPreview){
    iconInput.addEventListener('input',()=>{
      if(iconInput.value.trim()){
        iconPreview.innerHTML=`<img src="${esc(iconInput.value)}" alt="" style="width:100%;height:100%;object-fit:cover;" onerror="this.replaceWith(document.createTextNode('?'))">`;
      }else{
        iconPreview.textContent='❓';
      }
    });
  }
  if(fr){
    $('#f_name').value=fr.vendorName||fr.title||'';
    if(fr.vendorWebsite) $('#f_url').value=fr.vendorWebsite;
    if(fr.jiraTicketUrl) $('#f_ticket').value=fr.jiraTicketUrl;
    if(!frYes&&fr.rejectionReason) $('#f_adminnotes').value=`Not approved: ${fr.rejectionReason}`;
    setSelectValue('#f_appr',frYes?'Yes':'No');
    $('#f_undecide').onclick=async()=>{
      if(!confirmLeave()) return;
      const b=$('#f_undecide'); b.disabled=true; b.textContent='Undoing…';
      try{ openRequestDetail(mergeRequest('app',await patchRequest('app',fr._id,{action:'undecide'}))); }
      catch(e){ b.disabled=false; b.textContent='Change decision'; const err=$('#f_err'); err.style.display='block'; err.textContent=e.message||String(e); }
    };
    $('#f_gen').focus();
    return;
  }
  $('#f_name').focus();
}
function setSelectValue(selId,val){
  const s=$(selId); if(!s||!val) return;
  if(!s.options){ s.value=val; s.dispatchEvent(new Event('change')); return; }   // e.g. the hidden approval value
  let opt=[...s.options].find(o=>o.value.toLowerCase()===String(val).toLowerCase());
  if(!opt){ opt=document.createElement('option'); opt.value=val; opt.textContent=val; s.appendChild(opt); }
  s.value=opt.value;
}

