// Two independent queues, each backed by its own BigQuery table so the history of new-app
// assessments and seat requests stays separate. The UI merges them into one list and tells
// them apart by `kind`.
let REQUESTS=[], LICENSES=[], requestsError='';
// requestsLoading holds the in-flight fetch so overlapping triggers (focus, button, boot)
// share one round trip instead of racing; requestsLoadedAt stamps the last good load.
let requestsLoading=null, requestsLoadedAt=0;
// Bumped by mergeRequest() every time a write lands a record into REQUESTS/LICENSES. loadRequests()
// samples it before fetching and discards its snapshot if it changed — see the comment there.
let requestsMutation=0;
// Submission time is the queue order. Reviewing or editing an older item changes Last Updated but
// must never move it ahead of a request that was actually sent later. Legacy rows without a
// Submitted At value use Last Updated only as a fallback.
const requestSentAt=r=>r.submittedAt||r.updatedAt||'';
const allRequests=()=>[...REQUESTS,...LICENSES]
  .sort((a,b)=>{
    const bySentTime=String(requestSentAt(b)).localeCompare(String(requestSentAt(a)));
    return bySentTime||String(b._id||'').localeCompare(String(a._id||''));
  });

// Deep link into My Requests: /my-requests?open=<id>&kind=<app|license> jumps straight to that
// record instead of leaving the person to find it in their list. `kind` decides which queue is
// searched, so it must be present and valid — an id alone could match the wrong table. Read once
// at load; a bad or foreign id just fails to match and the list renders as normal.
let pendingDeepLink=(()=>{
  const p=new URLSearchParams(location.search);
  const id=p.get('open'), kind=p.get('kind');
  // A missing kind is treated as 'app': that is what the older links omitted, and new-app requests
  // were the only queue at the time they were sent.
  if(!id) return null;
  return (!kind||kind==='app')?{id,kind:'app'}:kind==='license'?{id,kind:'license'}:null;
})();
// A link back to a clean form, preselecting an app. Preserve it through Google sign-in, then
// consume it once the directory has loaded so the canonical approved-app picker can preselect it
// safely.
let pendingNewLicenseApp=(()=>{
  const value=new URLSearchParams(location.search).get('new-license');
  return value?String(value).trim():null;
})();
function tryOpenNewLicenseForm(){
  if(!pendingNewLicenseApp||!APPS.length) return;
  const wanted=pendingNewLicenseApp;
  pendingNewLicenseApp=null;
  const app=approvedAppNames().find(name=>name.toLowerCase()===wanted.toLowerCase())||'';
  history.replaceState({view:'home'},'',location.pathname);
  openLicenseForm(app);
}
function tryOpenDeepLink(){
  if(!pendingDeepLink) return;
  const rec=findRequest(pendingDeepLink.kind,pendingDeepLink.id);
  if(!rec) return;   // queue hasn't finished loading yet — try again once it has
  pendingDeepLink=null;
  history.replaceState({view:'my-requests'},'',location.pathname);   // drop ?open= so refresh/back don't reopen it
  openRequestDetail(rec);
}

