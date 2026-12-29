// ---- Activity log ----------------------------------------------------------
// Every administrative action, appended, newest first: directory adds, edits and deletes, plus
// Jira-driven approvals recorded when a helpdesk ticket resolves. It exists because every
// BigQuery write goes through one shared service-account identity, so there's no built-in history
// that can say which person made a change.
let ACTIVITY=[], activityError='', activityMissing=false, activityLoaded=false, actQ='', actFilter='all';
// Date range as YYYY-MM-DD from the From/To inputs, both inclusive; '' leaves that end open.
let actFrom='', actTo='';
// {project, dataset, table} from /api/activity — where the log is stored, for the BigQuery link.
let ACTIVITY_STORAGE=null;
// Deep link to the table in the BigQuery console (the ws= form opens the table's schema/preview
// directly rather than the project landing page). Null until the project is known.
function activityStorageUrl(){
  const st=ACTIVITY_STORAGE; if(!st||!st.project||!st.dataset||!st.table) return null;
  const p=encodeURIComponent(st.project);
  return `https://console.cloud.google.com/bigquery?project=${p}&ws=!1m5!1m4!4m3!1s${p}!2s${encodeURIComponent(st.dataset)}!3s${encodeURIComponent(st.table)}`;
}

// Filter groups, not raw actions: an admin looking for "who deleted something" doesn't want
// to also pick "App edited" out of a list of seven.
const ACT_FILTERS=[
  ['all','All',()=>true],
  ['decisions','Decisions',a=>a.action==='Approved'||a.action==='Rejected'],
  ['directory','Directory',a=>a.area==='Directory'],
  ['deletes','Deletes',a=>a.action.includes('deleted')],
  ['entities','Entities',a=>a.area==='Entities'],
  ['categories','Categories',a=>a.area==='Categories'],
  ['folders','Folders',a=>a.area==='Folders']
];
const actFilterFn=key=>(ACT_FILTERS.find(f=>f[0]===key)||ACT_FILTERS[0])[2];
// The row's day in the viewer's own time zone, so "To Oct 27" includes everything they'd call
// Oct 27 rather than cutting off at UTC midnight. Rows with no usable time only show unfiltered.
const actDay=a=>{
  const d=new Date(a.at); if(!a.at||isNaN(d)) return '';
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
};
const actInRange=a=>{
  if(!actFrom&&!actTo) return true;
  const day=actDay(a); if(!day) return false;
  return (!actFrom||day>=actFrom)&&(!actTo||day<=actTo);
};

async function openActivity(){
  if(!activityLoaded) await loadActivity();
  renderActivity();
}
async function loadActivity(){
  try{
    const r=await fetch(apiUrl('/api/activity'),{headers:{'Content-Type':'application/json',...devHeaders()}});
    const body=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(body.error||`request failed (${r.status})`);
    ACTIVITY=(body.records||[]).map(rec=>{
      const f=rec.fields||{};
      const parsed=splitActivityDetails(f['Details']||'',f['Reason for Action']||'');
      return {id:rec.id,at:f['Logged At']||'',action:f['Action']||'',area:f['Area']||'',
        item:f['Item']||'',recordId:f['Record ID']||'',requestor:f['Requestor']||'',
        actor:f['Actor Name']||'',actorEmail:f['Actor Email']||'',
        details:parsed.details,reason:parsed.reason,thread:f['Email Thread']||'',
        ticket:f['Ticket Key']||'',ticketUrl:f['Ticket URL']||''};
    });
    activityMissing=!!body.missing; activityError=''; ACTIVITY_STORAGE=body.storage||null;
  }catch(e){ activityError=e.message||String(e); ACTIVITY=[]; }
  activityLoaded=true;
}

// Historical rows used two conventions for a reason: decisions wrote a `Reason:` line, while the
// spreadsheet cleanup appended ` · Excluded per …` to the final record-detail line. Normalize both
// without rewriting history; future logActivity() calls use the Reason prefix consistently.
function splitActivityDetails(raw,explicitReason){
  let details=String(raw||'').trim(), reason=String(explicitReason||'').trim();
  if(!reason){
    const lines=details.split('\n'), reasonAt=lines.findIndex(line=>/^Reason:\s*/i.test(line));
    if(reasonAt>=0){
      reason=lines[reasonAt].replace(/^Reason:\s*/i,'').trim();
      lines.splice(reasonAt,1); details=lines.join('\n').trim();
    }else{
      const marker=' · Excluded per ', at=details.lastIndexOf(marker);
      if(at>=0){reason=`Excluded per ${details.slice(at+marker.length).trim()}`;details=details.slice(0,at).trim();}
    }
  }
  return {details,reason};
}

