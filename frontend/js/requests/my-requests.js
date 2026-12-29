// ---- List views ------------------------------------------------------------
// `decision` (Pending apps only) swaps the kind chip for the admin's Approve/Unapprove.
function requestRowHtml(r,{decision=false,admin=false}={}){
  const license=r.kind==='license';
  if(!decision&&requestTrackingOn()) return trackedRowHtml(r,{admin});
  // Who/where differs per queue: the VSAQ carries a department, a seat request an entity.
  const where=license?r.entity:r.department;
  const sub=[where,fmtDate(r.submittedAt)&&`submitted ${fmtDate(r.submittedAt)}`].filter(Boolean).join(' · ');
  // Same ticket a request's detail view links to (Ticket Key/URL for a seat request, the Jira
  // ticket parsed from Admin Notes for a new-app request) — surfaced here too so the ticket is
  // one click away without opening the row first.
  const ticketKey=license?r.ticketKey:r.jiraTicketKey;
  const ticketUrl=safeHref(license?r.ticketUrl:r.jiraTicketUrl);
  // Expired and Cancelled only ever happen to a license request (expirePendingWithNoTicket and
  // cancel() in licenses-handlers.js) — neither means anything was reviewed, just that there will
  // never be a ticket to show, so each takes over the ticket slot instead.
  const ticket=license&&r.status==='Cancelled'
    ? `<span class="req-ticket cancelled">Cancelled</span>`
    : r.status==='Expired'
    ? `<span class="req-ticket expired">Expired</span>`
    : ticketKey||ticketUrl
    ? `<a class="req-ticket" href="${esc(ticketUrl||'#')}" ${ticketUrl?'target="_blank" rel="noopener"':''} onclick="event.stopPropagation()">${esc(ticketKey||'Open ticket')}</a>`
    : `<span class="req-ticket none">No ticket yet</span>`;
  return `<div class="req-row" data-req-kind="${r.kind}" data-req-id="${esc(r._id)}">
    <div class="req-main">
      <span class="req-name">${esc(r.title||'Untitled request')}</span>
      <span class="req-sub">${esc(sub)}</span>
    </div>
    <div class="req-tags">
      ${decision&&r.status==='Approved'?`<span class="chip pa-chip yes">Approved &middot; not added yet</span>`
        :decision&&r.status==='Rejected'?`<span class="chip pa-chip no">Not approved &middot; not added yet</span>`
        :`<span class="chip">${license?'License':'New app'}</span>`}
    </div>
    ${ticket}
  </div>`;
}
// A new-app request's row once tracking is on: status pill, ETA, and the current stage's ticket.
function trackedRowHtml(r,{admin=false}={}){
  const p=requestProgress(r);
  const license=r.kind==='license';
  const who=admin?(r.fullName||r.oktaFullName||r.requestor):license?r.entity:r.department;
  const sub=[who,fmtDate(r.submittedAt)&&`submitted ${fmtDate(r.submittedAt)}`,r.eta&&`ETA ${fmtDay(r.eta)}`].filter(Boolean).join(' · ');
  const unread=r.requestor===myEmail()&&requestUnread(r);
  const ticket=p.ticket?ticketLinkHtml(p.ticket)
    :['Expired','Cancelled'].includes(r.status)?'':`<span class="req-ticket none">No ticket yet</span>`;   // the pill already says it
  return `<div class="req-row" data-req-kind="${r.kind}" data-req-id="${esc(r._id)}">
    <div class="req-main">
      <span class="req-name">${esc(r.title||'Untitled request')}${unread?' <span class="req-updated">Updated</span>':''}</span>
      <span class="req-sub">${esc(sub)}</span>
    </div>
    <div class="req-tags"><span class="chip">${license?'License':'New app'}</span>${statusPillHtml(p)}</div>
    ${ticket}
  </div>`;
}
// My Requests: a strictly read-only history of the signed-in person's own license and app
// requests, unfiltered by status. There is no admin queue anymore — /requests was removed.
function renderRequests(){
  const v=$('#requestsView'); if(!v) return;
  countEl.textContent='';
  const shown=allRequests().filter(r=>r.requestor===myEmail());

  const back=`<button class="btn ghost back-link" id="backToDirectory">&larr; Back to app directory</button>`;
  // Says when this list was last fetched, because it is a snapshot and not a live feed —
  // without the stamp there's no way to tell "nothing new" from "nobody asked recently".
  const stamp=requestsLoadedAt
    ? `<span class="req-stamp" id="reqStamp">Updated ${new Date(requestsLoadedAt).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'})}</span>`
    : '';
  const refresh=`${stamp}<button class="btn ghost" id="refreshRequests" title="Check for new requests">Refresh</button>`;
  const head=`<div class="view-head">
        <div>${back}<h2>My Requests</h2><div class="sub">License requests and app requests previously filed here.</div></div>
        <div class="head-actions">${refresh}</div></div>`;
  const body=requestsError
    ? `<div class="empty" style="padding:48px 20px"><h2>Couldn&rsquo;t load requests</h2><p>${esc(requestsError)}</p></div>`
    : shown.length
    ? `<div class="req-list">${shown.map(r=>requestRowHtml(r)).join('')}</div>`
    : `<div class="empty" style="padding:48px 20px">You haven&rsquo;t requested any apps yet.</div>`;

  v.innerHTML=head+body;
  $('#backToDirectory').onclick=()=>navigateTo(directoryRoute());
  const rb=$('#refreshRequests');
  if(rb) rb.onclick=async()=>{
    rb.disabled=true; rb.textContent='Refreshing…';
    // loadRequests() re-renders this whole view on success, which replaces this button —
    // so only restore it if the node is still on the page (i.e. the fetch failed).
    await loadRequests();
    if(document.body.contains(rb)){ rb.disabled=false; rb.textContent='Refresh'; }
  };
}
const findRequest=(kind,id)=>(kind==='license'?LICENSES:REQUESTS).find(r=>r._id===id);
$('#requestsView').addEventListener('click',e=>{
  const row=e.target.closest('[data-req-id]');
  if(row) openRequestDetail(findRequest(row.dataset.reqKind,row.dataset.reqId));
});

