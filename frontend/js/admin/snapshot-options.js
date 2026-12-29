// ============================================================================
// SNAPSHOTS (admin) — filtered exports as CSV/PDF/Excel, stored in Cloud Storage rather than a
// new BigQuery table. Two kinds, each picked from a square on the Snapshots landing screen:
//   actions  the Activity Log, filtered by category + date range. Not a diff against a previous
//            pull: the log already records every add/edit/delete/decision with a timestamp.
//   apps     the directory as it is now, filtered by the same labels as the directory's filter
//            bar. No dates — the export's own timestamp says "as of when".
// See api/exports/exports-core.js, which these lists mirror — the activity keys and colors MUST
// match its CATEGORIES exactly, and the app label values its APP_LABELS.
// ============================================================================
const SNAP_DELETED=new Set();
let SNAPSHOTS=[], snapshotsLoaded=false, snapshotError='', snapshotBusy=false, snapExpandedId=null, snapFormError='', SNAP_BUCKET='';
// Which square the admin picked on the landing screen — null means the landing screen itself.
let snapKind=null;
// Apps snapshot only: whether the Include pricing toggle is on (adds pricing columns + filters).
let snapIncludePricing=false;
// With pricing on: false exports app details + pricing, true just each app's name and its pricing.
let snapPricingOnly=false;
let snapFormatChoice='xlsx';   // kept across redraws (Refresh); a finished export resets it to Excel
// The app-detail filter cards a pricing-only export folds away (and leaves empty, i.e. every app).
const SNAP_DETAIL_GROUPS=['approval','okta','infosec','manager'];
const snapDetailsHidden=()=>snapIncludePricing&&snapPricingOnly;
let snapDetailsBefore=null;   // their picks before pricing only hid them, restored after
function syncSnapDetailCards(){
  const hide=snapDetailsHidden();
  const boxes=()=>SNAP_DETAIL_GROUPS.flatMap(g=>[...document.querySelectorAll(`input[name="${snapAppInput(g)}"]`)]);
  const cards=[...document.querySelectorAll('[data-snap-detail-card]')];
  if(hide&&!cards.every(c=>c.hidden)){
    snapDetailsBefore=new Set(boxes().filter(cb=>cb.checked).map(cb=>cb.name+'\n'+cb.value));
    boxes().forEach(cb=>{cb.checked=false;});
  } else if(!hide&&cards.some(c=>c.hidden)&&snapDetailsBefore){
    boxes().forEach(cb=>{cb.checked=snapDetailsBefore.has(cb.name+'\n'+cb.value);}); snapDetailsBefore=null;
  }
  cards.forEach(c=>{c.hidden=hide;});
  const grid=document.querySelector('.snap-lcards-apps'); if(grid) grid.classList.toggle('only-core',hide);
  updateSnapGate();
}
const SNAP_KINDS={
  apps:{title:'Apps + Price',desc:'The app directory — filter by approval, Okta, InfoSec review, manager approval, category and entity.'},
  actions:{title:'Actions',desc:'The activity log — additions, edits, deletions and decisions, filtered by category.'}
};
// Manifests written before kinds existed have none, and were always activity exports.
const snapKindOf=s=>s.kind||'actions';
// null until the admin explicitly picks a date filter ('allTime' via the button, or 'range' via
// the Today button or typing into From/To) — Generate stays gated until this AND at least one
// category are set, so a snapshot's scope is always something an admin chose, never a silent
// default.
let snapDateMode=null;

