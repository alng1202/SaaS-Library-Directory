// Prev/next in the detail view walk the list exactly as it's currently filtered and sorted, read
// straight off the rendered rows. An app opened from somewhere else (the entities view) that isn't
// in that list gets no arrows rather than jumping into an unrelated sequence.
function modalNavSeq(a){
  const seq=[...list.querySelectorAll('.row[data-i]')].filter(r=>!r.closest('[inert]')).map(r=>APPS[+r.dataset.i]);   // skips apps in closed folders
  const pos=seq.indexOf(a);
  return pos<0||seq.length<2?null:{seq,pos};
}
let openModalAppId='';   // the app whose page is open, so a change made from it can redraw it
function openModal(a,reviewMessage=''){
  openModalAppId=a._id;
  // Pricing is admin-only for now: the box shows only in the admin view (the server also withholds
  // it from non-admins), and end users get the single-column detail view.
  const showPricing=isAdminView();
  const m=$('#modal'); m.className=showPricing?'modal has-pricing':'modal'; m.style.maxWidth='';
  const nav=modalNavSeq(a);
  m.innerHTML=`<div class="detail-main"><div class="modal-head${nav?' has-nav':''}">
      ${nav?`<div class="modal-nav">
        <button id="navPrev" title="Previous app (←)" aria-label="Previous app" ${nav.pos===0?'disabled':''}>&#8249;</button>
        <span class="pos">${nav.pos+1} of ${nav.seq.length}</span>
        <button id="navNext" title="Next app (→)" aria-label="Next app" ${nav.pos===nav.seq.length-1?'disabled':''}>&#8250;</button>
      </div>`:''}
      <button class="close" id="x">&times;</button>
      <div class="title-line">${iconTileHtml(a)}<h2>${esc(a.name)}</h2></div>
    </div>
    <div class="modal-body">
      ${reviewMessage?`<div class="callout ok"><p>${esc(reviewMessage)}</p></div>`:''}
      ${FIELDS.map(([k,label])=>{
        let v=a[k];
        if(ADMIN_ONLY_FIELDS.has(k) && !isAdminView()) return '';
        // Every other empty field is hidden, but InfoSec review is deliberately shown even when
        // blank (for anyone who can see InfoSec data) since "never reviewed" is itself worth flagging.
        if(k==='infosec'){ if(!infosecAvailable) return ''; }
        // Entity is shown to everyone even when blank — "nobody has assigned this yet" is
        // itself worth seeing, and the field is being backfilled over time.
        else if(k==='entity'){ /* always rendered */ }
        // Read-only here for everyone, admins included — changing it lives in the edit form now,
        // with every other field. Hidden when blank; an empty policy isn't worth a field of its own.
        else if(k==='reclamationPolicy'){ if(!v) return ''; }
        // Shown either way (not just when required) so an end user sees a definite answer before
        // filing, rather than reading silence as "probably not required".
        else if(k==='requiresManagerApproval'){ v=true; }
        // An empty array is truthy, so multi-selects need their own emptiness check.
        else if(Array.isArray(v)?!v.length:!v){ return ''; }
        let val;
        if(k==='entity')val=entityFieldHtml(a);
        else if(k==='reclamationPolicy')val=`<div class="callout note policy-box" style="margin:0">${reclamationPolicyHtml(v)}</div>`;
        else if(k==='okta')val=`<span class="okta ${oktaClass(v)}">${esc(sel(v))}</span>`;
        else if(k==='helpdesk')val=`<button type="button" class="chip helpdesk helpdesk-btn" data-helpdesk-app="${esc(a.name)}" title="Opens the Helpdesk bot license request for this app">Ask Helpdesk for a license</button>`;
        else if(k==='requiresManagerApproval')val=appNeedsManagerApproval(a)
          ?`<span class="flag">&#9888; Required</span>`
          :`<span class="flag ok">&#10003; Not required</span>`;
        else if(k==='approved')val=approvalBadge(v);
        else if(k==='infosec'){
          if(!v){ val=`<span class="muted-note">Never reviewed</span>`+(isStale(a)?` &nbsp;<span class="flag">&#9888; Stale InfoSec Review</span>`:''); }
          else{
            const dt=parseDate(v);let ago='';if(dt){const d=Math.floor((Date.now()-dt.getTime())/86400000);const t=d<0?`in ${-d} day${-d===1?'':'s'}`:d===0?'today':`${d} day${d===1?'':'s'} ago`;ago=` <span class="muted-note">(${t})</span>`;}
            val=esc(v)+ago+(isStale(a)?' &nbsp;<span class="flag">&#9888; Stale InfoSec Review</span>':'');
          }
          // Admin view stamps today's review right here; any other date is set in Edit app.
          // Reviewed today only stages the date — Save commits it.
          if(CONFIG.allowEditing&&isAdminView()) val+=`<div class="infosec-quick">
            <button type="button" class="btn ghost mini" id="isToday">Reviewed today</button>
            <button type="button" class="btn mini" id="isSave" hidden>Save</button>
            <span class="err" id="isErr" hidden></span></div>`;
        }
        else if(k==='iconUrl')val=`<div class="icon-url-preview">${iconTileHtml(a)}${urlLink(v)}</div>`;
        else if(k==='appUrl'||k==='vendorUrl')val=urlLink(v);
        else if(k==='ticket')val=/^https?:\/\/\S+$/i.test(v.trim())?urlLink(v):esc(v);
        else if(k==='vendorContact')val=vendorContactHtml(v);
        else if(k==='adminNotes')val=`<div>${esc(v)}</div><div class="field-note" style="margin:4px 0 0">Admin-facing only. End users cannot see these notes.</div>`;
        // Monospace, because the only thing anyone does with a record id is copy it or match it
        // against the record_id column in BigQuery.
        else if(k==='_id')val=`<code class="rec-id">${esc(v)}</code>`;
        else val=esc(v);
        return `<div class="field"><div class="k">${label}</div><div class="val">${val}</div></div>`;
      }).join('')}
      ${showPricing?'':contractNoteFieldsHtml(a)}
    </div>
    ${CONFIG.allowEditing&&isAdminView()?`<div class="modal-foot"><button class="btn danger" id="del">Delete App</button><span></span><button class="btn" id="editApp">Edit app</button></div>`:''}</div>${showPricing?pricingCardHtml(a):''}`;
  $('#overlay').classList.add('open');document.body.style.overflow='hidden';
  $('#x').onclick=requestCloseModal;
  if(nav){
    // A half-filled Add/Renew contract form in the Pricing box would be lost by moving on.
    $('#navPrev').onclick=()=>{ if(nav.pos>0&&confirmLeave()) openModal(nav.seq[nav.pos-1]); };
    $('#navNext').onclick=()=>{ if(nav.pos<nav.seq.length-1&&confirmLeave()) openModal(nav.seq[nav.pos+1]); };
  }
  const del=$('#del'); if(del) del.onclick=()=>removeApp(a);
  const edit=$('#editApp'); if(edit) edit.onclick=()=>openEditForm(a);
  if($('#isToday')){
    $('#isToday').onclick=()=>{
      $('#isToday').textContent=`Reviewed today (${isoToUs(todayIso())})`;
      $('#isToday').disabled=true;$('#isSave').hidden=false;$('#isSave').focus();
    };
    $('#isSave').onclick=async()=>{
      const err=$('#isErr'),date=todayIso();
      $('#isSave').disabled=true;err.hidden=true;
      try{
        Object.assign(a,await updateRecord(a._id,{"Last Reviewed by InfoSec":date}));
        render();if($('#dashboard').style.display!=='none')renderDashboard();
        openModal(a,`InfoSec review set to ${date}.`);
      }catch(e){
        err.hidden=false;err.textContent=`Couldn’t save: ${e.message}`;
        $('#isSave').disabled=false;
      }
    };
  }
  const recheck=$('#pcRecheck'); if(recheck) recheck.onclick=()=>recheckPricing(a);
  const renew=$('#pcRenew'); if(renew) renew.onclick=()=>openContractForm(a);
  const editContract=$('#pcEditContract'); if(editContract) editContract.onclick=()=>openContractForm(a,{edit:true});
  // Auto-renews switch: corrects the current term in place (no new history entry). Flips at once
  // and saves in the background; a failed save flips it back (arSave in vendorContractCardHtml's block).
  const ar=$('#pcAutoRenew'); if(ar) ar.onclick=()=>{
    const before=a.contract, next={...before,autoRenew:!before.autoRenew};
    a.contract=next; arShow(ar,next);
    arSave('app:'+a._id,()=>applyContracts([{appId:a._id,edit:true,contract:next}]),()=>{ a.contract=before; arShow(ar,before); });
  };
  const editPricing=$('#pcEdit'); if(editPricing) editPricing.onclick=()=>openEditForm(a,{focus:'pricing'});
  // Reveal/hide this app's archived entity tags in place. Purely local to the open modal —
  // nothing persists, so every app starts collapsed.
  const archToggle=$('#toggleArchivedTags');
  if(archToggle) archToggle.onclick=()=>{
    const box=$('#archivedEntityTags'), n=archToggle.dataset.count;
    box.hidden=!box.hidden;
    archToggle.textContent=box.hidden?`Show ${n} archived`:`Hide ${n} archived`;
  };
}
