// ---- Header badges ---------------------------------------------------------
// There is no decision-notification badge: with no on-site approve/reject workflow, there is
// nothing to flag as "unread" — My Requests is a plain, always-current list.
// Red count on the admin sidebar's Pending apps link; hidden when nothing is waiting.
function renderRequestBadges(){
  // Unread tracking updates on My requests — only where tracking is visible (see requestTrackingOn).
  const mine=$('#myRequestsCount');
  if(mine){
    const u=requestTrackingOn()?allRequests().filter(r=>r.requestor===myEmail()&&requestUnread(r)).length:0;
    mine.hidden=!u; mine.textContent=u>99?'99+':String(u);
  }
  const el=$('#pendingCount'); if(!el) return;
  const n=isAdmin()?pendingVsaqImports().length:0;
  el.hidden=!n;
  el.textContent=n>99?'99+':String(n);
  el.closest('.side-link').title=n?`Pending apps (${n})`:'Pending apps';
}

// ---- Request tracking (SEC → PSA → IO) --------------------------------------
// A new-app request moves through three Jira projects: Infosec (SEC), Systems (PSA), then
// Purchasing (IO). The newest ticket present is where it is now, and that is its status.
// Admin-only until released: on the end-user side nothing here renders, and the server withholds
// the fields from requestors (REQUEST_TRACKING_RELEASED in api/requests/requests-core.js).
// Flip both together, and only on an explicit "Release to prod".
const REQUEST_TRACKING_RELEASED=false;
const requestTrackingOn=()=>REQUEST_TRACKING_RELEASED||isAdminView();
const TRACK_STAGES=[
  {stage:'SEC',team:'Security',status:'Pending security review'},
  {stage:'PSA',team:'Systems',status:'Pending systems review'},
  {stage:'IO',team:'Purchasing',status:'Pending purchasing'}
];
// A license request skips security and systems review: its one ticket is the IO (purchasing) ticket.
const stagesFor=r=>r.kind==='license'?TRACK_STAGES.filter(s=>s.stage==='IO'):TRACK_STAGES;
// The original Ticket Key slot is the SEC ticket; an older row whose only ticket is a PSA/IO key
// (parsed from Admin Notes) is filed under that stage instead.
function requestTickets(r){
  if(r.kind==='license') return {SEC:{key:'',url:''},PSA:{key:'',url:''},IO:{key:r.ticketKey,url:r.ticketUrl}};
  const out={SEC:{key:'',url:''},PSA:{key:r.psaTicketKey,url:r.psaTicketUrl},IO:{key:r.ioTicketKey,url:r.ioTicketUrl}};
  const main={key:r.jiraTicketKey,url:r.jiraTicketUrl};
  const prefix=String(main.key||'').split('-')[0].toUpperCase();
  const slot=(prefix==='PSA'||prefix==='IO')?prefix:'SEC';
  if((main.key||main.url)&&!out[slot].key&&!out[slot].url) out[slot]=main;
  return out;
}
function requestProgress(r){
  if(r.status==='Expired') return {status:'Expired',stage:'',ticket:null};
  if(r.status==='Cancelled') return {status:'Cancelled',stage:'',ticket:null};
  const t=requestTickets(r);
  // A license is marked Approved/Rejected when its IO ticket resolves (handleResolved), so that's final.
  if(r.kind==='license'&&r.status==='Approved') return {status:'Approved',stage:'',ticket:t.IO.key||t.IO.url?t.IO:null,done:true};
  if(r.kind==='license'&&r.status==='Rejected') return {status:'Not approved',stage:'',ticket:t.IO.key||t.IO.url?t.IO:null};
  const cur=[...stagesFor(r)].reverse().find(s=>t[s.stage].key||t[s.stage].url);
  return cur?{status:cur.status,stage:cur.stage,ticket:t[cur.stage]}:{status:'Waiting for ticket',stage:'',ticket:null};
}
// Updated since the requestor last opened it (a new stage ticket or ETA).
const requestUnread=r=>{
  const u=Date.parse(r.trackingUpdatedAt||''), seen=Date.parse(r.trackingSeenAt||'');
  return Number.isFinite(u)&&!(Number.isFinite(seen)&&seen>=u);
};
// ETA is a DATE ("2026-12-01"); new Date() of that is UTC midnight, the day before in California.
function fmtDay(v){
  const m=/^(\d{4})-(\d{2})-(\d{2})/.exec(String(v||''));
  return m?new Date(+m[1],m[2]-1,+m[3]).toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'}):'';
}
const ticketLinkHtml=(t,cls='req-ticket')=>{
  const href=safeHref(t&&t.url);
  return href?`<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${esc(t.key||'Open ticket')}</a>`
    :`<code>${esc(t.key)}</code>`;
};
const statusPillHtml=p=>`<span class="req-status ${esc(p.stage?p.stage.toLowerCase():p.status==='Expired'?'expired':p.status==='Cancelled'?'cancelled':p.done?'done':'none')}">${esc(p.status)}</span>`;
// The detail view's tracking block: status, ETA, and one row per stage (empty until it has a ticket).
function trackingDetailHtml(r){
  const p=requestProgress(r), t=requestTickets(r);
  const rows=stagesFor(r).map(s=>`<div class="track-row${p.stage===s.stage?' on':''}">
      <span class="track-stage">${s.stage}</span><span class="track-team">${s.team}</span>
      <span class="track-ticket">${t[s.stage].key||t[s.stage].url?ticketLinkHtml(t[s.stage]):''}</span></div>`).join('');
  return `<div class="field"><div class="k">Status</div><div class="val">${statusPillHtml(p)}</div></div>
    <div class="field"><div class="k">Estimated availability</div><div class="val">${r.eta?esc(fmtDay(r.eta)):'<span class="muted">Not set yet</span>'}</div></div>
    <div class="field"><div class="k">Jira tickets</div><div class="val"><div class="track-rows">${rows}</div></div></div>`;
}

