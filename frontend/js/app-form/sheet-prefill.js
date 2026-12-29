// ---- Legacy spreadsheet prefill ---------------------------------------------
// InfoSec still maintains "List of Cloud Apps v5", and will until long after the migration is
// done. This button reads a row out of it instead of an admin retyping one. Read-only: nothing
// is written back, so the sheet stays theirs.
//
// It deliberately FILLS BLANKS ONLY. Anything already typed is newer evidence than a sheet
// snapshot, and silently overwriting an admin's own work is how a tool stops being trusted.
// Mark the optional lookup as checked after it runs. Both actions remain clickable and can run
// in either order; the underlying blank-only fills ensure neither overwrites manual input.
function markPrefillDone(step){
  const row=$('#f_step'+step); if(row) row.classList.add('done');
}
async function getApi(path){
  // devHeaders() carries the simulated identity in local dev; in production it is empty and the
  // real Google principal is on the request already. Omitting it 403s every local call.
  const r=await fetch(apiUrl(path),{headers:devHeaders()});
  if(!r.ok){ let t=''; try{t=(await r.json()).error||'';}catch(e){} throw new Error(t||(r.status+'')); }
  return r.json();
}
// Row colour is a ruling somebody already made, so it is shown in the sheet's own words rather
// than paraphrased. Green never reaches the form at all - see the blocked branch below.
async function pullFromSheet(row){
  const name=$('#f_name').value.trim(), err=$('#f_err'), btn=$('#f_sheet');
  if(!name){err.style.display='block';err.textContent='Enter the App Name first.';return;}
  err.style.display='none'; btn.disabled=true; const old=btn.innerHTML; btn.textContent='Looking up...';
  try{
    const r=await getApi('/api/sheets/lookup?name='+encodeURIComponent(name)+(row?'&row='+encodeURIComponent(row):''));
    if(!r.found){
      showSheetNote(['"'+name+'" is not in the legacy spreadsheet ('+r.rowCount+' rows checked). Nothing to prefill - fill the form in as normal.']);
      markPrefillDone(1);
      return;
    }
    // GREEN means somebody decided this app does not belong in the new library. Prefilling it
    // would quietly undo that, so the form is left alone and the decision is stated instead.
    if(r.blocked){
      // The sheet records THAT an app was excluded, never who decided it or why, so the only
      // useful next step is a person. Nothing is filled in either way.
      showSheetNote(['The '+(r.candidate.source==='modern'?'reviewed':'legacy')+' spreadsheet marks "'+r.candidate.sheetName+'" (row '+r.candidate.sheetRow+') as: "'+r.candidate.colourMeaning+'".',
        'Nothing was filled in. Contact '+(r.helpdesk||'helpdesk@northwind.example')+' for more information before adding it.']);
      return;
    }
    if(r.multiple){ renderSheetCandidates(r.candidates); return; }
    applySheetRow(r.candidate, r.legendFallback);
  }catch(e){
    err.style.display='block';
    err.textContent='Could not read the spreadsheet: '+(e.message||e);
  }finally{ btn.disabled=false; btn.innerHTML=old; }
}
// Eight apps have more than one row, and the rows disagree - Granola is red on one and green on
// the next. Picking one automatically would be a guess, so every candidate is offered instead.
function renderSheetCandidates(list){
  const err=$('#f_err'); err.style.display='block';
  err.innerHTML='<div style="margin-bottom:6px">The spreadsheet has '+list.length+' rows for this app, and they do not agree. Pick the one to use:</div>'+
    list.map(c=>{
      const tag=c.colour?' &mdash; '+esc(c.colour)+': '+esc(c.colourMeaning):' &mdash; not highlighted';
      return '<button type="button" class="btn ghost sheet-pick" data-row="'+c.sheetRow+'" style="display:block;width:100%;text-align:left;margin:4px 0">'+
        'Row '+c.sheetRow+': '+esc(c.sheetName)+tag+'</button>';
    }).join('');
  Array.from(err.querySelectorAll('.sheet-pick')).forEach(b=>{ b.onclick=()=>pullFromSheet(b.dataset.row); });
}
function showSheetNote(lines){
  const err=$('#f_err'); err.style.display='block';
  err.innerHTML=lines.map(l=>'<div style="margin:2px 0">'+esc(l)+'</div>').join('');
}
function applySheetRow(c,legendFallback){
  const notes=[];
  const fill=(sel,val)=>{ const el=$(sel); if(el&&val&&!el.value.trim()){ el.value=val; return true; } return false; };
  if(fill('#f_vendor',c.fields.vendor)) syncAddFolder();
  if(c.fields.vendorContact) setVendorContacts('f',c.fields.vendorContact,{onlyIfEmpty:true});
  fill('#f_desc',c.fields.description);
  fill('#f_ticket',c.fields.ticket);
  if($('#f_infosec')) fill('#f_infosec',c.fields.lastReviewedByInfoSec);
  const fillSelect=(sel,val)=>{ const el=$(sel); if(el&&val&&!el.value){ setSelectValue(sel,val); } };
  fillSelect('#f_sub',c.fields.subscriptionModel);
  fillSelect('#f_okta',c.fields.addedToOkta);
  fillSelect('#f_appr',c.fields.approved);

  // Entity tags are all-or-nothing: if the admin has already picked any, theirs stand.
  const boxes=Array.from(document.querySelectorAll('input[name="f_entity"]'));
  if(c.entity.names.length && !boxes.some(b=>b.checked)){
    let hit=false;
    c.entity.names.forEach(n=>{ const b=boxes.find(x=>x.value===n); if(b){ b.checked=true; hit=true; } });
    if(hit && boxes[0]) boxes[0].dispatchEvent(new Event('change',{bubbles:true}));
  }

  if(c.notes && $('#f_adminnotes') && !$('#f_adminnotes').value.trim()) $('#f_adminnotes').value=c.notes;
  else if(c.notes) notes.push('Notes already had text, so the sponsor / department / vendor-contact block from the sheet was not added.');

  if(c.colour==='red') notes.push('The spreadsheet highlights this row red: "'+c.colourMeaning+'". Approved has been set to No.');
  if(c.colour==='yellow') notes.push('The spreadsheet highlights this row yellow: "'+c.colourMeaning+'". Treat its values as unconfirmed.');
  if(legendFallback) notes.push('The colour legend rows are missing from the sheet, so the highlight meanings above are from the last known legend.');
  notes.push(...(c.review||[]));
  notes.push('Filled from row '+c.sheetRow+'. Fields you had already typed were left alone.');
  showSheetNote(notes);
  markPrefillDone(1);
}
async function submitAdd(){
  const name=$('#f_name').value.trim(), url=$('#f_url').value.trim(), err=$('#f_err');
  if(!name){err.style.display='block';err.textContent='App Name is required.';return;}
  if(!url){err.style.display='block';err.textContent='App URL is required.';return;}
  // Proxy mode also enforces this server-side. Including it here keeps direct mode aligned.
  // Later edits are never defaulted, so an admin's manual wording or a replacement policy derived
  // from a newer approved PDF remains untouched.
  const policy=$('#f_policy').value.trim();
  const f={"App Name":name,"App URL":url,"License Reclamation Policy":policy||LICENSE_RECLAMATION_POLICY};
  const put=(id,field)=>{const el=$(id);const v=el&&el.value.trim();if(v)f[field]=v;};
  put('#f_vendor','Vendor'); put('#f_vendorurl','Vendor URL');
  try{const contacts=vendorContactsValue('f');if(contacts)f['Vendor Contact Info']=contacts;}
  catch(contactError){err.style.display='block';err.textContent=contactError.message;return;}
  put('#f_desc','App Description'); put('#f_homepage','Homepage App Description');
  const pickedEntities=checkedValues('f_entity');
  if(pickedEntities.length)f["Entity"]=pickedEntities;
  if($('#f_cat').value)f["Category"]=$('#f_cat').value;
  if($('#f_core').value)f["Core Group"]=$('#f_core').value;
  if($('#f_folder').value)f["Folder"]=$('#f_folder').value;
  if($('#f_sub').value)f["Subscription Model"]=$('#f_sub').value;
  if($('#f_okta').value)f["Added to Okta"]=$('#f_okta').value;
  f["Approved"]=$('#f_appr').value||'Pending';   // untouched still records the app as Pending
  const mgr=$('#f_managerapproval');
  if(mgr&&mgr.checked)f["Requires Manager Approval"]=true;
  if($('#f_infosec')&&$('#f_infosec').value)f["Last Reviewed by InfoSec"]=$('#f_infosec').value;
  put('#f_ticket','Ticket');
  put('#f_icon','Icon URL');
  put('#f_adminnotes','Admin Notes');
  const pricing=pricingEditorValue({}); if(pricing) f["Pricing"]=pricing;
  const btn=$('#f_save');btn.disabled=true;btn.textContent='Adding…';
  try{
    const rec=await createRecord(f);
    APPS.push(rec);
    APPS.sort((a,b)=>a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    setLive(true);render();
    if($('#dashboard').style.display!=='none')renderDashboard();
    // The app is in; take its request off Pending apps. A failure here leaves it listed, and
    // finishing it again would add a duplicate, so say so instead of closing quietly.
    if(addFromRequest){
      const fr=addFromRequest; addFromRequest=null;
      try{ mergeRequest('app',await patchRequest('app',fr._id,{action:'link',appId:rec._id})); }
      catch(e){ closeModal(); alert(`${rec.name} was added, but its request is still on Pending apps (${e.message||e}). Don’t add it again.`); return; }
    }
    closeModal();
  }catch(e){err.style.display='block';err.textContent='Could not add: '+(e.message||e);btn.disabled=false;btn.textContent='Add App';}
}
async function removeApp(a){
  if(!confirm(`Delete "${a.name}"? This can't be undone.`))return;
  try{
    await deleteRecord(a._id);
    APPS=APPS.filter(x=>x!==a);
    closeModal();setLive(true);render();
    if($('#dashboard').style.display!=='none')renderDashboard();
  }catch(e){alert('Could not delete: '+(e.message||e));}
}