// key -> [label, color]. Grouped by what an admin is actually looking for (a directory change, an
// entity change, or a decision) rather than dumped in one flat list — that's what made the
// original checkbox grid hard to scan.
const SNAP_CATEGORY_INFO={
  APP_ADDED:['App added','ok'], APP_EDITED:['App edited','neutral'], APP_DELETED:['App deleted','no'],
  INFOSEC_REVIEW:['InfoSec review updated','warn'],
  ENTITY_ADDED:['Entity added','ok'], ENTITY_EDITED:['Entity edited','neutral'],
  APPROVED:['Approved','ok'], REJECTED:['Rejected','no'],
  MANAGER_APPROVED:['Manager approved','ok'], MANAGER_REJECTED:['Manager rejected','no']
};
const SNAP_CATEGORY_GROUPS=[
  ['Directory changes',['APP_ADDED','APP_EDITED','APP_DELETED','INFOSEC_REVIEW']],
  ['Entities',['ENTITY_ADDED','ENTITY_EDITED']],
  ['Decisions',['APPROVED','REJECTED','MANAGER_APPROVED','MANAGER_REJECTED']]
];
const SNAP_ALL_CATEGORY_KEYS=Object.keys(SNAP_CATEGORY_INFO);
const snapCategoryLabel=key=>(SNAP_CATEGORY_INFO[key]||[key])[0];
// Module scope, not just inside renderSnapshots(), so updateSnapGate() can also use it to tell
// whether the current checkbox selection exactly matches a preset (for highlighting).
const SNAP_QUICK_SETS={
  all:SNAP_ALL_CATEGORY_KEYS, none:[],
  // Only All/None are quick-filter buttons; the rest exist so a badge on a past snapshot (see
  // snapBadges()) can jump the form above to the matching filter.
  additions:['APP_ADDED','ENTITY_ADDED','APPROVED','MANAGER_APPROVED'],
  deletions:['APP_DELETED','REJECTED','MANAGER_REJECTED'],
  infosec:['INFOSEC_REVIEW'], other:['APP_EDITED','ENTITY_EDITED']
};
// Sets the category checkboxes to exactly one quick-set, used by both the quick-filter buttons
// and a clicked snapshot badge (see snapBadges()) so the two stay in sync with one implementation.
function applySnapCategorySet(keys){
  document.querySelectorAll('input[name="snap_cat"]').forEach(cb=>{cb.checked=(keys||[]).includes(cb.value);});
  updateSnapGate();
}

