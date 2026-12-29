// ---- Requests API ----------------------------------------------------------
// Both queues expose the same GET / POST / PATCH shape, so one client serves both; `kind`
// picks the endpoint.
const wfBase=kind=>kind==='license'?'/api/licenses':'/api/requests';
async function wfApi(kind,path,opts){
  const r=await fetch(apiUrl(wfBase(kind)+path),
    {...opts,headers:{'Content-Type':'application/json',...devHeaders()}});
  const body=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(body.error||`request failed (${r.status})`);
  return body;
}
const postRequest=(kind,payload)=>wfApi(kind,'',{method:'POST',body:JSON.stringify(payload)});
const patchRequest=(kind,id,payload)=>wfApi(kind,'/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify(payload)});

// Deliberately not `async`: an async function wraps its return value in a new promise, so
// callers would each get a different one and the single-flight guarantee would be invisible.
// Returning the shared promise itself lets every caller await the same round trip.
function loadRequests(){
  if(requestsLoading) return requestsLoading;   // one flight at a time; callers can await it
  const load=async(kind,normalize)=>{
    const body=await wfApi(kind,'',{});
    return (body.records||[]).map(rec=>normalize(rec.fields||{},rec.id));
  };
  // The single-flight lock above only stops two GETs overlapping. It does nothing about a GET
  // overlapping a POST/PATCH, whose response mergeRequest() writes straight into these arrays —
  // and this fetch's snapshot predates that write. Assigning it would silently delete the row the
  // person just filed, seconds after we told them it was submitted. So: if anything merged while
  // we were in flight, throw this snapshot away and let the next refresh reconcile.
  const mutationAtStart=requestsMutation;
  requestsLoading=(async()=>{
    let applied=false;
    try{
      const [apps,seats]=await Promise.allSettled([load('app',normalizeRequest),load('license',normalizeLicense)]);
      const supersededByWrite=requestsMutation!==mutationAtStart;
      // Leave whatever was last loaded on screen when a half fails, and say why it is stale.
      // Blanking a list would make a transient failure look like "you have no requests".
      if(!supersededByWrite){
        if(apps.status==='fulfilled') REQUESTS=apps.value;
        if(seats.status==='fulfilled') LICENSES=seats.value;
        applied=true;
      }
      // Only surface an error if BOTH queues failed — one working half is still worth showing.
      const errs=[apps,seats].filter(r=>r.status==='rejected').map(r=>r.reason&&r.reason.message||String(r.reason));
      if(!supersededByWrite) requestsError=errs.length===2?errs[0]:'';
      // Only bank the timestamp when the snapshot was actually used, so a discarded one doesn't
      // suppress the next focus refresh for the full floor.
      if(!errs.length&&applied) requestsLoadedAt=Date.now();
      if(seats.status==='fulfilled'&&applied) checkUnlinkedLicenses();
    } finally {
      requestsLoading=null;
      refreshRequestViews();
    }
  })();
  return requestsLoading;
}

// The queue is a snapshot of whatever the server had when this tab last asked, and a
// teammate's submission arrives without telling us. Refetch when the tab comes back to the
// foreground — that's when someone is about to read it — rather than polling all day for
// a queue that sees a handful of rows a month. The floor keeps tab-flicking from firing a
// pair of API calls per switch.
const FOCUS_REFRESH_FLOOR_MS=15000;
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState!=='visible') return;
  if(ME.role==='blocked'||ME.role==='anonymous') return;
  if(Date.now()-requestsLoadedAt < FOCUS_REFRESH_FLOOR_MS) return;
  loadRequests();
});
// Fold a server response back into local state so the list and badges stay in step
// without a full reload.
function mergeRequest(kind,body){
  if(!body||!body.record) return null;
  // Getting a record back proves the endpoint is healthy, so retire any earlier load
  // failure — otherwise the list keeps showing a stale error over live data.
  requestsError='';
  const next=kind==='license'
    ? normalizeLicense(body.record.fields||{},body.record.id)
    : normalizeRequest(body.record.fields||{},body.record.id);
  const store=kind==='license'?LICENSES:REQUESTS;
  const i=store.findIndex(r=>r._id===next._id);
  if(i>=0) store[i]=next; else store.unshift(next);
  // Tell an in-flight loadRequests() that these arrays moved under it, so its older snapshot
  // doesn't overwrite this record back out of existence. See loadRequests().
  requestsMutation++;
  refreshRequestViews();
  return next;
}
function refreshRequestViews(){
  renderRequestBadges();
  if(isRequestRoute(routeName())) renderRequests();
  // Requested-by names in the activity log are resolved from these request records. If the
  // activity page won the startup race, redraw it now that the names are available.
  else if(routeName()==='activity'&&activityLoaded) renderActivity();
  else if(routeName()==='pending') renderPendingAdmin();
  else if(routeName()==='requests') renderAdminRequests();
  // The dashboard's "Pending requests" card counts the same data, so keep it in step.
  else if($('#dashboard').style.display!=='none'&&APPS.length) renderDashboard();
  tryOpenDeepLink();   // no-op once already opened, or if this account can't see the record
}

