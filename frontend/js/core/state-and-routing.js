let APPS = [];
const $=s=>document.querySelector(s);
const list=$('#list'),qEl=$('#q'),empty=$('#empty'),countEl=$('#count');
const fOkta=$('#fOkta'),fApproved=$('#fApproved'),fEntity=$('#fEntity'),fCategory=$('#fCategory'),fSort=$('#fSort'),dirBtn=$('#dir'),fAlert=$('#fAlert'),fHelpdesk=$('#fHelpdesk');
const srcEl=$('#src'),srcText=$('#srcText'),reloadBtn=$('#reloadBtn'),addBtn=$('#addBtn');
let descending=false, infosecAvailable=true;
// Folders admins make on Manage folders (or from the Folder dropdown on Add/Edit App). Each app
// carries its folder's name in its Folder field, and the directory groups those apps under one
// folder row, once the folder has two or more apps in view. When an app is named exactly after the
// folder ("Adobe") that app's row is the folder and is also listed inside it as the base product;
// otherwise ("Microsoft") the folder is a plain heading with its name. Opened folders stay open
// across re-renders until closed. Keyed by the folder's display name.
let FOLDER_LIST=[], VENDOR_NAMES=[], VENDOR_OPTIONS=[], VENDOR_TABLE=null, foldersError='';
const openFamilies=new Set();
// Searching opens every matching folder; ones the user closes again mid-search are kept here.
const closedWhileSearching=new Set();
let loadRun=0, identityRun=0;

// Lightweight URL state: one HTML app, with refreshable/bookmarkable views.
const ROUTES={dashboard:'/dashboard','my-requests':'/my-requests',entities:'/entities',categories:'/categories',folders:'/vendors',activity:'/activity',snapshots:'/snapshots',pending:'/pending',contracts:'/contracts',requests:'/requests',import:'/import',home:'/'};
// Manage vendors used to live at /folders; old links and bookmarks land on /vendors.
if(location.pathname.replace(/\/+$/,'')==='/folders') history.replaceState(history.state,'','/vendors'+location.search+location.hash);
function routeName(){const p=location.pathname.replace(/\/+$/,'')||'/';return Object.keys(ROUTES).find(k=>ROUTES[k]===p)||(snapKindFromPath()?'snapshots':'home');}
// Each snapshot type has its own page under /snapshots, so a refresh or bookmark lands back on it.
const SNAP_KIND_KEYS=['apps','actions'];
function snapKindFromPath(){const m=location.pathname.match(/^\/snapshots\/([^/]+)\/?$/);return m&&SNAP_KIND_KEYS.includes(m[1])?m[1]:null;}
function routePath(name){return ROUTES[name]||'/';}
// The request view replaces the directory in the main area rather than filtering it,
// so the search box, filter bar and dashboard are all irrelevant while it is open.
const isRequestRoute=name=>name==='my-requests';
// Routes that replace the directory entirely rather than filtering it.
const isFullPageRoute=name=>isRequestRoute(name)||name==='entities'||name==='categories'||name==='folders'||name==='activity'||name==='snapshots'||name==='pending'||name==='contracts'||name==='requests'||name==='import';
// The admin side of the product: the dashboard and the tools it links to. Being on one of these
// is what puts an admin in admin POV (see isAdminView) — `/` is the end-user directory for
// everybody, admins included. /my-requests is deliberately not here: tracking your own requests
// is something every signed-in person does.
const ADMIN_ROUTES=['dashboard','pending','requests','contracts','entities','categories','folders','activity','snapshots','import'];
const ROUTE_META={
  home:['Workspace','App directory'],
  dashboard:['Administration','Dashboard'],
  pending:['Administration','Pending apps'],
  requests:['Administration','Requests'],
  contracts:['Administration','Contracts'],
  'my-requests':['Workspace','My requests'],
  entities:['Administration','Manage entities'],
  categories:['Administration','Manage categories'],
  folders:['Administration','Manage vendors'],
  activity:['Administration','Activity log'],
  snapshots:['Administration','Snapshots'],
  import:['Administration','Import apps']
};
const MANAGE_ROUTES=['entities','categories','folders'];
function syncManageGroup(route,open){
  const t=$('#manageToggle'),links=$('#manageLinks'); if(!t||!links) return;
  const inside=MANAGE_ROUTES.includes(route);
  if(open===undefined){ let saved=null; try{ saved=localStorage.getItem('appdir-manage-open'); }catch(e){} open=inside||saved==='1'; }
  links.hidden=!open;
  t.setAttribute('aria-expanded',String(open));
  t.classList.toggle('has-on',inside&&!open);
}
function syncNavigation(route){
  syncManageGroup(route);
  const meta=ROUTE_META[route]||ROUTE_META.home;
  const eyebrow=$('#pageEyebrow'),title=$('#pageTitle');
  if(eyebrow)eyebrow.textContent=meta[0];
  if(title)title.textContent=meta[1];
  document.querySelectorAll('[data-nav-route]').forEach(button=>{
    const on=button.dataset.navRoute===route;
    button.classList.toggle('on',on);
    if(on)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
  });
}
function syncRouteState(){
  let route=routeName();
  if(ADMIN_ROUTES.includes(route)&&!isAdmin()){history.replaceState({view:'home'},'','/');route='home';}
  syncNavigation(route);
  const onRequests=isFullPageRoute(route);

  $('#viewSwitch').style.display=onRequests?'none':'';
  $('#searchRow').style.display=onRequests?'none':'';
  $('#filterRow').style.display=onRequests?'none':'';
  list.style.display=onRequests?'none':'';
  $('#requestsView').style.display=isRequestRoute(route)?'':'none';
  $('#entitiesView').style.display=route==='entities'?'':'none';
  $('#categoriesView').style.display=route==='categories'?'':'none';
  $('#foldersView').style.display=route==='folders'?'':'none';
  $('#activityView').style.display=route==='activity'?'':'none';
  $('#snapshotsView').style.display=route==='snapshots'?'':'none';
  $('#pendingView').style.display=route==='pending'?'':'none';
  $('#adminRequestsView').style.display=route==='requests'?'':'none';
  $('#contractsView').style.display=route==='contracts'?'':'none';
  $('#importView').style.display=route==='import'?'':'none';
  if(isRequestRoute(route)){empty.style.display='none';renderRequests();}
  else if(route==='entities'){empty.style.display='none';renderEntitiesAdmin();}
  else if(route==='categories'){empty.style.display='none';renderCategoriesAdmin();}
  else if(route==='folders'){empty.style.display='none';renderFoldersAdmin();}
  else if(route==='activity'){empty.style.display='none';openActivity();}
  else if(route==='snapshots'){empty.style.display='none';openSnapshots();}
  else if(route==='pending'){empty.style.display='none';renderPendingAdmin();}
  else if(route==='requests'){empty.style.display='none';renderAdminRequests();}
  else if(route==='contracts'){empty.style.display='none';renderContractsAdmin();}
  else if(route==='import'){empty.style.display='none';openImportApps();}

  // The dashboard is its own route now, not what an admin gets instead of the directory. The point
  // of this site is to be usable by the people asking for software, and an admin arriving on a queue
  // of counters sees a different product from the one they are supporting. /dashboard is one click
  // away and bookmarkable; `/` is the directory for everybody.
  //
  // It also *adds* to the directory rather than replacing it: the admin panel opens above the app
  // list with search, filters and every app still there below. An admin turning on their own tools
  // shouldn't lose the product they support — and the stat cards drive the filter bar, so the
  // result of clicking "Not in Okta — 42" is visible in the same breath.
  const dashboard=$('#dashboard');
  const onDashboard=route==='dashboard';
  if(onDashboard&&isAdmin()&&APPS.length){renderDashboard();dashboard.style.display='';}
  else dashboard.style.display='none';
  // Admin POV is derived from the route, so entering or leaving it is a navigation — and everything
  // keyed off it has to be re-synced here, not only when the role arrives: the Add button, the
  // approval filter, and the entity filter's archived entries.
  if(ENTITY_LIST.length) buildEntityFilter();
  updateChrome();
}

