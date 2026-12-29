// Administrators can correct an existing directory record without leaving its detail view.
// Values left unchanged are not sent to the backend; clearing a field deliberately sends null.
// Approval in the Add and Edit forms: Pending / Approved / Not approved buttons just above the
// footer, instead of a dropdown. A hidden #<prefix>_appr carries the value the save code reads.
// Prefill code may still set it through setSelectValue(), which fires `change` for a hidden input.
const APPROVAL_CHOICES=[['pending','Pending','&#9675;'],['yes','Approved','&#10003;'],['no','Not approved','&#10005;']];
function approvalChoiceHtml(prefix,value){
  return `<div class="appr-choice-wrap">
      <div class="appr-choice-k" id="${prefix}_apprK">Approval</div>
      <div class="appr-choice" role="group" aria-labelledby="${prefix}_apprK">
        ${APPROVAL_CHOICES.map(([state,label,icon])=>`<button type="button" class="appr-btn ${state}" data-state="${state}" aria-pressed="false">${icon} ${label}</button>`).join('')}
      </div>
      <input type="hidden" id="${prefix}_appr" value="${esc(String(value||''))}">
      <div class="field-note" id="${prefix}_apprNote"></div>
    </div>`;
}
// `was` is the record's saved value (Edit only): picking Pending on a record that was already
// pending under another spelling keeps that spelling, so an untouched round trip saves nothing.
function wireApprovalChoice(prefix,was){
  const input=$(`#${prefix}_appr`),note=$(`#${prefix}_apprNote`),btns=[...document.querySelectorAll(`[aria-labelledby="${prefix}_apprK"] .appr-btn`)];
  const valueFor={yes:'Yes',no:'No',pending:was!==undefined&&approvalState(was)==='pending'?(was||''):'Pending'};
  const show=()=>{
    const state=approvalState(input.value);
    btns.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.state===state)));
    note.textContent=state==='yes'?'Visible to everyone in the directory.'
      :state==='no'?'Not approved. Hidden from read-only users.'
      :'Pending. Hidden from read-only users until it’s approved.';
  };
  btns.forEach(b=>b.onclick=()=>{input.value=valueFor[b.dataset.state];show();});
  input.addEventListener('change',show);
  show();
}
// focus:'pricing' (the Pricing box's Edit pricing button) brings the pricing editor into view —
// it sits beside the form on desktop but below it on narrow screens.
function openEditForm(a,{focus}={}){
  lastGenerated=null;
  // Same split as the detail view: the form on the left, pricing in its own box on the right.
  const m=$('#modal'); m.className='modal has-pricing edit-split';
  const value=k=>esc(String(a[k]||''));
  m.innerHTML=`<div class="detail-main"><div class="modal-head"><button class="close" id="x">&times;</button><h2>Edit App</h2><div class="v">${esc(a.name)}</div></div>
    <div class="modal-body"><div class="form-grid">
      <div class="form-pair"><div><label>App Name *</label><input id="e_name" value="${value('name')}"></div><div><label>App URL</label><input id="e_url" type="url" value="${value('appUrl')}"></div></div>
      <div class="prefill-actions"><div class="prefill-primary"><button type="button" class="btn" id="e_gen">&#10024; Generate app description</button></div></div>
      <div class="form-heading">Vendor</div>
      <div class="form-pair"><div><label>Vendor</label><input id="e_vendor" value="${value('vendor')}"></div><div><label>Vendor URL</label><input id="e_vendorurl" value="${value('vendorUrl')}"></div></div>
      <label>Vendor Contact</label>${vendorContactsEditorHtml('e')}
      <div class="form-heading">Descriptions</div>
      <label>Description</label><textarea id="e_desc">${value('description')}</textarea>
      <label>Homepage Description</label><textarea id="e_homepage" placeholder="e.g. &quot;Cloud-based file storage and sync for teams.&quot;">${value('homepageDesc')}</textarea>
      <div class="field-note">A short, factual summary shown on the directory homepage card.</div>
      <div class="form-heading">Classification</div>
      <label>Entity</label>${entityPickerHtml(a.entity)}
      <label>Category</label><select id="e_cat">${optHtml(optionList('category',CATEGORIES))}</select>
      ${coreFieldHtml('e',a.coreGroup)}
      ${folderFieldHtml('e',a.folder)}
      <div class="form-pair"><div><label>Subscription Model</label><select id="e_sub">${optHtml(optionList('subscription',SUBSCRIPTION_MODELS))}</select></div><div><label>Added to Okta</label><select id="e_okta">${optHtml(optionList('okta',['Yes','No','N/A']))}</select></div></div>
      <div class="form-heading">Security &amp; access</div>
      <label>Seat requirements</label>
      <label class="opt compact"><input type="checkbox" id="e_managerapproval"${a.requiresManagerApproval===true?' checked':''}><span class="opt-text">Require manager approval</span></label>
      <label class="opt compact"><input type="checkbox" id="e_helpdesk"${a.helpdesk===true?' checked':''}><span class="opt-text">Helpdesk can provision</span></label>
      <label>Last Reviewed by InfoSec</label>
      <div class="input-with-action"><input id="e_infosec" type="date" value="${value('infosec')}"><button type="button" class="btn ghost mini" id="e_infosecToday">Reviewed today</button></div>
      <label>License Reclamation Policy</label><textarea id="e_policy" placeholder="(none set)">${value('reclamationPolicy')}</textarea>
      <div class="field-note">Shown on this app&rsquo;s page to end users, only when it isn&rsquo;t blank. Leave empty if none applies.</div>
      <label>Ticket URL</label><input id="e_ticket" value="${value('ticket')}">
      <div class="form-heading">Admin</div>
      <label>Icon URL</label><div class="input-with-action"><input id="e_icon" value="${value('iconUrl')}" placeholder="https://..."><div id="e_icon_preview" style="width:48px;height:48px;border-radius:9px;background:var(--chip);border:1px solid var(--line);display:grid;place-items:center;flex:0 0 auto;color:var(--muted);font-size:24px;overflow:hidden;">${value('iconUrl')?`<img src="${esc(value('iconUrl'))}" alt="" style="width:100%;height:100%;object-fit:cover;" onerror="this.replaceWith(document.createTextNode('&#63;'))">`:String.fromCharCode(10053)}</div></div>
      <label>Admin Notes</label><textarea id="e_adminnotes" placeholder="(optional)">${value('adminNotes')}</textarea>
      <div class="field-note">Admin-facing only. End users cannot see these notes.</div>
    </div></div>
    ${approvalChoiceHtml('e',sel(a.approved))}
    <div class="form-err" id="e_err" style="display:none"></div>
    <div class="modal-foot"><button class="btn ghost" id="e_cancel">Cancel changes</button><button class="btn" id="e_save">Save changes</button></div></div>
    <aside class="pricing-card pricing-edit-card" aria-labelledby="peTitle"><div class="form-grid">
      <div class="pc-head"><h3 id="peTitle">Pricing</h3></div>
      ${pricingEditorHtml(a.pricing)}
      <div class="field-note">Drag &#x2807; to reorder. Leave Yearly blank unless the vendor publishes one. Your edits won&rsquo;t be overwritten by the automatic refresh.</div>
    </div>
    <details class="pe-contract pe-fold"${a.contract&&contractExpired(a)?' open':''}>
      <summary><span>Contract</span><span class="pe-fold-sum">${a.contract?`${esc(money(a.contract.total))}${contractExpired(a)?' · expired':` · ends ${esc(fmtIso(a.contract.end))}`}`:esc(CONTRACT_STATUS[contractStatusOf(a)])}</span></summary>
      ${a.contract?`<p class="pc-sub">${esc(fmtIso(a.contract.start||a.contract.end))} – ${esc(fmtIso(a.contract.end))}, ${esc(money(a.contract.total))}${contractExpired(a)?' &middot; <b>expired</b>':''}</p>`
        :effectiveContract(a)?'<p class="pc-sub">Covered by a vendor contract.</p>'
        :`<label for="e_cstatus">Contract status</label><select id="e_cstatus">${Object.entries(CONTRACT_STATUS).map(([k,label])=>`<option value="${k}"${k===contractStatusOf(a)?' selected':''}>${label}</option>`).join('')}</select><p class="pc-sub" id="e_cstext">${esc(CONTRACT_STATUS_TEXT[contractStatusOf(a)])}</p>
          <div id="e_csub"${contractStatusOf(a)==='subscription'?'':' hidden'}>${subscriptionFieldsHtml(a,'ecs')}</div>`}
      ${a.contract||effectiveContract(a)?`<div class="pc-actions" style="margin-top:0">${a.contract?'<button type="button" class="btn ghost mini" data-ct-mode="edit">Edit contract</button>':''}<button type="button" class="btn${contractExpired(a)?'':' ghost'} mini" data-ct-mode="new">${a.contract?'Renew contract':'Add contract'}</button>${a.contract?'<button type="button" class="link-btn danger-link" data-ct-mode="remove">Remove contract</button>':''}</div>`:''}
      <div id="e_ct"${!effectiveContract(a)&&contractStatusOf(a)==='available'?'':' hidden'}>${contractFieldsHtml(a,'ect')}</div>
      ${a.contract?`<div id="e_cte" hidden>${contractFieldsHtml(a,'ecte',{edit:true})}</div>
      <div id="e_ctrm" hidden><p class="pc-reason">Saving removes this app&rsquo;s contract${(a.contract.history||[]).length?`, including its ${a.contract.history.length} earlier term${a.contract.history.length===1?'':'s'}`:''}. This can&rsquo;t be undone. Cancel changes keeps it.</p></div>`:''}
    </details></aside>`;
  $('#overlay').classList.add('open');document.body.style.overflow='hidden';
  // Opening a set of contract fields opts in to saving it with Save changes: Renew/Add a new term,
  // or Edit the current one. One at a time; clicking the open one again closes it (opts out).
  // Both sets are rendered up front, so opening one doesn't count as an unsaved change.
  // Remove contract works the same way: opening it opts in to deleting the contract on save.
  const ctLabels={edit:'Edit contract',new:a.contract?'Renew contract':'Add contract',remove:'Remove contract'};
  const ctOpen={edit:'Don’t edit contract',new:a.contract?'Don’t renew':'Don’t add a contract',remove:'Keep contract'};
  const ctBox={edit:'#e_cte',new:'#e_ct',remove:'#e_ctrm'};
  const cstatus=$('#e_cstatus'); if(cstatus) cstatus.onchange=()=>{ $('#e_cstext').textContent=CONTRACT_STATUS_TEXT[cstatus.value]; $('#e_csub').hidden=cstatus.value!=='subscription'; $('#e_ct').hidden=cstatus.value!=='available'; };
  document.querySelectorAll('[data-ct-mode]').forEach(b=>b.onclick=()=>{
    const mode=b.dataset.ctMode,box=$(ctBox[mode]),open=box.hidden;
    for(const id of Object.values(ctBox)) if($(id)) $(id).hidden=true;
    document.querySelectorAll('[data-ct-mode]').forEach(x=>{x.textContent=ctLabels[x.dataset.ctMode];x.setAttribute('aria-pressed','false');});
    if(open){box.hidden=false;b.textContent=ctOpen[mode];b.setAttribute('aria-pressed','true');const f=$(mode==='edit'?'#ecte_total':'#ect_total');if(mode!=='remove'&&f)f.focus();}
  });
  // Cancel and the ✕ both drop every unsaved edit — cancel returns to the app's detail view,
  // the ✕ closes out entirely. Neither writes anything.
  $('#x').onclick=requestCloseModal;$('#e_cancel').onclick=()=>{ if(confirmLeave()) openModal(a); };
  // The seat requirement follows the category. Wired before setSelectValue('#e_cat') below fills the
  // dropdown in, and synced after it — that first sync deliberately does NOT re-tick it.
  $('#e_cat').addEventListener('change',()=>syncEditSeatRequirements({applyAiDefaults:true}));
  // Icon preview updates as user types
  const iconInput=$('#e_icon'),iconPreview=$('#e_icon_preview');
  if(iconInput&&iconPreview){
    iconInput.addEventListener('input',()=>{
      if(iconInput.value.trim()){
        iconPreview.innerHTML=`<img src="${esc(iconInput.value)}" alt="" style="width:100%;height:100%;object-fit:cover;" onerror="this.replaceWith(document.createTextNode('?'))">`;
      }else{
        iconPreview.textContent='?';
      }
    });
  }
  setSelectValue('#e_cat',a.category);setSelectValue('#e_sub',a.subscription);setSelectValue('#e_okta',sel(a.okta));wireApprovalChoice('e',sel(a.approved));
  syncEditSeatRequirements();   // setSelectValue fires no change event, so the first sync is manual
  wireCoreField('e');
  wireFolderField('e');
  wireEntityPicker();
  // It still only saves with the rest of the form; clicking the shortcut is not itself a write.
  wireReviewedToday('#e_infosecToday','#e_infosec');
  wireVendorContacts('e',a.vendorContact);
  wirePricingEditor(a);
  $('#e_gen').onclick=()=>generateEditDetails(a);
  $('#e_save').onclick=async()=>{
    const err=$('#e_err'),btn=$('#e_save');
    const name=$('#e_name').value.trim(); if(!name){err.style.display='block';err.textContent='App Name is required.';return;}
    const inputs=[
      ['#e_name','App Name','name'],['#e_url','App URL','appUrl'],['#e_vendor','Vendor','vendor'],['#e_vendorurl','Vendor URL','vendorUrl'],
      ['#e_desc','App Description','description'],['#e_homepage','Homepage App Description','homepageDesc'],['#e_cat','Category','category'],['#e_core','Core Group','coreGroup'],['#e_folder','Folder','folder'],
      ['#e_sub','Subscription Model','subscription'],['#e_okta','Added to Okta','okta'],['#e_appr','Approved','approved'],
      ['#e_infosec','Last Reviewed by InfoSec','infosec'],['#e_policy','License Reclamation Policy','reclamationPolicy'],
      ['#e_ticket','Ticket','ticket'],['#e_icon','Icon URL','iconUrl'],['#e_adminnotes','Admin Notes','adminNotes']
    ];
    const fields={};
    inputs.forEach(([id,field,key])=>{const v=$(id).value.trim();if(v!==String(sel(a[key])||''))fields[field]=v||null;});
    let nextContacts;
    try{nextContacts=vendorContactsValue('e');}
    catch(contactError){err.style.display='block';err.textContent=contactError.message;return;}
    if(nextContacts!==String(a.vendorContact||'')) fields['Vendor Contact Info']=nextContacts||null;
    // Entity is a multi-select, so the string diff above can't cover it. Send the array
    // only when the set actually changed; an empty array deliberately clears the field.
    const nextEntities=checkedValues('f_entity');
    const entitiesChanged=nextEntities.length!==a.entity.length||nextEntities.some(e=>!a.entity.includes(e));
    if(entitiesChanged) fields["Entity"]=nextEntities;
    // Sent as an explicit false when unticked, unlike the add form which just omits it — otherwise
    // turning it OFF would be the one change that silently does nothing. That is what lets an admin
    // untick manager approval on an AI app and have it stick.
    const seatReq=(id,field,was)=>{
      const el=$(id);
      if(!el) return;
      if(el.checked!==(was===true)) fields[field]=el.checked;
    };
    seatReq('#e_managerapproval','Requires Manager Approval',a.requiresManagerApproval);
    seatReq('#e_helpdesk','Helpdesk Provisioning',a.helpdesk);
    const cstatus=$('#e_cstatus'); if(cstatus&&cstatus.value!==contractStatusOf(a)) fields["Contract Status"]=cstatus.value;
    if(cstatus&&cstatus.value==='subscription'){
      const sub=readSubscriptionFields(a,'ecs');
      if(sub.error){err.style.display='block';err.textContent=sub.error;return;}
      Object.assign(fields,sub.fields);
    }
    const nextPricing=pricingEditorValue(a);
    if(nextPricing!==undefined) fields["Pricing"]=nextPricing;
    // Hand-edited pricing over what the scraper read is a correction worth remembering for this
    // vendor's site (api/corrections/corrections-core.js). What the scraper read is a re-check
    // loaded into the editor, else the stored pricing if no admin had edited it before. Sent as
    // `generated.pricing` alongside anything "Generate app description" filled in.
    if(nextPricing&&JSON.parse(nextPricing).manual){
      const pe=$('#pe'),scraped=pe&&pe.dataset.source?JSON.parse(pe.dataset.source):a.pricing&&!a.pricing.manual?a.pricing:null;
      if(scraped&&!(lastGenerated&&lastGenerated.pricing)) lastGenerated={...(lastGenerated||{}),pricing:scraped};
    }
    // Contract available with no price entered saves just the status.
    const ctBlank=cstatus&&!$('#ect_total').value.trim();
    const contract=$('#e_cte')&&!$('#e_cte').hidden?readContractFields(a,'ecte',{edit:true}):$('#e_ct').hidden||ctBlank?null:readContractFields(a,'ect');
    if(contract&&contract.error){err.style.display='block';err.textContent=contract.error;return;}
    // Remove contract: cleared through the app record like any field, after a last confirmation.
    if($('#e_ctrm')&&!$('#e_ctrm').hidden){
      const n=(a.contract.history||[]).length;
      if(!confirm(`Remove the contract for ${a.name}${n?` and its ${n} earlier term${n===1?'':'s'}`:''}? This can’t be undone.`)) return;
      fields["Contract Pricing"]=null;
    }
    if(!Object.keys(fields).length&&!contract){openModal(a);return;}
    btn.disabled=true;btn.textContent='Saving…';err.style.display='none';
    // App fields first, then the contract (its own endpoint). If the contract fails the app edits
    // are already saved, so the error says so rather than implying nothing was kept.
    let saved=false;
    try{
      if(Object.keys(fields).length){const updated=await updateRecord(a._id,fields);Object.assign(a,updated);saved=true;}
      if(contract) await applyContracts([contract.item]);
      render();if($('#dashboard').style.display!=='none')renderDashboard();openModal(a,'Changes saved.');
    }
    catch(error){
      if(saved){render();if($('#dashboard').style.display!=='none')renderDashboard();}
      err.style.display='block';err.textContent=(saved?'App changes saved, but the contract couldn’t be: ':'Could not save changes: ')+(error.message||error);
      btn.disabled=false;btn.textContent='Save changes';
    }
  };
  if(focus==='pricing'){
    $('#peTitle').scrollIntoView({block:'start'});
    const first=$('#pe_rows input'); (first||$('#pe_add')).focus({preventScroll:true});
  }
}

