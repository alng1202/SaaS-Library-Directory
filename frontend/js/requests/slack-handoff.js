// ============================================================================
// SOFTWARE REQUESTS (VSAQ)
// A new-app request STARTS IN SLACK. `/vsaq` runs the security assessment end to end and this
// site owns none of it — openSlackVsaqHandoff() below is the whole of our involvement in
// starting one.
//
// There is no on-site approve/reject workflow: the outcome of a request is decided and
// communicated entirely through the helpdesk/Jira ticket thread. My Requests (/api/requests,
// read-only from here) shows a signed-in person their own past requests and each one's linked
// ticket, nothing more.
// ============================================================================

// ── The Slack handoff ────────────────────────────────────────────────────────
// Both IDs are public — they identify a workspace and an app, they authorize nothing, and
// they are safe in client-side source. Fill them in or the button degrades (see slackVsaqUrl).
//
//   SLACK_TEAM_ID     Slack → workspace name → About this workspace. Starts with T.
//                     Without it, someone signed in to several workspaces can land in the
//                     wrong one — where /vsaq is not installed and simply does not exist.
//   SLACK_VSAQ_APP_ID The app that owns /vsaq, from whoever built it: api.slack.com/apps →
//                     the app → Basic Information → App ID. Starts with A.
//
// There is deliberately no attempt to RUN the command from here: no Slack URL scheme executes
// a slash command or prefills the composer. A link can only open a conversation, which is why
// this screen puts as much weight on showing `/vsaq` as on the button itself.
// Demo: no Slack workspace is connected. Fill these in to send people to your own Slack apps.
const SLACK_TEAM_ID='';
const SLACK_VSAQ_APP_ID='';
const SLACK_HELPDESK_APP_ID='';

// Opens each viewer's own DM with the security bot in their own workspace.
function slackVsaqUrl(email=ME.email,entity){
  const ws=slackWorkspaceFor(email,entity);
  const p=new URLSearchParams();
  if(SLACK_VSAQ_APP_ID) p.set('app',SLACK_VSAQ_APP_ID);
  if(ws.team) p.set('team',ws.team);
  return [...p].length?`https://slack.com/app_redirect?${p}`:'https://slack.com';
}
// Which Slack workspace (and which helpdesk app inside it) a person is sent to, keyed by the
// domain of their sign-in email.   'example.org': {team:'T…', helpdeskApp:'A…'},
const SLACK_WORKSPACES_BY_DOMAIN={};
// Each entity's own Slack workspace, keyed by entity name:   'Contoso Labs': 'T…',
const SLACK_TEAM_BY_ENTITY={};
// Case-insensitive, so a rename that only changes capitalization doesn't silently drop the match.
const SLACK_TEAM_BY_ENTITY_LC=Object.fromEntries(
  Object.entries(SLACK_TEAM_BY_ENTITY).map(([k,v])=>[k.trim().toLowerCase(),v]));
// The entity the requester picked wins; without one (the plain Helpdesk screen has no entity picker),
// their sign-in email's domain decides; failing both, Northwind's.
function slackWorkspaceFor(email,entity){
  const domain=String(email||'').toLowerCase().split('@')[1]||'';
  const ws=SLACK_WORKSPACES_BY_DOMAIN[domain]||{team:SLACK_TEAM_ID, helpdeskApp:SLACK_HELPDESK_APP_ID};
  const team=SLACK_TEAM_BY_ENTITY_LC[String(entity||'').trim().toLowerCase()];
  return team?{team, helpdeskApp:SLACK_HELPDESK_APP_ID}:ws;
}
function slackHelpdeskUrl(email=ME.email,entity){
  const ws=slackWorkspaceFor(email,entity);
  const p=new URLSearchParams();
  if(ws.helpdeskApp) p.set('app',ws.helpdeskApp);
  if(ws.team) p.set('team',ws.team);
  return [...p].length?`https://slack.com/app_redirect?${p}`:'https://slack.com';
}

/**
 * Hands a new-app request over to Slack. This replaces opening the questionnaire — the
 * assessment is run by /vsaq now, and nothing this site does contributes to it. The screen just
 * says where to go and what to type; opening SecBot files the My Requests entry, once.
 */
function openSlackVsaqHandoff(){
  const m=$('#modal'); m.className='modal';
  // Demo: no Slack to hand off to, so the request is filled in here and goes straight to the
  // admin review queue (POST /api/requests with the full questionnaire).
  if(!SLACK_VSAQ_APP_ID){ openDemoAppRequestForm(m); return; }
  const secBot=`<a href="${esc(slackVsaqUrl())}" target="_blank" rel="noopener">SecBot</a>`;
  openSlackVsaqRedirect(m,secBot);
}

