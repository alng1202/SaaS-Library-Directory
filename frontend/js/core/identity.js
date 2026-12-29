// ---- Identity & role -------------------------------------------------------
// ME is resolved by GET /api/me: real Google login in production, a simulated identity
// locally (driven by the LOCAL-DEV login bar). role==='admin' means the person is in the
// itops group → write access + dashboard; everyone else is read-only.
const whoamiEl=$('#whoami');
const authActionEl=$('#authAction'), demoModeEl=$('#demoMode');
let ME={email:null,role:'anonymous',simulated:true,adminGroup:''};
function isAdmin(){ return ME.role==='admin'; }
/**
 * Admin POV: what the person is *looking at*, as opposed to isAdmin(), which is what they are
 * allowed to do. An admin on `/` sees exactly what an end user sees — no approval badges, no
 * internal notes, no review controls, no Add/Edit — because that is the product being supported,
 * and seeing it as shipped is the only way to notice when it reads badly. The admin layer (extra
 * fields, write controls, the dashboard, the queue) comes back the moment they enter the admin
 * side, and is one click away from anywhere.
 *
 * Derived from the route rather than stored, so it is bookmarkable, survives a reload, and can
 * never disagree with the URL. It is a *view* filter only — the server still decides what an
 * admin may read or write, so nothing here is a permission boundary.
 */
function isAdminView(){ return isAdmin()&&ADMIN_ROUTES.includes(routeName()); }
// "The directory" means the plain one for end users and the dashboard one for an admin already in
// admin POV — so returning from a full-page admin view doesn't silently drop them out of it.
function directoryRoute(){ return isAdminView()?'dashboard':'home'; }
function approvalState(v){const s=(sel(v)||'').toLowerCase();return s.startsWith('yes')?'yes':s.startsWith('no')?'no':'pending';}
function approvalBadge(v){const state=approvalState(v);const label=state==='yes'?'Approved':state==='no'?'Not approved':'Pending';return `<span class="appr ${state}">${label}</span>`;}
// Keep the simulated identity in memory so it survives even if localStorage is blocked
// (e.g. some browsers disable it for file:// pages). localStorage is just a nicety for persistence.
let DEV_IDENTITY;
try{ DEV_IDENTITY=JSON.parse(localStorage.getItem('appdir-devauth-v2')||'null'); }catch(e){ DEV_IDENTITY=null; }
function devAuth(){ return DEV_IDENTITY; }
function setDevAuth(o){ DEV_IDENTITY=o; try{localStorage.setItem('appdir-devauth-v2',JSON.stringify(o));}catch(e){} }
// Demo build: people sign in on the sign-in screen with a demo account (POST /auth/demo-login),
// which sets the same session cookie Google sign-in does. The simulated-identity bar is off.
const isLocalDemo=()=>false;
// Demo build: always the simulated sign-in; there is no real (Prod) sign-in to switch to.
let demoMode='dev';
function isDemoDev(){return isLocalDemo()&&demoMode==='dev';}
function setDemoMode(mode){
  demoMode=mode==='dev'?'dev':'prod';
  try{localStorage.setItem('appdir-demo-mode',demoMode);}catch(e){}
  renderDemoMode();renderDevBar();refreshMe();
}
function renderDemoMode(){
  if(!demoModeEl)return;
  demoModeEl.style.display='none';
  document.querySelector('header').classList.toggle('has-demo',isLocalDemo());
  demoModeEl.querySelectorAll('[data-demo-mode]').forEach(button=>{
    const on=button.dataset.demoMode===demoMode;
    button.classList.toggle('on',on);button.setAttribute('aria-pressed',String(on));
    button.onclick=()=>setDemoMode(button.dataset.demoMode);
  });
}
function devHeaders(){
  if(!isDemoDev()) return {};
  const d=DEV_IDENTITY||{},h={'x-dev-mode':'true'};
  if(d.email)h['x-dev-user']=d.email;
  if(d.role)h['x-dev-role']=d.role;
  return h;
}
async function fetchMe(){
  try{
    const r=await fetch(apiUrl('/api/me'),{headers:devHeaders()}),body=await r.json().catch(()=>({}));
    if(r.ok)return body;
    // Keep the email the server reported. It is what lets the denied screen name the
    // stuck account and offer sign-out instead of a sign-in loop.
    return {email:body.email||null,role:'blocked',simulated:location.hostname==='localhost',adminGroup:'',authError:body.error||`Identity check failed (${r.status})`,authDetail:body.detail||''};
  }catch(e){return {email:null,role:'blocked',simulated:location.hostname==='localhost',adminGroup:'',authError:'Could not reach the identity service'};}
}
/**
 * Swap the whole page over to the sign-in screen. One class on <body> does it — the CSS decides
 * what that hides — so there is a single place that knows the signed-out layout.
 */