const numOr0=v=>{const n=Number(v);return Number.isFinite(n)?n:0;};
const parseMoney=v=>numOr0(String(v==null?'':v).replace(/[$,\s]/g,''));
const fmtMoney=n=>'$'+numOr0(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
function fmtDate(v){const d=v?new Date(v):null;return d&&!isNaN(d)?d.toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'}):'';}
const myEmail=()=>String(ME.email||'').toLowerCase();

function jiraTicketFromNotes(notes){
  const match=/Jira ticket:\s*(https?:\/\/[^\s<>"']+|[A-Z][A-Z0-9_]+-\d+)/i.exec(String(notes||''));
  if(!match) return {url:'',key:''};
  const value=match[1].replace(/[),.;]+$/,'');
  const key=(value.match(/([A-Z][A-Z0-9_]+-\d+)(?:\/?$|[^A-Z0-9_])/i)||[])[1]||(/^([A-Z][A-Z0-9_]+-\d+)$/i.exec(value)||[])[1]||'';
  return {url:/^https?:\/\//i.test(value)?value:'',key:key.toUpperCase()};
}

function normalizeRequest(f,id){
  const costs=numOr0(f['License Cost'])+numOr0(f['Implementation Cost'])+numOr0(f['Support Cost']);
  const jiraTicket=jiraTicketFromNotes(f['Admin Notes']);
  return {_id:id, kind:'app', title:f['Vendor Name']||'',
    status:sel(f['Status'])||'Pending',
    requestor:String(f['Requestor Email']||'').toLowerCase(), fullName:f['Full Name']||'',
    entity:f['Entity']||'', department:f['Department']||'', manager:f['Manager']||'',
    vendorName:f['Vendor Name']||'', vendorWebsite:f['Vendor Website']||'',
    businessPurpose:f['Business Purpose']||'', toolOwner:f['Tool Owner']||'', vendorRep:f['Vendor Account Rep']||'',
    dataTypes:multi(f['Data Types']), accessScope:multi(f['Access Scope']), accessScopeOther:f['Access Scope Other']||'',
    oktaSignIn:sel(f['Okta Sign-In']), aiAutomation:sel(f['AI Automation']), aiAutomationOther:f['AI Automation Other']||'',
    aiSystems:multi(f['AI Systems']), aiSystemsOther:f['AI Systems Other']||'',
    licenseCost:numOr0(f['License Cost']), implementationCost:numOr0(f['Implementation Cost']),
    supportCost:numOr0(f['Support Cost']),
    totalCost:f['Total Cost']!=null?numOr0(f['Total Cost']):costs,   // fall back if the formula field is missing
    appealReason:f['Appeal Reason']||'', rejectionReason:f['Rejection Reason']||'',
    adminNotes:f['Admin Notes']||'', reviewedBy:f['Reviewed By']||'', reviewedAt:f['Reviewed At']||'',
    submissionCount:numOr0(f['Submission Count'])||1,
    linkedApp:f['Linked App']||'',
    // A /vsaq Slack request's ticket is linked by POST /api/requests/ticket into Ticket Key/URL; older
    // rows carry it as a "Jira ticket:" line in Admin Notes instead.
    jiraTicketUrl:f['Ticket URL']||jiraTicket.url, jiraTicketKey:f['Ticket Key']||jiraTicket.key,
    // Request tracking (SEC → PSA → IO + ETA). The server withholds these from requestors until
    // released, so on the end-user side they are simply empty.
    psaTicketKey:f['PSA Ticket Key']||'', psaTicketUrl:f['PSA Ticket URL']||'',
    ioTicketKey:f['IO Ticket Key']||'', ioTicketUrl:f['IO Ticket URL']||'',
    eta:String(sel(f['ETA'])||'').slice(0,10),
    trackingUpdatedAt:f['Requestor Update At']||'', trackingSeenAt:f['Requestor Seen At']||'',
    submittedAt:f['Submitted At']||'', updatedAt:f['Last Updated']||''};
}

// A seat request on an app the directory already carries. Far shorter than normalizeRequest above,
// because the app was assessed on the way into the directory — there is no security profile or cost
// breakdown to carry, only who the seat is for and who signs off.
function normalizeLicense(f,id){
  return {_id:id, kind:'license', title:f['Requested App']||'License request',
    status:sel(f['Status'])||'Pending',
    requestor:String(f['Requestor Email']||'').toLowerCase(),
    requestedApp:f['Requested App']||'', oktaFullName:f['Okta Full Name']||'', oktaEmail:f['Okta Email']||'',
    entity:sel(f['Entity']), managerName:f['Manager Name']||'', managerEmail:f['Manager Email']||'',
    managerApprovalStatus:sel(f['Manager Approval Status'])||'',
    managerDecisionBy:f['Manager Decision By']||'', managerDecisionAt:f['Manager Decision At']||'',
    managerRejectionReason:f['Manager Rejection Reason']||'',
    businessReason:f['Business Reason']||'', additionalNotes:f['Additional Notes']||'',
    policyAcknowledged:f['Policy Acknowledged']===true,
    appealReason:f['Appeal Reason']||'', rejectionReason:f['Rejection Reason']||'',
    adminNotes:f['Admin Notes']||'', reviewedBy:f['Reviewed By']||'', reviewedAt:f['Reviewed At']||'',
    ticketKey:f['Ticket Key']||'', ticketUrl:f['Ticket URL']||'',
    // Request tracking: a license request's ticket is its IO ticket; ETA as on new-app requests.
    eta:String(sel(f['ETA'])||'').slice(0,10),
    trackingUpdatedAt:f['Requestor Update At']||'', trackingSeenAt:f['Requestor Seen At']||'',
    submissionCount:numOr0(f['Submission Count'])||1,
    submittedAt:f['Submitted At']||'', updatedAt:f['Last Updated']||''};
}