function openDemoAppRequestForm(m){
  const opt=list=>list.map(v=>`<option>${esc(v)}</option>`).join('');
  const entities=activeEntityNames().filter(e=>!/^all entities$/i.test(e));
  const field=(label,html)=>`<label style="display:block;margin:0 0 12px"><span class="field-note" style="display:block;margin-bottom:4px">${label}</span>${html}</label>`;
  m.innerHTML=`<div class="modal-head"><button class="close" id="x">&times;</button>
      <h2>Request a new app</h2></div>
    <div class="modal-body form-grid">
      <p class="field-note" style="margin-top:0">InfoSec reviews the app before it is added to the directory. You can follow the request on My requests.</p>
      ${field('App or vendor name',`<input id="dr_vendor" placeholder="e.g. Miro">`)}
      ${field('Vendor website',`<input id="dr_site" placeholder="miro.com">`)}
      ${field('What will you use it for?',`<textarea id="dr_purpose" rows="3"></textarea>`)}
      ${field('Entity',`<select id="dr_entity">${opt(entities)}</select>`)}
      ${field('Department',`<input id="dr_dept" placeholder="e.g. Product">`)}
      ${field('Most sensitive data it will hold',`<select id="dr_data">${opt(['Public','Internal','Confidential Sensitive','Confidential Restricted'])}</select>`)}
      ${field('Who will need access',`<select id="dr_scope">${opt(['Only me','My immediate team','My department','The entire organization/entity'])}</select>`)}
      ${field('Estimated yearly license cost (USD)',`<input id="dr_cost" type="number" min="0" placeholder="0">`)}
      <div class="form-err" id="dr_err" style="display:none;margin-top:10px"></div>
    </div>
    <div class="modal-foot">
      <div class="foot-left"><button class="btn ghost" id="dr_cancel">Cancel</button></div>
      <button class="btn" id="dr_submit">Submit request</button>
    </div>`;
  $('#overlay').classList.add('open');document.body.style.overflow='hidden';
  $('#x').onclick=requestCloseModal;$('#dr_cancel').onclick=requestCloseModal;
  $('#dr_submit').onclick=async e=>{
    const btn=e.currentTarget,err=$('#dr_err'),val=id=>$(id).value.trim();
    err.style.display='none';btn.disabled=true;btn.textContent='Submitting…';
    const me=ME.name||ME.email;
    try{
      const body=await postRequest('app',{
        fullName:me,entity:val('#dr_entity'),department:val('#dr_dept'),manager:'Jordan Lee (jordan.lee@northwind.example)',
        vendorName:val('#dr_vendor'),vendorWebsite:val('#dr_site'),businessPurpose:val('#dr_purpose'),toolOwner:me,
        dataTypes:[val('#dr_data')],accessScope:[val('#dr_scope')],oktaSignIn:'Not sure',aiAutomation:'No',aiSystems:[],
        licenseCost:val('#dr_cost')||0,implementationCost:0,supportCost:0
      });
      mergeRequest('app',body);
      requestCloseModal();
      navigateTo('my-requests');
    }catch(x){
      err.style.display='block';err.textContent=x.message||String(x);
      btn.disabled=false;btn.textContent='Submit request';
    }
  };
}

