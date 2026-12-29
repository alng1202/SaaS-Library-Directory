// ---- Finding the ticket Helpdesk files ----------------------------------------
// After a handoff, Helpdesk bot files the ticket in the IO service desk, and a Jira Automation rule
// posts every new IO ticket to /api/licenses/ticket, which links it to the request by the
// requestor's email and the app it names. This side only waits for that link: it asks the server
// for the record (PATCH {action:'ticket-status'}) while the page is open — often at first, while
// they're still talking to Helpdesk, then less often. A request filed in an earlier visit gets one
// check per page load instead (checkUnlinkedLicenses).
const TICKET_POLL_SCHEDULE_MS=[20e3,20e3,30e3,30e3,30e3,60e3,60e3,60e3,60e3,120e3,120e3,300e3,300e3];
const ticketWatches=new Map();   // record id -> true while a watch is running
function watchForTicket(id,{onLinked}={}){
  if(!id||ticketWatches.has(id)) return;
  ticketWatches.set(id,true);
  let step=0;
  const tick=async()=>{
    let body=null;
    try{ body=await patchRequest('license',id,{action:'ticket-status'}); }catch(e){ /* try again next tick */ }
    if(body&&body.found&&body.record){
      const linked=mergeRequest('license',body);
      ticketWatches.delete(id);
      if(linked&&onLinked) onLinked(linked);
      return;
    }
    if((body&&body.stop)||step>=TICKET_POLL_SCHEDULE_MS.length){ ticketWatches.delete(id); return; }
    setTimeout(tick,TICKET_POLL_SCHEDULE_MS[step++]);
  };
  setTimeout(tick,TICKET_POLL_SCHEDULE_MS[step++]);
}
// One look per page load for this person's recent handoffs that still have no ticket.
let unlinkedChecked=false;
function checkUnlinkedLicenses(){
  if(unlinkedChecked) return;
  unlinkedChecked=true;
  const recent=Date.now()-3*24*60*60e3;
  LICENSES.filter(r=>r.requestor===myEmail()&&!r.ticketKey&&r.requestedApp&&r.status==='Pending'
      &&Date.parse(r.submittedAt||'')>recent)
    .forEach(r=>patchRequest('license',r._id,{action:'ticket-status'})
      .then(body=>{ if(body&&body.found) mergeRequest('license',body); }).catch(()=>{}));
}
// Official Northwind policy, shown as a timeline and acknowledged before a seat request can be
// submitted. The acknowledgement is re-checked server-side in licenses-core, so this is not the
// only gate. Keep this wording aligned with the per-app field.
const LICENSE_RECLAMATION_POLICY=`60 days inactive
The license is flagged for review. You and/or your manager will be notified by email and Slack.

90 days inactive
IT performs a final utilization scan. If the license is still inactive and there is no documented business need, IT may reclaim it.

Before reclamation
Account data will be preserved, archived, or transferred to your manager or designated business owner, as appropriate.`;

