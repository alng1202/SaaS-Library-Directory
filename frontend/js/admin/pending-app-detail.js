// ---- Pending apps (admin) --------------------------------------------------
// The same three sections, in the same words, as the VSAQ approval ticket the request was
// imported from, so an admin reads one familiar form. Approve or Unapprove then hands off to Add app.
// A line of the imported Jira description, tags stripped; e.g. the data type's own explanation
// ("Public: No risk if shared publicly.") lives only there.
function jiraDescLine(r,re){
  const desc=(r.adminNotes.split(/\nJIRA DESCRIPTION\n/)[1]||'').replace(/<br\s*\/?>|<\/p>/gi,'\n').replace(/<[^>]+>/g,'')
    .replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'");
  const m=desc.split('\n').map(l=>l.trim()).map(l=>l.match(re)).find(Boolean);
  return m?m[1].trim():'';
}
function pendingAppTemplateHtml(r){
  const line=(k,v)=>`<div class="pa-line"><span class="pa-k">${k}:</span> ${v||'<span class="pa-none">Not Provided</span>'}</div>`;
  const email=r.requestor||jiraDescLine(r,/^Email(?: Address)?:\s*(.+)$/i);
  const dataTypes=jiraDescLine(r,/^Data Types?(?: Involved)?:\s*(.+)$/i)||r.dataTypes.join(', ');
  return `<div class="pa-sec"><h3>Requestor Information</h3>
      ${line('Full Name',esc(r.fullName))}
      ${line('Email Address',email?`<a href="mailto:${esc(email)}">${esc(email)}</a>`:'')}</div>
    <div class="pa-sec"><h3>Vendor Overview</h3>
      ${line('Vendor Name',esc(r.vendorName))}
      ${line('Website',r.vendorWebsite?urlLink(r.vendorWebsite):'')}
      ${line('Business Purpose',esc(r.businessPurpose))}
      ${line('Tool Owner',esc(r.toolOwner))}
      ${line('Acct Rep',esc(r.vendorRep))}</div>
    <div class="pa-sec"><h3>Information Scope</h3>
      ${line('Data Types',esc(dataTypes))}</div>`;
}
function openPendingAppDetail(r){
  const ticketHref=safeHref(r.jiraTicketUrl);
  const m=$('#modal'); m.className='modal req-modal';
  m.innerHTML=`<div class="modal-head"><button class="close" id="x">&times;</button>
      <h2>${esc(r.title||'Request')}</h2>
      <div class="v">${esc([fmtDate(r.submittedAt)&&`submitted ${fmtDate(r.submittedAt)}`].filter(Boolean).join(' · '))}${
        r.jiraTicketKey||ticketHref?` · <a href="${esc(ticketHref||'#')}" target="_blank" rel="noopener">${esc(r.jiraTicketKey||'Open ticket')}</a>`:''}</div></div>
    <div class="modal-body">
      ${pendingAppTemplateHtml(r)}
      <div class="pa-note" id="pa_noteWrap" hidden>
        <label for="pa_note">Why isn&rsquo;t it approved?</label>
        <textarea id="pa_note" placeholder="e.g. No SSO; stores data outside the US"></textarea>
        <div class="field-note">Saved with the request and copied into the app&rsquo;s Admin Notes. End users can&rsquo;t see it.</div>
      </div>
      <div class="form-err" id="pa_err" style="display:none"></div>
    </div>
    <div class="modal-foot"><span class="field-note" id="pa_hint">Either way, you&rsquo;ll add it to the library next.</span>
      <div class="pa-actions">
        <button class="btn ghost" id="pa_no">&#10005; Unapprove</button>
        <button class="btn" id="pa_yes">&#10003; Approve</button>
      </div></div>`;
  $('#overlay').classList.add('open');document.body.style.overflow='hidden';
  $('#x').onclick=requestCloseModal;
  const err=$('#pa_err'),yes=$('#pa_yes'),no=$('#pa_no');
  const decide=async(action,note)=>{
    const btn=action==='approve'?yes:no,label=btn.innerHTML;
    err.style.display='none'; yes.disabled=no.disabled=true;
    btn.innerHTML=`<span class="pe-spin" aria-hidden="true"></span>${action==='approve'?'Approving…':'Unapproving…'}`;
    try{
      const next=mergeRequest('app',await patchRequest('app',r._id,{action,...(note?{note}:{})}));
      openAddForm({fromRequest:next});
    }catch(e){ err.style.display='block'; err.textContent=e.message||String(e); yes.disabled=no.disabled=false; btn.innerHTML=label; }
  };
  yes.onclick=()=>decide('approve');
  // First click asks for the reason; the second, with one written, records it.
  no.onclick=()=>{
    const wrap=$('#pa_noteWrap'),note=$('#pa_note');
    if(wrap.hidden){ wrap.hidden=false; no.innerHTML='&#10005; Unapprove with this note'; $('#pa_hint').textContent='Add a note, then unapprove.'; note.focus(); return; }
    if(!note.value.trim()){ err.style.display='block'; err.textContent='Add a note saying why it isn’t approved.'; note.focus(); return; }
    decide('unapprove',note.value.trim());
  };
}