function showConnect(errMsg){
  countEl.textContent='';
  empty.style.display='block';
  if(!ME.email){
    empty.innerHTML=`<h2>Sign-in required</h2><p>You need to sign in with Google to view the directory.</p><a class="btn" href="/auth/google?returnTo=${encodeURIComponent(location.pathname+location.search)}">Sign in with Google</a>`;
  }else{
    empty.innerHTML=`<h2>Couldn't reach the data service</h2><p>${esc(errMsg||'')}</p>`;
  }
}

function buildFilters(){
  // The unfiltered option names the field rather than the selection — "Okta status" reads as the
  // label of the control it sits in, which is what a closed dropdown showing no filter is.
  fOkta.innerHTML='<option value="">Any</option><option value="yes">In Okta</option><option value="no">Not in Okta</option>';
  // "Awaiting approval" is the filter wording; the dashboard calls the same records "Pending new
  // apps" because they have entered the catalog but have not yet been published to end users.
  fApproved.innerHTML='<option value="">Any</option><option value="yes">Approved</option><option value="pending">Awaiting approval</option><option value="no">Not approved</option>';
  fHelpdesk.innerHTML='<option value="">Any</option><option value="yes">Helpdesk provisions licenses</option><option value="no">Not through Helpdesk</option>';
  // Entity comes from the fixed list rather than from the records, so every entity is
  // selectable even before any app has been tagged with it.
  buildEntityFilter();
  fCategory.innerHTML='<option value="">Any</option>';
}