// App labels for the Apps snapshot form, mirroring the directory's filter bar.
// Within a group the checked labels are OR'd, across groups AND'd, and an empty group doesn't
// restrict — see matchesAppFilters() in exports-core.js. [group, heading, [[value,label,color]]].
// Card-sized names for the core groups; history summaries keep CORE_GROUPS' full labels.
const SNAP_CORE_SHORT={identity:'Identity & AI',business:'Business systems',security:'Security & infra',productivity:'Productivity'};
const APP_LABEL_GROUPS=[
  ['approval','Approval',[['yes','Approved','ok'],['pending','Awaiting approval','warn','Awaiting'],['no','Not approved','no']]],
  ['okta','Okta',[['yes','In Okta','ok'],['no','Not in Okta','neutral']]],
  ['infosec','InfoSec review',[['current','Current','ok','Current'],['stale','Stale InfoSec','warn','Stale']]],
  ['manager','Manager approval',[['required','Required','neutral'],['notRequired','Not required','neutral']]],
  // Core business applications: one option per group, so the heading picks every core app.
  // The card is All apps vs Core apps: "All apps" (#snapCoreAll) is the empty group, not a value,
  // so it's never sent. Values MUST match APP_LABELS.core, which still accepts "none" for old exports.
  ['core','Core apps',CORE_GROUPS.map(g=>[g.id,g.label,'ok',SNAP_CORE_SHORT[g.id]])]
];
// Categories and entities are open-ended, so they're read from the loaded directory. Archived
// entity tags are included — exporting what a wound-down entity used is a reason to export.
const snapAppCategories=()=>[...new Set(APPS.map(a=>a.category).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
// Read from ENTITY_LIST on every render, which Manage entities reloads after each add/archive —
// so a new entity is selectable here, and an archived one moves to its own group, without a
// page reload. App tags are folded in too, in case one names an entity the list didn't return.
function snapAppEntities(){
  const byName=(a,b)=>a.localeCompare(b);
  const archived=new Set([...ENTITY_LIST.filter(e=>e.archived).map(e=>e.name),...APPS.flatMap(a=>a.entityArchived||[])].filter(Boolean));
  const active=new Set([...ENTITY_LIST.filter(e=>!e.archived).map(e=>e.name),...APPS.flatMap(a=>a.entity)].filter(n=>n&&!archived.has(n)));
  return {active:[...active].sort(byName), archived:[...archived].sort(byName)};
}
const SNAP_APP_GROUP_KEYS=[...APP_LABEL_GROUPS.map(g=>g[0]),'categories','entities'];
// Category and entity have no "empty means everything" default — the admin must pick at least one
// of each (see updateSnapGate()). 31 apps carry no entity tag at all, so this option is how they
// get into an export; it MUST match NO_ENTITY in exports-core.js.
const SNAP_NO_ENTITY='__none__';
const SNAP_REQUIRED_APP_GROUPS=['categories','entities'];
const snapAppInput=g=>`snap_app_${g}`;
// {group:[values]} presets; 'all' checks every app label on the form. Only All/None are buttons;
// the rest exist so a badge on a past apps snapshot (see snapAppBadges()) can jump the form to it.
const SNAP_APP_QUICK_SETS={
  none:{}, approved:{approval:['yes']}, pending:{approval:['pending']}, notApproved:{approval:['no']},
  stale:{infosec:['stale']}
};
function snapAppChecked(){
  const out={}; SNAP_APP_GROUP_KEYS.forEach(g=>{out[g]=checkedValues(snapAppInput(g));}); return out;
}
// A preset sets the short label groups. Category and entity are required, so a preset other
// than None leaves every one of them checked rather than emptying them and locking Generate —
// a past export's "4 not approved" badge means "not approved, across everything".
function applySnapAppSet(key){
  const coreOn=checkedValues(snapAppInput('core')).length>0;
  SNAP_APP_GROUP_KEYS.forEach(g=>document.querySelectorAll(`input[name="${snapAppInput(g)}"]`).forEach(cb=>{
    // Pricing only keeps the app-detail cards it folded away empty.
    if(snapDetailsHidden()&&SNAP_DETAIL_GROUPS.includes(g)){ cb.checked=false; return; }
    // "all" keeps the Core apps choice: with Core apps on it ticks every core group, with All apps
    // it leaves them empty (every core group ticked would narrow the export to core apps).
    cb.checked=(key==='all'&&(g!=='core'||coreOn))||(key!=='none'&&SNAP_REQUIRED_APP_GROUPS.includes(g))||((SNAP_APP_QUICK_SETS[key]||{})[g]||[]).includes(cb.value);
  }));
  updateSnapGate();
}
const snapAppAllChecked=g=>document.querySelectorAll(`input[name="${snapAppInput(g)}"]:not(:checked)`).length===0;
function snapAppSetMatches(key){
  const cur=snapAppChecked();
  // Core counts as "all" either way: every core group (Core apps) or none (All apps).
  if(key==='all') return SNAP_APP_GROUP_KEYS.every(g=>snapDetailsHidden()&&SNAP_DETAIL_GROUPS.includes(g)?!cur[g].length:g==='core'?(!cur[g].length||snapAppAllChecked(g)):snapAppAllChecked(g))&&SNAP_APP_GROUP_KEYS.some(g=>cur[g].length);
  if(key==='none') return SNAP_APP_GROUP_KEYS.every(g=>!cur[g].length);
  const set=SNAP_APP_QUICK_SETS[key]||{};
  return SNAP_APP_GROUP_KEYS.every(g=>SNAP_REQUIRED_APP_GROUPS.includes(g)?snapAppAllChecked(g):snapSameSet(cur[g],set[g]||[]));
}
// Pricing filters on the Apps snapshot form, shown once Include pricing is on. A group left
// empty includes every app. MUST match PRICING_LABELS in exports-core.js ("unset" = nothing recorded).
// [group, heading, [[value,label,color,short,aside]], asideHeading] — the same shape as
// APP_LABEL_GROUPS. `aside` options (missing or unusable data) are listed apart, under their own
// heading, and a click on the card's heading doesn't pick them.
// Subscription is how the app is paid for (pricingType() in exports-core.js), not the raw
// Subscription Model. Public pricing is whether the vendor's prices could be read; it's folded
// away by default, since requests are about the prices themselves.
const PRICING_LABEL_GROUPS=[
  ['subscription','Subscription',[['free','Free','ok'],['subscription','Subscription','ok'],['quote','Quote','neutral'],['unknown','Unknown','warn',null,true]],'Needs attention'],
  ['contract','Contract',[['active','Active','ok'],['soon',`Ending in ${CONTRACT_SOON_DAYS} days`,'warn'],['expired','Expired','no'],['none','No contract','neutral']]],
  ['public','Public pricing status',[['found','Prices published','ok'],['quote','Quote only','neutral'],['unreadable','Page unreadable','warn',null,true],
    ['blocked','Needs manual pricing','warn',null,true],['none','No pricing page','warn',null,true],['error','Site unreachable','no',null,true],['unset','Not checked','warn',null,true]],'Needs attention']
];
// One filter card: heading (click picks every main option), main options, then any aside ones.
function snapCardHtml(name,label,opts,asideLabel,lopt){
  const main=opts.filter(o=>!o[4]), aside=opts.filter(o=>o[4]);
  const line=([value,long,color,short])=>lopt(name,value,short||long,color);
  return `<button type="button" class="snap-opt-group-label snap-lcard-toggle" data-snap-card-toggle title="Select or clear every option in this group">${esc(label)}</button>
        ${main.map(line).join('')}
        ${aside.length?`<div class="snap-lcard-sub">${esc(asideLabel||'Other')}</div><div data-snap-aside>${aside.map(line).join('')}</div>`:''}`;
}
const snapPricingInput=g=>`snap_pr_${g}`;
function snapPricingChecked(){
  const out={}; PRICING_LABEL_GROUPS.forEach(([g])=>{out[g]=checkedValues(snapPricingInput(g));}); return out;
}
// Select all checks every pricing option; Clear all unchecks them.
function applySnapPricingSet(key){
  document.querySelectorAll('input[name^="snap_pr_"]').forEach(cb=>{cb.checked=key==='all';});
  updateSnapGate();
}
const snapPricingLabel=(g,v)=>{const grp=PRICING_LABEL_GROUPS.find(x=>x[0]===g);const o=grp&&grp[2].find(x=>x[0]===v);return o?o[1]:v;};
const snapAppLabel=(g,v)=>{const grp=APP_LABEL_GROUPS.find(x=>x[0]===g);const o=grp&&grp[2].find(x=>x[0]===v);return o?o[1]:v;};

// YYYY-MM-DD -> YYYY/MM/DD for display only (the stored value stays ISO/dashed for filtering) —
// slashes read as one date, so they don't fight the " – " range separator the way "2026-08-01 –
// 2026-09-08" does with dashes on both sides.
const snapDateDisplay=iso=>String(iso||'').replace(/-/g,'/');

// What a snapshot row's Filters column shows — "All categories" when nothing was excluded,
// otherwise the first couple of labels plus a count, so the column doesn't blow out the table.
// The full list and date range are always in the title attribute for a hover.
function snapFilterSummary(s){
  const kind=snapKindOf(s);
  const short=labels=>labels.length>2?`${labels.slice(0,2).join(', ')} +${labels.length-2} more`:labels.join(', ');
  const parts=[], full=[];
  if(kind==='actions'){
    const cats=Array.isArray(s.categories)?s.categories:[];
    const isAll=!cats.length||SNAP_ALL_CATEGORY_KEYS.every(k=>cats.includes(k));
    const labels=cats.map(snapCategoryLabel);
    parts.push(isAll?'All categories':short(labels)); full.push(isAll?'All categories':labels.join(', '));
  }
  if(kind==='apps'){
    const f=s.appFilters||{};
    const labels=SNAP_APP_GROUP_KEYS.flatMap(g=>(f[g]||[]).map(v=>v===SNAP_NO_ENTITY?'No entity':g==='categories'||g==='entities'?v:snapAppLabel(g,v)));
    parts.push(labels.length?short(labels):'All apps'); full.push(labels.length?labels.join(', '):'All apps');
  }
  if(kind==='apps'&&s.includePricing){
    const f=s.pricingFilters||{};
    const labels=PRICING_LABEL_GROUPS.flatMap(([g])=>(f[g]||[]).map(v=>snapPricingLabel(g,v)));
    const tag=s.pricingOnly?'Pricing only':'+ pricing';
    parts.push(labels.length?`${tag}: ${short(labels)}`:tag); full.push(`${s.pricingOnly?'Pricing only':'Pricing'}: ${labels.length?labels.join(', '):'all'}`);
  }
  const from=snapDateDisplay(s.from), to=snapDateDisplay(s.to);
  let range=from&&to?(from===to?from:`${from} – ${to}`):from?`since ${from}`:to?`through ${to}`:'';
  if(range&&kind==='apps') range=`contracts ending ${range}`;
  return {text:[...parts,range].filter(Boolean).join(' · '), title:[...full,range].filter(Boolean).join(' · ')};
}
function snapRowCount(s){
  const kind=snapKindOf(s);
  const v=kind==='apps'?s.appRowCount:s.rowCount;
  return v!=null?String(v):'—';
}