function showLoginPage(){
  document.body.classList.add('login-only');
  const form=$('#demoLoginForm'),btn=$('#googleSignInBtn'),err=$('#demoLoginErr');
  if(!form||!btn) return;
  const email=$('#demoEmail'),password=$('#demoPassword');
  // The demo accounts, listed under the form; clicking one fills it in.
  const listEl=$('#demoAccountList');
  if(listEl&&!listEl.dataset.loaded){
    listEl.dataset.loaded='1';
    fetch('/auth/demo-accounts').then(r=>r.json()).then(({accounts})=>{
      listEl.innerHTML=(accounts||[]).map((a,i)=>`<button type="button" class="demo-account" data-i="${i}">
        <b>${esc(a.label)}</b><span class="who">${esc(a.email)} &middot; ${esc(a.password)}</span><span class="what">${esc(a.note)}</span></button>`).join('');
      listEl.querySelectorAll('.demo-account').forEach(b=>b.onclick=()=>{
        const a=accounts[+b.dataset.i]; email.value=a.email; password.value=a.password; err.hidden=true; btn.focus();
      });
    }).catch(()=>{});
  }
  setTimeout(()=>{ if(!email.value) email.focus(); },0);
  form.onsubmit=async e=>{
    e.preventDefault();
    err.hidden=true;
    if(!email.value.trim()||!password.value){ err.textContent='Enter your email and password.'; err.hidden=false; return; }
    btn.disabled=true; btn.querySelector('span').textContent='Signing in…';
    try{
      const r=await fetch('/auth/demo-login',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({email:email.value.trim(),password:password.value})});
      const body=await r.json().catch(()=>({}));
      if(!r.ok) throw new Error(body.error||`Sign-in failed (${r.status})`);
      password.value='';
      await refreshMe();
    }catch(x){
      err.textContent=x.message||String(x); err.hidden=false; password.select();
    }finally{
      btn.disabled=false; btn.querySelector('span').textContent='Sign in';
    }
  };
}
function hideLoginPage(){ document.body.classList.remove('login-only'); }
function renderWhoami(){
  if(!whoamiEl||!authActionEl) return;
  const signIn=`/auth/google?returnTo=${encodeURIComponent(location.pathname+location.search)}`;
  if(ME.email){
    whoamiEl.style.display='';
    whoamiEl.innerHTML=`<span class="email">${esc(ME.email)}</span><span class="rolebadge ${isAdmin()?'admin':'user'}">${isAdmin()?'Admin':ME.role==='blocked'?'No access':'End user'}</span>`;
    authActionEl.innerHTML=`<button type="button" class="btn ghost auth-action" id="headerSignOut">Sign out</button>`;
    $('#headerSignOut').onclick=()=>{
      if(isDemoDev()){ setDevAuth({}); refreshMe(); return; }
      location.href='/auth/logout';
    };
  }else{
    whoamiEl.style.display='none';whoamiEl.textContent='';
    authActionEl.innerHTML=`<a class="btn ghost auth-action" href="${signIn}">Sign in</a>`;
  }
  // Deliberately does NOT show/hide the sign-in screen: gateAndLoad owns that, because only it
  // can tell a clean anonymous result from a failed identity check. Two functions both deciding
  // is how the failure message got swallowed once already.
}
function updateChrome(){
  // Add App is a write control, so it belongs to admin POV rather than to the role: on `/` an
  // admin is reading the directory, not editing it.
  const show=isAdminView()&&APPS.length>0;
  addBtn.style.display=show?'':'none';
  // Requesting an app and tracking your own requests are open to every signed-in user.
  // The admin review queue lives on the dashboard instead of here — see renderDashboard.
  const signedIn=!!ME.email&&ME.role!=='blocked';
  $('#actionRow').style.display=signedIn?'':'none';
  $('#myRequestsBtn').style.display=signedIn?'':'none';
  // New-app requests are open to everyone. License requests live only in admin view until release;
  // the end-user POV (admins included) sees that option grayed out and labeled WIP.
  const licWip=licenseRequestsWip();
  $('#menuLicense').classList.toggle('wip',licWip);
  $('#menuLicense').disabled=licWip;
  $('#menuLicense').title=licWip?'Coming soon — license requests are a work in progress':'';
  $('#adminNav').style.display=isAdmin()?'block':'none';
  // Also set here, not only in syncRouteState: the role arrives from /api/me after the first route
  // sync, so without this an admin who loads straight onto `/` never sees the button.
  syncAdminDashButton();
  renderRequestBadges();
  if(!isAdmin()){
    const d=$('#dashboard'); if(d) d.style.display='none';
    if(!['home','my-requests'].includes(routeName()))history.replaceState({view:'home'},'','/');
  }
  // Approval status is part of the admin layer → the filter appears only in admin POV.
  fApproved.closest('.fp-field').style.display = isAdminView() ? '' : 'none';
  if(!isAdminView() && fApproved.value){ fApproved.value=''; }
  // The Helpdesk label is admin-only until released, so its filter is too.
  fHelpdesk.closest('.fp-field').style.display = isAdminView() ? '' : 'none';
  if(!isAdminView() && fHelpdesk.value){ fHelpdesk.value=''; }
  renderWhoami();
}
function applyRole(){ updateChrome(); if(APPS.length) render(); renderDemoMode();renderDevBar(); }
// Blocked / not-signed-in users get an access-denied screen instead of the directory.
function showDenied(){
  loadRun++;
  countEl.textContent=''; list.innerHTML='';
  // A failed identity check outranks "not signed in". When /api/me errors we know something
  // actually went wrong, so offering the sign-in screen would send the person through Google
  // and land them right back here none the wiser — an unexplained loop. Only a clean anonymous
  // result (no session *and* no error) gets the sign-in screen.
  if(!ME.email && !ME.authError){
    empty.style.display='none'; empty.innerHTML='';
    showLoginPage();
    setLive(false);
    return;
  }
  // The verification-failure screen must always offer sign-out. The failure is often
  // tied to the specific account (wrong domain, not in a group, directory lookup
  // rejected), so switching accounts is the fix — but the session cookie survives a
  // reload, so "Try again" alone leaves the user stuck in a loop.
  hideLoginPage();
  empty.style.display='block';
  empty.innerHTML = ME.authError
    ? `<h2>Couldn’t verify access</h2>`
      // No email when the lookup itself failed, so don't claim they're signed in as nobody.
      + (ME.email ? `<p>You are signed in as <strong>${esc(ME.email)}</strong>.</p>` : '')
      + `<p>${esc(ME.authError)}. Contact IT if the problem continues.</p>`
      + (ME.authDetail ? `<p class="muted" style="font-size:.9em">${esc(ME.authDetail)}</p>` : '')
      + `<div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">`
      + `<button class="btn" onclick="location.reload()">Try again</button>`
      + `<a class="btn ghost" href="/auth/logout">Sign out</a>`
      + `</div>`
    : `<h2>Access restricted</h2><p>Your account (<strong>${esc(ME.email)}</strong>) isn’t in a group with access to this directory. Contact IT if you think this is a mistake.</p>`
      + `<a class="btn ghost" href="/auth/logout">Sign out</a>`;
  setLive(false);
}
async function gateAndLoad(){
  if(ME.role==='blocked'||ME.role==='anonymous'){ REQUESTS=[];ENTITY_LIST=[]; showDenied(); return; }
  hideLoginPage();        // the one place that knows this person is allowed in
  await Promise.all([loadEntities(),loadCategories(),loadFolders(),loadVendorContracts()]);   // the filters, pickers and forms all need these
  load();
  loadRequests();         // independent of the directory load; drives the header badges
}
async function refreshMe(){
  const run=++identityRun, next=await fetchMe();
  if(run!==identityRun) return;
  ME=next;
  if(ME.role==='blocked'||ME.role==='anonymous') APPS=[];
  applyRole();
  await gateAndLoad();
}
// Demo quick switch: one click signs in as another demo account, through the same
// /auth/demo-login the sign-in form uses, so both end in the same kind of session.
let DEMO_ACCOUNTS=null;
async function demoAccounts(){
  if(!DEMO_ACCOUNTS) DEMO_ACCOUNTS=await fetch('/auth/demo-accounts').then(r=>r.json()).then(b=>b.accounts||[]).catch(()=>[]);
  return DEMO_ACCOUNTS;
}
async function demoSwitchTo(account){
  const r=await fetch('/auth/demo-login',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({email:account.email,password:account.password})});
  if(r.ok) await refreshMe();
}
async function renderDevBar(){
  const bar=$('#devbar'); if(!bar) return;
  if(!ME.email){ bar.style.display='none'; return; }
  const accounts=await demoAccounts();
  if(!accounts.length){ bar.style.display='none'; return; }
  bar.style.display='';
  const role=ME.role==='admin'?'admin':ME.role==='blocked'?'no access':'end user';
  bar.innerHTML=`<span class="devtag">DEMO</span>
    <span class="devwho">signed in as <b>${esc(ME.email)}</b> &middot; ${esc(role)}</span>
    <span class="devwho">Switch to:</span>
    ${accounts.map((a,i)=>`<button class="btn ghost${a.email===ME.email?' on':''}" data-i="${i}"${a.email===ME.email?' disabled':''}>${esc(a.label)}</button>`).join('')}`;
  bar.querySelectorAll('button[data-i]').forEach(b=>b.onclick=()=>{ b.disabled=true; demoSwitchTo(accounts[+b.dataset.i]); });
}
