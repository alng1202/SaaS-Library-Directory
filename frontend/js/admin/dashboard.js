// New-app requests that the (now archived) archive/new-app-psa-import/ created when an approved VSAQ ticket resolved in
// Jira, still waiting for an admin to add them to the catalog. The import stamps this exact opening
// line into Admin Notes, which is the only thing telling them apart from a /vsaq Slack request.
const VSAQ_IMPORT_NOTE=/^Imported automatically from /;
// An admin's Approve/Unapprove keeps it here until the app is actually added (Linked App), so an
// Add app closed half-done is picked back up from this list rather than lost.
const pendingVsaqImports=()=>REQUESTS.filter(r=>r.kind==='app'&&['Pending','Approved','Rejected'].includes(r.status)
  &&!r.linkedApp&&VSAQ_IMPORT_NOTE.test(r.adminNotes));
function renderDashboard(){
  const d=$('#dashboard'); if(!d) return;
  const n=APPS.length, cnt=p=>APPS.filter(p).length;
  const inOkta=cnt(a=>oktaClass(a.okta)==='yes');
  const appr=cnt(a=>approvalState(a.approved)==='yes');
  const notAppr=cnt(a=>approvalState(a.approved)==='no');
  const stale=cnt(a=>isStale(a));
  const expired=cnt(contractExpired);   // the dashboard is admin-only, so contract data is always present
  const manualPricing=cnt(needsManualPricing);
  const active=dashboardFilterState();
  // `share` is the card's value as a fraction of the catalog, drawn as a hairline meter under the
  // number. Passed explicitly rather than derived from `value`, because not every card is a slice
  // of the app list — the two request queues count a different population, so they get no meter.
  const card=(id,value,label,{warn=false,attention=false,share=null}={})=>{
    const cls=['stat',warn?'warn':'',attention?'attention':'',active===id?'on':'',share===null?'':'meter']
      .filter(Boolean).join(' ');
    const pct=share===null?'':` style="--pct:${n?Math.max(0,Math.min(1,share)).toFixed(4):0}"`;
    return `<button type="button" class="${cls}"${pct} data-dash-filter="${id}"><div class="num">${value}</div><div class="lbl">${label}</div></button>`;
  };
  const subtitle=`${n} app${n===1?'':'s'} in the catalog`;
  d.innerHTML=`
    <div class="dash-art" aria-hidden="true"></div>
    <div class="dash-head">
      <div class="dash-title">
        <span class="dash-mark" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>
          </svg>
        </span>
        <div><h2>Admin Dashboard</h2><div class="dash-sub">${subtitle}</div></div>
      </div>
    </div>
    <div class="stat-groups">
      <div class="stat-col" style="--cards:3">
        <div class="stat-cap">Catalog</div>
        <div class="stat-group">${card('all',n,'Total apps')}${card('approved',appr,'Approved',{share:appr/n})}${card('not-approved',notAppr,'Not approved',{share:notAppr/n})}</div>
      </div>
      <div class="stat-col" style="--cards:3">
        <div class="stat-cap">Needs action</div>
        <div class="stat-group">${card('stale',stale,'Stale InfoSec review',{warn:stale>0,share:stale/n})}${card('contract-expired',expired,'Contract expired',{warn:expired>0})}${card('manual-pricing',manualPricing,'Needs manual pricing',{warn:manualPricing>0})}</div>
      </div>
      <div class="stat-col" style="--cards:2">
        <div class="stat-cap">Okta coverage</div>
        <div class="stat-group">${card('in-okta',inOkta,'In Okta',{share:inOkta/n})}${card('not-in-okta',n-inOkta,'Not in Okta',{share:(n-inOkta)/n})}</div>
      </div>
    </div>`;
  d.querySelectorAll('[data-dash-filter]').forEach(button=>{
    button.onclick=()=>applyDashboardFilter(button.dataset.dashFilter);
  });
}