/**
 * Stands in front of the new-app questionnaire, because the two workflows are easy to
 * confuse and the wrong one is expensive: a new-app request runs a full security assessment,
 * while an app we already carry just needs a seat. Someone who doesn't know the directory
 * has an app has no reason to suspect they're on the wrong form — so ask before they spend
 * ten minutes on it, and hand them the seat-request link the moment a match turns up.
 *
 * Skipping is allowed. This is a prompt, not a gate — nothing here can prove a negative.
 */
function openNewAppPrecheck(){
  const apps=approvedAppNames();
  const m=$('#modal'); m.className='modal';
  m.innerHTML=`<div class="modal-head"><button class="close" id="x">&times;</button>
      <h2>Check before starting a request</h2>
      <div class="v">We&rsquo;ll find the right path before you fill anything out: approved software needs a
        license request; software we don&rsquo;t carry goes to <code>/vsaq</code> for its security assessment.</div></div>
    <div class="modal-body"><div class="form-grid">
      <div class="form-section" style="margin-top:4px;padding-top:0;border-top:0">
        <h3>Which app do you need?</h3>
        <label>App or vendor</label>
        <div class="combo"><input type="text" id="pc_app" placeholder="Type to search approved apps&hellip;"></div>
        <div class="field-note">${apps.length} approved apps in the directory. Search by product or vendor &mdash;
          for example, Photoshop and Acrobat are listed under Adobe.</div>
        <div id="pc_hit"></div>
      </div>
    </div></div>
    <div class="modal-foot">
      <div class="foot-left"><button class="btn ghost" id="pc_cancel">Cancel</button></div>
      <button class="btn" id="pc_continue">Not listed &mdash; continue to SecBot</button>
    </div>`;
  $('#overlay').classList.add('open');document.body.style.overflow='hidden';
  $('#x').onclick=requestCloseModal;
  $('#pc_cancel').onclick=requestCloseModal;
  // Hands over to Slack rather than opening the questionnaire — the assessment runs there now.
  // The pre-check still earns its place in front of it: it is the only thing that catches
  // someone about to start an assessment for an app we already carry, and Slack has no idea
  // what is in the directory.
  const precheckCombo=initCombobox('#pc_app',apps,name=>{
    $('#pc_hit').innerHTML=`<div class="callout note" style="margin-top:14px">
      <div class="callout-title">${esc(name)} is already in the directory</div>
      <p>You don&rsquo;t need a new-app request &mdash; it&rsquo;s already been assessed. Ask for a seat instead.</p>
      ${licenseRequestsWip()
        ? `<button type="button" class="btn wip" id="pc_toLicense" style="margin-top:10px;opacity:.45;cursor:not-allowed;filter:grayscale(1)" disabled title="Coming soon — license requests are a work in progress">Request a license for ${esc(name)}<span class="wip-badge">WIP</span></button>`
        : `<button type="button" class="btn" id="pc_toLicense" style="margin-top:10px">Request a license for ${esc(name)}</button>`}
    </div>`;
    // Carries the app through rather than making them search for it again — this is the moment the
    // redirect pays off, and re-asking for something they just typed is how it stops paying off.
    $('#pc_toLicense').onclick=()=>openLicenseForm(name);
  });
  $('#pc_continue').onclick=async e=>{
    const typed=precheckCombo.getSearchValue();
    if(!typed){ openSlackVsaqHandoff(); return; }
    const btn=e.currentTarget, label=btn.textContent;
    btn.disabled=true;btn.textContent='Checking…';
    try{
      const response=await fetch(apiUrl(`/api/apps/request-check?name=${encodeURIComponent(typed)}`),{headers:devHeaders()});
      const result=await response.json().catch(()=>({}));
      if(response.ok&&result.exact&&result.approval==='not-approved'){
        $('#pc_hit').innerHTML=`<div class="callout reject" style="margin-top:14px">
          <div class="callout-title">${esc(result.name||typed)} is not approved</div>
          <p>This software is not approved. Contact
            <a href="mailto:helpdesk@northwind.example">helpdesk@northwind.example</a> for more information.</p>
        </div>`;
        return;
      }
      openSlackVsaqHandoff();
    }catch(err){
      // The pre-check is advisory. If it is unavailable, preserve the existing VSAQ handoff rather
      // than trapping the user in a modal with no path forward.
      openSlackVsaqHandoff();
    }finally{
      btn.disabled=false;btn.textContent=label;
    }
  };
  $('#pc_app').focus();
}