const actWhen=iso=>{
  if(!iso) return '—';
  const d=new Date(iso); if(isNaN(d)) return esc(iso);
  return d.toLocaleString([], {year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
};
// Approvals read green, anything destructive reads red, routine changes stay neutral — the
// colour carries the "should I look at this" signal so the eye can skip the rest.
const actTone=a=>(a.action==='Approved'||a.action==='Manager approved')?'yes'
  :(a.action==='Rejected'||a.action==='Manager rejected'||a.action.includes('deleted'))?'no':'pending';

// Activity rows intentionally snapshot the requestor's email, while the request tables carry the
// corresponding human name. Resolve the name at display time so historical audit rows improve too
// and the append-only log does not need rewriting. A license may be filed for somebody else, so its
// Okta name is only the requestor's name when the two email addresses actually match.
function activityRequestorName(a){
  const email=String(a&&a.requestor||'').trim().toLowerCase();
  if(!email) return '';
  if(email===myEmail()&&ME.name) return String(ME.name).trim();
  const requests=allRequests();
  const direct=requests.find(r=>r._id===a.recordId);
  const nameFrom=r=>{
    if(!r||r.requestor!==email) return '';
    if(r.kind==='app') return String(r.fullName||'').trim();
    return String(r.oktaEmail||'').toLowerCase()===email?String(r.oktaFullName||'').trim():'';
  };
  return nameFrom(direct)||requests.map(nameFrom).find(Boolean)||'';
}
// Rows logged by the Jira resolution webhook name the actor and detail line after the ticket
// (e.g. "Jira IO-73888" / "Resolved in IO-73888") as plain text. When the server has resolved a
// browse URL for that ticket, turn the ticket key itself into the link rather than adding a
// separate "Open ticket" affordance next to it.
function linkifyTicket(text,ticket,url){
  const escaped=esc(text);
  if(!ticket||!safeHref(url)) return escaped;
  const escTicket=esc(ticket);
  return escaped.split(escTicket).join(`<a href="${esc(safeHref(url))}" target="_blank" rel="noopener">${escTicket}</a>`);
}
function activityRequestorHtml(a){
  const email=String(a&&a.requestor||'').trim(), name=activityRequestorName(a);
  if(!email) return '&mdash;';
  // Literal angle brackets are escaped so the browser shows "Name <email>" instead of treating
  // the address as an HTML tag.
  return name?`${esc(name)} &lt;${esc(email)}&gt;`:esc(email);
}

function renderActivity(){
  const v=$('#activityView'); if(!v) return;
  const q=actQ.trim().toLowerCase();
  const dated=ACTIVITY.filter(actInRange);
  const shown=dated.filter(actFilterFn(actFilter))
    .filter(a=>!q||[a.item,activityRequestorName(a),a.requestor,a.actor,a.actorEmail,a.action,a.area,a.reason,a.details].join(' ').toLowerCase().includes(q));

  const head=`<div class="view-head">
      <div><button class="btn ghost back-link" id="actBack">&larr; Back to dashboard</button>
        <h2>Activity log</h2>
        <div class="sub">Every approval, rejection and directory change, appended as it happened. Read-only.</div></div>
      <div class="head-actions">${activityStorageUrl()?`<a class="btn ghost" href="${esc(activityStorageUrl())}" target="_blank" rel="noopener noreferrer" title="${esc(`Stored in BigQuery: ${ACTIVITY_STORAGE.project}.${ACTIVITY_STORAGE.dataset}.${ACTIVITY_STORAGE.table}`)}">Open in BigQuery&nbsp;&#8599;</a>`:''}<button class="btn ghost" id="actGoSnapshots">Request snapshot</button><button class="btn ghost" id="actRefresh">Refresh</button></div></div>`;

  const controls=`<div class="queue-controls">
      <details class="fold-menu act-filter"><summary class="btn ghost"><svg class="act-filter-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 5h18M6 12h12M10 19h4"/></svg>Filter${actFilter!=='all'?`: <span class="act-filter-current">${esc((ACT_FILTERS.find(f=>f[0]===actFilter)||[])[1]||'')}</span>`:''}</summary>
        <div class="fold-menu-list" role="menu">${ACT_FILTERS.map(([k,label,fn])=>
          `<button type="button" role="menuitemradio" aria-checked="${actFilter===k}" data-act-type="${k}" class="${actFilter===k?'on':''}"><span>${label}</span><span class="tab-n">${dated.filter(fn).length}</span></button>`
        ).join('')}</div></details>
      <div class="act-dates">
        <label><span>From</span><input type="date" id="actFrom" value="${esc(actFrom)}" max="${esc(actTo)}"></label>
        <label><span>To</span><input type="date" id="actTo" value="${esc(actTo)}" min="${esc(actFrom)}"></label>
        ${actFrom||actTo?'<button type="button" class="btn mini ghost" id="actDatesClear">Clear dates</button>':''}
      </div>
      <label class="queue-status"><span>Search</span>
        <input type="search" id="actSearch" placeholder="app, person, action…" value="${esc(actQ)}"></label>
    </div>`;

  // A brand-new install has no table yet, which is a setup step rather than a failure — say
  // which table to make instead of showing the generic "couldn't load" wall.
  const body=activityError
    ? `<div class="empty" style="padding:48px 20px"><h2>Couldn&rsquo;t load the log</h2><p>${esc(activityError)}</p></div>`
    : activityMissing
    ? `<div class="empty" style="padding:48px 20px"><h2>No log table yet</h2>
        <p>Create the <strong>activity_log</strong> table in BigQuery (see bigquery/schema.sql) &mdash; or check
        the service account can see it, since a missing table and a permissions problem are reported
        the same way. Actions will start appearing here once it exists. Nothing is lost in the
        meantime: everything still works, it just isn&rsquo;t being recorded.</p></div>`
    : !shown.length
    ? `<div class="empty" style="padding:48px 20px">${ACTIVITY.length?'Nothing matches that filter.':'No activity recorded yet.'}</div>`
    : `<div class="act-table" role="table">
        <div class="act-row act-head" role="row">
          <span>Item</span><span>Action</span><span>When</span><span>By</span><span>Requested by</span>
        </div>
        ${shown.map(a=>`<div class="act-row" role="row">
          <span><strong>${esc(a.item||'—')}</strong><span class="act-sub">${esc(a.area||'')}</span></span>
          <span><span class="appr ${actTone(a)}">${esc(a.action||'—')}</span></span>
          <span class="act-when">${esc(actWhen(a.at))}</span>
          <span>${linkifyTicket(a.actor||a.actorEmail||'—',a.ticket,a.ticketUrl)}${a.actor&&a.actorEmail?`<span class="act-sub">${esc(a.actorEmail)}</span>`:''}</span>
          <span>${activityRequestorHtml(a)}${
            // Ticket link first and preferred: any admin with Jira access can open it. "Email
            // thread" only resolves for whoever is looking from the specific mailbox the email
            // actually landed in (the requestor's own, or the shared helpdesk inbox) — worth
            // less to a random admin, so it's the fallback, labeled with what it needs.
            a.ticket&&safeHref(a.ticketUrl)?`<span class="act-sub act-links"><a href="${esc(safeHref(a.ticketUrl))}" target="_blank" rel="noopener">Ticket ${esc(a.ticket)}</a></span>`
            :safeHref(a.thread)?`<span class="act-sub act-links"><a href="${esc(safeHref(a.thread))}" target="_blank" rel="noopener">Email thread (helpdesk inbox)</a></span>`
            :''
          }</span>
          ${a.reason?`<span class="act-reason"><span class="act-reason-label">Reason for action</span><span>${esc(a.reason)}</span></span>`:''}
          ${a.details?`<span class="act-detail">${linkifyTicket(a.details,a.ticket,a.ticketUrl)}</span>`:''}
        </div>`).join('')}
      </div>`;

  v.innerHTML=head+controls+body;
  $('#actBack').onclick=()=>navigateTo('dashboard');
  $('#actGoSnapshots').onclick=()=>openSnapKind('actions');
  $('#actRefresh').onclick=async()=>{ activityLoaded=false; await loadActivity(); renderActivity(); };
  v.querySelectorAll('[data-act-type]').forEach(b=>b.onclick=()=>{actFilter=b.dataset.actType;renderActivity();});
  $('#actFrom').onchange=e=>{ actFrom=e.target.value; renderActivity(); };
  $('#actTo').onchange=e=>{ actTo=e.target.value; renderActivity(); };
  const clr=$('#actDatesClear'); if(clr) clr.onclick=()=>{ actFrom=actTo=''; renderActivity(); };
  const s=$('#actSearch');
  if(s) s.oninput=()=>{ actQ=s.value; renderActivity();
    const el=$('#actSearch'); if(el){ el.focus(); el.setSelectionRange(el.value.length,el.value.length); } };
}