/**
 * One control, two directions: it switches an admin into admin POV over the directory, and back
 * out again. It reads as a toggle rather than a way back, because the directory never went
 * anywhere — "← App directory" would promise a trip to a page the admin is already looking at.
 */
// The icon rail (narrow windows) hides every label, so each link names itself on hover.
document.querySelectorAll('.sidebar .side-link').forEach(b=>{const t=b.querySelector('.side-link-copy');if(t&&!b.title)b.title=t.textContent.trim();});
function syncAdminDashButton(route=routeName()){
  const b=$('#adminDashBtn'); if(!b) return;
  const inAdminView=isAdmin()&&ADMIN_ROUTES.includes(route);
  b.style.display=isAdmin()?'':'none';
  const tools=$('#adminTools');
  if(tools)tools.style.display=inAdminView?'flex':'none';
  b.classList.toggle('on',inAdminView);
  b.setAttribute('aria-pressed',String(inAdminView));
  const label=b.querySelector('.side-link-copy');
  if(label)label.textContent=inAdminView?'Exit admin view':'Admin view';
  b.title=inAdminView?'Exit admin view':'Admin view';   // the icon rail hides the label
  // The toggle enters through the dashboard and exits to the end-user directory from any admin route.
  b.onclick=()=>navigateTo(inAdminView?'home':'dashboard');
}
function navigateTo(name,{replace=false}={}){
  const path=routePath(name);
  if(location.pathname!==path)(replace?history.replaceState:history.pushState).call(history,{view:name},'',path);
  syncRouteState();if(APPS.length)render();
}