const checkedValues=name=>[...document.querySelectorAll(`input[name="${name}"]:checked`)].map(i=>i.value);

// Every "Request a license" link lands here. Licenses are a complete handoff to Helpdesk bot in
// Slack: there is no seat form, Helpdesk asks who the seat is for and why and files the ticket.
// Until license requests are released they open from the admin view only; every other entry point
// shows them grayed out and labeled WIP, and this guard covers the ones that can't be grayed (links).
const licenseRequestsWip=()=>!isAdminView();
const openLicenseForm=preselectApp=>{ if(!licenseRequestsWip()) openHelpdeskHandoff(preselectApp); };



// ---- Detail + review -------------------------------------------------------
// Strictly read-only: a signed-in user can open their own request and see what it asked for and
// its linked ticket, nothing else. There is no on-site approve/reject workflow, no appeal/resubmit,
// and no mark-as-seen — outcomes are decided and communicated entirely through the helpdesk/Jira
// ticket thread, and My Requests only ever reflects the current record.
function openRequestDetail(r){
  if(!r) return;
  if(isAdminView()&&pendingVsaqImports().includes(r)) return openPendingAppDetail(r);
  const license=r.kind==='license';
  const tracked=requestTrackingOn();
  // Opening your own updated request is reading the update.
  if(tracked&&r.requestor===myEmail()&&requestUnread(r))
    patchRequest(r.kind,r._id,{action:'seen'}).then(body=>mergeRequest(r.kind,body)).catch(()=>{});
  const editor=tracked&&isAdminView()?trackingEditorHtml(r):'';
  const ticketHref=license?safeHref(r.ticketUrl):null;
  const row=(k,v)=>v?`<div class="field"><div class="k">${k}</div><div class="val">${v}</div></div>`:'';
  const chips=(arr,other)=>[...arr.map(t=>`<span class="chip">${esc(t)}</span>`),other?esc(other):''].filter(Boolean).join(' ');
  // The two queues ask different questions, so the body is per-kind: the request's own
  // description/details, plus its linked helpdesk and/or Jira ticket.
  const answers=license
    ? row('App',esc(r.requestedApp))+
      // Seat holder and filer are separate fields, so both are shown — a manager may file for a
      // report, and it should be clear which person the seat lands on.
      // Handoff-era records have neither — Helpdesk bot collects the seat holder in Slack.
      row('Seat for',r.oktaEmail
        ? `${esc(r.oktaFullName)} &lt;<a href="mailto:${esc(r.oktaEmail)}">${esc(r.oktaEmail)}</a>&gt;`
        : esc(r.oktaFullName))+
      row('Entity',esc(r.entity))+
      row('Approving manager',r.managerEmail
        ? `${esc(r.managerName)} &lt;<a href="mailto:${esc(r.managerEmail)}">${esc(r.managerEmail)}</a>&gt;`
        : esc(r.managerName))+
      row('Business reason',esc(r.businessReason))+
      row('Additional notes',esc(r.additionalNotes))+
      // Only the old form asked for this, so its absence on newer records isn't a refusal.
      row('Reclamation policy',r.policyAcknowledged?'<span class="okta yes">Acknowledged</span>':'')+
      row('Submitted by',`<a href="mailto:${esc(r.requestor)}">${esc(r.requestor)}</a>`)+
      (r.status==='Cancelled'
        ? row('Helpdesk ticket','<span class="req-ticket cancelled">Cancelled</span> &mdash; you withdrew this request.')
        : r.status==='Expired'
        ? row('Helpdesk ticket','<span class="req-ticket expired">Expired</span> &mdash; no ticket showed up within a day. '
          + 'Submit a new request, or email helpdesk@northwind.example.')
        : tracked ? trackingDetailHtml(r)
        : r.ticketKey||r.ticketUrl?row('Helpdesk ticket',r.ticketUrl
          ? ticketHref?`<a href="${esc(ticketHref)}" target="_blank" rel="noopener">${esc(r.ticketKey||'Open ticket')}</a>`:esc(r.ticketUrl)
          : `<code>${esc(r.ticketKey)}</code>`):'')
    : row('Requestor',`${esc(r.fullName)} &lt;<a href="mailto:${esc(r.requestor)}">${esc(r.requestor)}</a>&gt;`)+
      row('Entity',esc(r.entity))+
      row('Department',esc(r.department))+
      row('Manager',contactHtml(r.manager))+
      row('Vendor website',r.vendorWebsite?urlLink(r.vendorWebsite):'')+
      (r.status==='Expired'?row('Jira ticket','<span class="req-ticket expired">Expired</span> &mdash; no ticket showed up within a day. '
        +'If you never ran /vsaq in Slack, start a new request.'):'')+
      (tracked?trackingDetailHtml(r)
      :r.jiraTicketUrl||r.jiraTicketKey?row('Jira ticket',r.jiraTicketUrl
        ? `<a href="${esc(safeHref(r.jiraTicketUrl))}" target="_blank" rel="noopener">${esc(r.jiraTicketKey||'Open ticket')}</a>`
        : `<code>${esc(r.jiraTicketKey)}</code>`):'')+
      row('Business purpose',esc(r.businessPurpose))+
      row('Tool owner',esc(r.toolOwner))+
      row('Account rep',contactHtml(r.vendorRep))+
      row('Data types',chips(r.dataTypes))+
      row('Who needs access',chips(r.accessScope,r.accessScopeOther))+
      row('Okta sign-in',esc(r.oktaSignIn))+
      row('AI automation',esc([r.aiAutomation,r.aiAutomationOther].filter(Boolean).join(' — ')))+
      row('Connects to',chips(r.aiSystems,r.aiSystemsOther))+
      // Cost rows are dropped in the admin view; end users still see them until that's released.
      (isAdminView()?'':
        row('License cost',esc(fmtMoney(r.licenseCost)))+
        row('Implementation cost',esc(fmtMoney(r.implementationCost)))+
        row('Support cost',esc(fmtMoney(r.supportCost)))+
        row('Total cost',`<b>${esc(fmtMoney(r.totalCost))}</b>`));
  const subtitle=[r.fullName||r.requestor,r.department,fmtDate(r.submittedAt)&&`submitted ${fmtDate(r.submittedAt)}`];
  // Withdrawing is only offered before Helpdesk bot has filed a real ticket — once one's linked,
  // cancelling here wouldn't cancel it, so the requestor has to deal with the ticket directly.
  const cancellable=license&&(r.status==='Pending'||r.status==='Expired')&&!r.ticketKey&&!r.ticketUrl;

  const m=$('#modal'); m.className='modal req-modal';
  m.innerHTML=`<div class="modal-head"><button class="close" id="x">&times;</button>
      <h2>${esc(r.title||'Request')}</h2>
      <div class="v">${esc(subtitle.filter(Boolean).join(' · '))}</div></div>
    <div class="modal-body">
      ${editor}
      ${answers}
    </div>
    ${cancellable?`<div class="modal-foot"><span></span><button class="btn ghost" id="rq_cancel">Cancel request</button></div>`:''}`;
  $('#overlay').classList.add('open');document.body.style.overflow='hidden';
  $('#x').onclick=requestCloseModal;
  if(editor) wireTrackingEditor(r);
  if(cancellable){
    $('#rq_cancel').onclick=async()=>{
      if(!confirm(`Cancel this ${esc(r.title||'request')} request? This can’t be undone.`)) return;
      const btn=$('#rq_cancel'); btn.disabled=true; btn.textContent='Cancelling…';
      try{
        const body=await patchRequest('license',r._id,{action:'cancel'});
        mergeRequest('license',body);
        closeModal();
      }catch(e){
        btn.disabled=false; btn.textContent='Cancel request';
        alert(e.message||String(e));
      }
    };
  }
}

