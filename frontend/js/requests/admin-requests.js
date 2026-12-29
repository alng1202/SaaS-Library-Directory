// ---- Requests (admin) ------------------------------------------------------
// Every requestor's new-app request with where it stands (SEC → PSA → IO) and its ETA. Opening one
// shows what the requestor sees plus an editor for the ETA and the three tickets. Rows imported from
// resolved IO approval tickets live on Pending apps instead, so they're left out here.
let adminRequestsFilter='';
function adminTrackedRequests(){
  return [...REQUESTS.filter(r=>r.kind==='app'&&!VSAQ_IMPORT_NOTE.test(r.adminNotes)),...LICENSES]
    .sort((a,b)=>String(requestSentAt(b)).localeCompare(String(requestSentAt(a)))||String(b._id).localeCompare(String(a._id)));
}
function renderAdminRequests(){
  const v=$('#adminRequestsView'); if(!v||!isAdminView()) return;
  countEl.textContent='';
  const all=adminTrackedRequests();
  const statuses=['Waiting for ticket',...TRACK_STAGES.map(s=>s.status),'Approved','Not approved','Expired','Cancelled'];
  const count=st=>all.filter(r=>requestProgress(r).status===st).length;
  const shown=adminRequestsFilter?all.filter(r=>requestProgress(r).status===adminRequestsFilter):all;
  const opts=[`<option value="">All statuses (${all.length})</option>`,
    ...statuses.map(st=>`<option value="${esc(st)}"${st===adminRequestsFilter?' selected':''}>${esc(st)} (${count(st)})</option>`)].join('');
  v.innerHTML=`<div class="view-head">
      <div><button class="btn ghost back-link" id="arqBack">&larr; Back to dashboard</button>
        <h2>Requests</h2>
        <div class="sub">Everyone&rsquo;s requests and where each one is. New apps go SEC (security) &rarr; PSA (systems) &rarr; IO (purchasing); licenses go straight to IO. Open one to set its ETA or tickets.</div></div>
      <div class="head-actions"><select id="arqFilter" aria-label="Filter by status">${opts}</select>
        <button class="btn ghost" id="arqRefresh">Refresh</button></div></div>
    ${requestsError?`<div class="empty" style="padding:20px">Couldn&rsquo;t load requests: ${esc(requestsError)}</div>`
      :shown.length?`<div class="req-list">${shown.map(r=>requestRowHtml(r,{admin:true})).join('')}</div>`
      :`<div class="empty" style="padding:20px">No requests${adminRequestsFilter?' with this status':''}.</div>`}`;
  $('#arqBack').onclick=()=>navigateTo('dashboard');
  $('#arqFilter').onchange=e=>{adminRequestsFilter=e.target.value;renderAdminRequests();};
  $('#arqRefresh').onclick=async e=>{e.currentTarget.disabled=true;await loadRequests();};
  v.querySelectorAll('[data-req-id]').forEach(row=>{
    row.onclick=()=>openRequestDetail(findRequest(row.dataset.reqKind,row.dataset.reqId));
  });
}
function trackingEditorHtml(r){
  const t=requestTickets(r);
  const field=(id,label,val,ph)=>`<div><label for="${id}">${label}</label><input type="text" id="${id}" value="${esc(val)}" placeholder="${ph}"></div>`;
  return `<div class="track-editor">
    <div class="track-editor-head">Admin &middot; the requestor sees the status, ETA and tickets below</div>
    <div class="track-editor-grid">
      <div><label for="te_eta">Estimated availability</label><input type="date" id="te_eta" value="${esc(r.eta)}"></div>
      ${r.kind==='license'?'':field('te_sec','SEC ticket',t.SEC.key||t.SEC.url,'SEC-123 or link')}
      ${r.kind==='license'?'':field('te_psa','PSA ticket',t.PSA.key||t.PSA.url,'PSA-123 or link')}
      ${field('te_io','IO ticket',t.IO.key||t.IO.url,'IO-123 or link')}
    </div>
    <div class="track-editor-foot"><span class="track-editor-msg" id="te_msg"></span><button class="btn" id="te_save">Save</button></div>
  </div>`;
}
function wireTrackingEditor(r){
  const t=requestTickets(r);
  $('#te_save').onclick=async()=>{
    const btn=$('#te_save'), msg=$('#te_msg');
    const payload={action:'tracking',eta:$('#te_eta').value};
    // Only send a ticket that changed, so an older row's Admin-Notes ticket isn't copied into a slot.
    [['te_sec','secTicket','SEC'],['te_psa','psaTicket','PSA'],['te_io','ioTicket','IO']].forEach(([id,prop,st])=>{
      if(!$('#'+id)) return;   // license requests only have the IO field
      const val=$('#'+id).value.trim();
      if(val!==(t[st].key||t[st].url||'')) payload[prop]=val;
    });
    btn.disabled=true; btn.textContent='Saving…'; msg.textContent='';
    try{
      const next=mergeRequest(r.kind,await patchRequest(r.kind,r._id,payload));
      if(next) openRequestDetail(next);
    }catch(e){
      btn.disabled=false; btn.textContent='Save'; msg.textContent=e.message||String(e);
    }
  };
}