function openSlackVsaqRedirect(m,secBot){
  m.innerHTML=`<div class="modal-head"><button class="close" id="x">&times;</button>
      <h2>Request it via SecBot</h2></div>
    <div class="modal-body">
      <ol style="margin:0;padding-left:20px;line-height:1.8">
        <li>Open ${secBot} in Slack.</li>
        ${isAdminView()
          ? `<li>Type <code>/vsaq</code> + the app&rsquo;s domain, e.g.
              <pre style="margin:6px 0 0;padding:8px 12px;background:var(--chip);border:1px solid var(--line);border-radius:6px;line-height:1.4;font-size:13px;overflow-x:auto"><code>/vsaq adobe.com</code></pre></li>`
          : `<li>Type <code>/vsaq</code> + the app&rsquo;s domain, e.g. <code>/vsaq adobe.com</code></li>`}
      </ol>
      <p class="field-note" style="margin-top:12px">Or use the <a href="https://sites.google.com/northwind.example/software-request-form/home" target="_blank" rel="noopener">VSAQ Google form</a>. Infosec emails you the outcome.</p>
      <div class="form-err" id="vs_err" style="display:none;margin-top:10px"></div>
    </div>
    <div class="modal-foot">
      <div class="foot-left"><button class="btn ghost" id="vs_close">${isAdminView()?'Go back':'Close'}</button></div>
      <button class="btn" id="vs_open">Open SecBot</button>
    </div>`;
  $('#overlay').classList.add('open');document.body.style.overflow='hidden';
  $('#x').onclick=requestCloseModal;
  // Admin view: returns to the pre-check this screen is opened from, instead of closing.
  $('#vs_close').onclick=isAdminView()?openNewAppPrecheck:requestCloseModal;
  let filed=null;
  const file=()=>filed||(filed=postRequest('app',{handoff:true}).then(body=>{mergeRequest('app',body);return body;})
    .catch(e=>{ filed=null; throw e; }));
  $('#vs_open').onclick=async()=>{
    const err=$('#vs_err');
    err.style.display='none';
    const filing=file();
    window.open(slackVsaqUrl(),'_blank','noopener');
    try{ await filing; }catch(x){
      err.style.display='block';err.textContent=`Slack is open, but we couldn't log this request in My Requests: ${x.message||x}`;
    }
  };
}

/**
 * The license (seat) request screen. There is no form: a seat request is handed straight to Helpdesk
 * Helpdesk in Slack, the same way openSlackVsaqHandoff() hands a new-app request to /vsaq, and Helpdesk
 * collects who the seat is for, the reason and any approval in the conversation.
 *
 * It asks two things first: which app (the note names it, and it is what the ticket search matches
 * on) and which entity (each has its own Slack workspace, SLACK_TEAM_BY_ENTITY). Nothing is recorded
 * just by opening this. The My Requests entry is created when they click "Copy & open Slack" —
 * that's the moment they've actually asked — and from then on watchForTicket() waits for the ticket
 * Helpdesk files to be linked, so My Requests can show it. A second click reuses the same record.
 *
 * `preselectApp` is the app they came from, if any (an app's page, a ?new-license= link).
 */
function openHelpdeskHandoff(preselectApp){
  const apps=approvedAppNames();
  // The last entity picked is remembered for next time — a per-browser convenience only.
  let lastEntity='';
  try{ lastEntity=localStorage.getItem('appdir-helpdesk-entity')||''; }catch(e){}
  const helpdeskLink=`<a class="hh-link" href="${esc(slackHelpdeskUrl())}" target="_blank" rel="noopener">Helpdesk bot</a>`;
  // Preview only — the server compiles the real note (licenseHandoffPrompt in notify-core.js).
  const noteFor=app=>app?`I'd like to request a ${app} license.`:"I'd like to request a software license.";
  const m=$('#modal'); m.className='modal';
  m.innerHTML=`<div class="modal-head"><button class="close" id="x">&times;</button>
      <h2>Request a license</h2>
      <div class="v">Pick the app, then finish it with ${helpdeskLink} in Slack &mdash; paste the note below to start,
        and answer anything it asks the way you would with someone on IT.</div></div>
    <div class="modal-body">
      <div class="form-grid" style="margin-bottom:14px">
        <label>Which app do you need a license for?</label>
        <div class="combo"><input type="text" id="hh_app" placeholder="Type to search apps…"></div>
        <div class="field-note">App not listed? It hasn&rsquo;t been approved yet &mdash;
          <a href="javascript:void(0)" id="hh_newapp">start a new app request</a> instead.</div>
        <label>Your entity</label>
        <div class="combo"><input type="text" id="hh_entity" placeholder="Type to search entities…"></div>
        <div class="field-note">Helpdesk opens in your entity&rsquo;s Slack workspace.</div>
      </div>
      <div class="prompt-block" id="hh_prompt">${esc(noteFor(''))}</div>
      <div class="field-note" style="margin-top:10px">Paste it into a direct message with ${helpdeskLink} in Slack.</div>
      <div class="form-err" id="hh_err" style="display:none;margin-top:10px"></div>
      <div class="callout ok" id="hh_status" style="display:none;margin-top:12px"></div>
      <div class="callout note" style="margin-top:16px">
        <div class="callout-title">What happens next</div>
        <ul style="margin:4px 0 0;padding-left:18px">
          <li>Helpdesk asks who the seat is for and why, and may ask a quick follow-up to confirm something.</li>
          <li>Helpdesk files the ticket for you &mdash; nothing else to fill out.</li>
          <li>Some apps are granted right away; others go to your manager for approval first.</li>
          <li>Helpdesk messages you the result, and can walk you through setup once access is granted.</li>
        </ul>
        <p style="margin-top:10px">The request shows up in <b>My Requests</b> as soon as you open Slack. Once Helpdesk files the ticket, it&rsquo;s linked there automatically, so you can check its status.</p>
      </div>
    </div>
    <div class="modal-foot">
      <div class="foot-left"><button class="btn ghost" id="hh_close">Close</button></div>
      <button class="btn" id="hh_open">Copy &amp; open Slack</button>
    </div>`;
  $('#overlay').classList.add('open');document.body.style.overflow='hidden';

  const hideErr=()=>{ $('#hh_err').style.display='none'; };
  const appCombo=initCombobox('#hh_app',apps,app=>{ $('#hh_prompt').textContent=noteFor(app); hideErr(); });
  const helpdeskUrl=()=>slackHelpdeskUrl(ME.email,entityCombo.getValue());
  const syncLinks=()=>document.querySelectorAll('#modal .hh-link').forEach(a=>{a.href=helpdeskUrl();});
  const entityCombo=initCombobox('#hh_entity',activeEntityNames(),entity=>{
    syncLinks(); hideErr();
    try{ localStorage.setItem('appdir-helpdesk-entity',entity); }catch(e){}
  });
  if(preselectApp){ appCombo.setValue(preselectApp); $('#hh_prompt').textContent=noteFor(appCombo.getValue()); }
  if(lastEntity){ entityCombo.setValue(lastEntity); syncLinks(); }

  // The record is created on the first click and remembered, so clicking again (Slack didn't open,
  // the paste got lost) re-copies the same note instead of filing a duplicate request. The app is
  // locked from then on: changing it would leave the filed record naming the wrong app.
  let filed=null;
  const file=app=>filed||(filed=postRequest('license',{handoff:true,requestedApp:app}).then(body=>{
    const saved=mergeRequest('license',body);
    $('#hh_app').readOnly=true;
    const prompt=(body.helpdesk&&body.helpdesk.prompt)||noteFor(app);
    $('#hh_prompt').textContent=prompt;
    if(saved) watchForTicket(saved._id,{onLinked:r=>{
      const status=$('#hh_status'); if(!status) return;
      status.style.display='';
      status.innerHTML=`<div class="callout-title">&#10003; Ticket ${esc(r.ticketKey)} is linked</div>
        <p>Helpdesk filed your request. Follow it from <b>My Requests</b>.</p>`;
    }});
    return prompt;
  }).catch(e=>{ filed=null; throw e; }));

  $('#x').onclick=requestCloseModal;
  $('#hh_close').onclick=requestCloseModal;
  $('#hh_open').onclick=async e=>{
    const btn=e.currentTarget, err=$('#hh_err');
    hideErr();
    const app=appCombo.getValue();
    if(!app){ err.style.display='block'; err.textContent='Pick the app you need a license for.'; $('#hh_app').focus(); return; }
    // Without an entity the link would open Northwind's workspace, where most people outside
    // Northwind can't reach Helpdesk.
    if(!entityCombo.getValue()){ err.style.display='block'; err.textContent='Pick your entity first.'; $('#hh_entity').focus(); return; }
    btn.disabled=true;
    const promptP=file(app);
    // The clipboard write is started inside the click, with the note still pending, because the
    // browser only allows it during the click and before Slack's tab takes focus. A failed copy
    // costs a manual copy, nothing more — the final note is on screen either way.
    let copied;
    try{
      copied=window.ClipboardItem
        ? navigator.clipboard.write([new ClipboardItem({'text/plain':promptP.then(t=>new Blob([t],{type:'text/plain'}))})])
        : promptP.then(t=>navigator.clipboard.writeText(t));
    }catch(x){ copied=Promise.reject(x); }
    try{
      await promptP;
    }catch(x){
      err.style.display='block';err.textContent=x.message||String(x);
      btn.disabled=false;
      return;
    }
    const ok=await copied.then(()=>true,()=>false);
    window.open(helpdeskUrl(),'_blank','noopener');
    btn.disabled=false;
    btn.textContent=ok?'Copied':'Open Slack again';
    if(ok) setTimeout(()=>{btn.textContent='Copy & open Slack';},1400);
  };
  $('#hh_newapp').onclick=()=>openNewAppPrecheck();
  if(!appCombo.getValue()) $('#hh_app').focus();
}

