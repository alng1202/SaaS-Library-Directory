// Colored-letter tile, shared by the row list and the detail modal. Same first character
// always gets the same hue (golden-angle spread over A–Z/0–9), so e.g. all "A" apps match.
// If the record has an Icon URL, show that logo instead; fall back to the letter if it fails to load.
// Up to two entity chips on a directory row; the rest collapse into a "+N" (hover for the
// full list) so a widely-shared app doesn't push the other tags off the line. Outlined
// rather than filled, to read differently from the category chip next to it.
function entityChipsHtml(a){
  const cap=(list,cls)=>{
    if(!list.length) return '';
    const shown=list.slice(0,2).map(e=>`<span class="chip entity ${cls}">${esc(e)}</span>`).join('');
    const rest=list.length-2;
    return shown+(rest>0?`<span class="chip entity ${cls}" title="${esc(list.join(', '))}">+${rest}</span>`:'');
  };
  // Archived tags don't clutter the list. The one exception: if any of the current filters ARE
  // archived entities, show them, or a filtered row would look like it had no matching tag.
  const showing=(a.entityArchived||[]).filter(e=>selectedEntities.has(e));
  return cap(a.entity||[],'')+cap(showing,'archived');
}

/**
 * Does this app belong to the entity currently filtered on?
 *
 * An app tagged "All Entities" is shared across the whole organisation, so it has to appear
 * under every entity filter — otherwise filtering to Northwind hides Google Workspace, and the
 * filter reads as "Northwind has almost no software". That is the one tag whose meaning is
 * "match everything" rather than "match me".
 *
 * Selecting "All Entities" in the dropdown still works the obvious way: it lists exactly the
 * org-wide apps, because the tag matches itself too.
 *
 * Archived tags keep matching, so filtering by a retired entity still finds its history.
 */
const ALL_ENTITIES='All Entities';
const matchesEntity=(a,wanted)=>!wanted
  || (a.entity||[]).includes(wanted)
  || (a.entityArchived||[]).includes(wanted)
  || (a.entity||[]).includes(ALL_ENTITIES);

// The Entity box in an app's detail view: live tags, then — in admin POV, and only if there are
// any — a small button that reveals the archived ones in place. Kept collapsed so an admin
// reading the description isn't shown history they didn't ask for.
function entityFieldHtml(a){
  const live=a.entity||[], archived=(isAdminView()?a.entityArchived:[])||[];
  const chips=(list,cls)=>list.map(e=>`<span class="chip entity ${cls}">${esc(e)}</span>`).join(' ');
  const head=live.length?chips(live,''):`<span class="muted-note">Not assigned yet</span>`;
  if(!archived.length) return head;
  return `${head}
    <div id="archivedEntityTags" hidden style="margin-top:8px">${chips(archived,'archived')}</div>
    <button type="button" class="btn ghost mini" id="toggleArchivedTags"
      data-count="${archived.length}" style="margin-top:8px">Show ${archived.length} archived</button>`;
}

function iconTileHtml(a){
  const letter=((a.name.match(/[a-z0-9]/i)||['?'])[0]).toUpperCase();
  const hue=Math.round((letter.charCodeAt(0)*137.508)%360);
  const inner=a.iconUrl
    ? `<img src="${esc(a.iconUrl)}" alt="" loading="lazy" onerror="this.replaceWith(document.createTextNode('${letter}'))">`
    : esc(letter);
  return `<span class="r-icon" style="--h:${hue}">${inner}</span>`;
}

// How long an InfoSec review stays valid. Change this one number to move the threshold.
//
// This is the single source of truth. BigQuery's v_apps view also has a "Stale InfoSec Review"
// computed column (see bigquery/schema.sql), and we deliberately DON'T consult it for this
// decision: that column's threshold is pinned in the view's SQL (currently 1 year), so trusting
// it would make the threshold unchangeable from here. Update the view's SQL too if you want its
// own query results to agree.
const INFOSEC_REVIEW_VALID_YEARS=5;
const STALE_BEFORE=(()=>{const d=new Date();d.setFullYear(d.getFullYear()-INFOSEC_REVIEW_VALID_YEARS);return d;})();
function parseDate(s){const m=(s||'').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);if(!m)return null;const d=new Date(+m[1],+m[2]-1,+m[3]);return isNaN(d)?null:d;}
function isStale(a){
  // Review triage is an admin-view job: end users, and admins browsing the plain directory, see the
  // app without a Stale flag or filter.
  if(!infosecAvailable||!isAdminView()) return false;   // InfoSec data not in this user's response
  // Never reviewed counts as stale, same as the view's NULL case.
  const d=parseDate(a.infosec);
  return !d || d<STALE_BEFORE;
}

// Map a record's fields object (legacy field-name shape) to our app object.
function normalize(f, id){
  return {
    _id: id||null,
    name: f["App Name"]||"",
    vendor: f["Vendor"]||"",
    description: f["App Description"]||"",
    subscription: sel(f["Subscription Model"]),
    infosec: f["Last Reviewed by InfoSec"]||"",
    staleFlag: f["Stale InfoSec Review"],
    ticket: f["Ticket"]||"",
    adminNotes: f["Admin Notes"]||"",
    okta: sel(f["Added to Okta"]),
    approved: sel(f["Approved"]),
    iconUrl: f["Icon URL"]||"",
    appUrl: f["App URL"]||"",
    vendorUrl: f["Vendor URL"]||"",
    vendorContact: f["Vendor Contact Info"]||"",
    homepageDesc: f["Homepage App Description"]||"",
    category: sel(f["Category"]),
    entity: multi(f["Entity"]),
    entityArchived: multi(f["Entity Archived"]),   // admin-only; stripped server-side otherwise
    reclamationPolicy: f["License Reclamation Policy"]||"",
    // The explicit checkbox is the sole authority. AI category selection checks it as an editable
    // default, but does not override an admin who turns it off.
    requiresManagerApproval: f["Requires Manager Approval"]===true,
    helpdesk: f["Helpdesk Provisioning"]===true,   // admin-only until released; licenses provisioned through Helpdesk
    pricing: parsePricing(f["Pricing"]),
    contract: parsePricing(f["Contract Pricing"]),   // admin-only; same JSON-text handling as Pricing
    contractUserNote: f["Contract User Note"]||"",
    contractStatus: f["Contract Status"]||"",   // admin-only; see contractStatusOf
    subscriptionPlan: f["Subscription Plan"]||"",   // admin-only; with contract status "subscription"
    subscriptionSeats: f["Subscription Seats"]!=null?Number(f["Subscription Seats"]):null,   // the contract's note for users, sent to non-admins on its own
    coreGroup: f["Core Group"]||"",
    folder: (f["Folder"]||"").trim()
  };
}

/**
 * The AI category checks the manager-approval box as an editable default. The requirement is not
 * inherent to the category: after the default is applied, the admin's checkbox choice is the
 * authoritative value saved to the record and used by the license workflow.
 *
 * Keep AI_CATEGORY in step with the taxonomy in api/scrape/scrape-core.js.
 */
const AI_CATEGORY='AI & Automation';

/**
 * Does a seat on this app need the requestor's manager to sign off?
 *
 * Mirrors requiresManagerApproval() in apps-core: the stored checkbox is the whole answer. The
 * server is still the gate; this decides what the licence form asks for and what an app's detail
 * view promises.
 */
const appNeedsManagerApproval=app=>!!app&&app.requiresManagerApproval===true;
// The label for apps whose licenses Helpdesk provisions. One place, so its wording changes everywhere at once.
const helpdeskLabelHtml=()=>`<span class="chip helpdesk" title="Licenses for this app are provisioned through Helpdesk">Ask Helpdesk for a license</span>`;
document.addEventListener('click',e=>{const b=e.target.closest('[data-helpdesk-app]');if(b) openHelpdeskHandoff(b.dataset.helpdeskApp);});

/**
 * Apply the AI default only when the category has just been chosen or generated, never when an
 * existing record is opened. That keeps a previously saved opt-out intact. The box remains
 * enabled, so the admin can independently turn the default off before saving.
 */
function syncSeatRequirements(catSel,approvalBox,{applyAiDefaults=false}={}){
  if(!catSel) return;
  const ai=catSel.value===AI_CATEGORY;
  if(ai && applyAiDefaults){
    if(approvalBox) approvalBox.checked=true;
  }
  if(approvalBox) approvalBox.disabled=false;
}
// The add and edit forms use the same controls under different id prefixes. Pass
// {applyAiDefaults:true} only where the category was just CHOSEN — see syncSeatRequirements.
const syncAddSeatRequirements=opts=>syncSeatRequirements($('#f_cat'),$('#f_managerapproval'),opts);
const syncEditSeatRequirements=opts=>syncSeatRequirements($('#e_cat'),$('#e_managerapproval'),opts);

async function fetchProxy(){
  const r=await fetch(apiUrl(CONFIG.proxyUrl),{headers:devHeaders()});
  if(!r.ok){
    let m=''; try{m=(await r.json()).error||'';}catch(e){}
    const err=new Error(m||`Proxy returned ${r.status}`); err.status=r.status; throw err;
  }
  const j=await r.json();
  const recs=Array.isArray(j)?j:(j.records||[]);
  return recs.map(rec=>normalize(rec.fields||rec, rec.id));
}

async function load(){
  const run=++loadRun;
  empty.style.display='block'; empty.innerHTML='<p>Loading apps…</p>'; list.innerHTML='';
  try{
    const nextApps = await fetchProxy();
    if(run!==loadRun) return;
    APPS = nextApps;
    APPS.sort((a,b)=>a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    // Adapt UI to whatever fields the response actually contains (restricted users won't get InfoSec data).
    infosecAvailable = APPS.some(a => (a.infosec && a.infosec!=='') || a.staleFlag===0 || a.staleFlag===1);
    applyAvailability();
    buildCategoryFilter();
    setLive(true);
    syncRouteState();
    render();
    tryOpenNewLicenseForm();
  }catch(err){
    if(run!==loadRun) return;
    setLive(false);
    // Session expired mid-use: that is a clean anonymous state, so clear any stale auth error
    // or showDenied would show a verification-failure screen instead of the sign-in screen.
    if(err.status===401){ ME={...ME,email:null,role:'anonymous',authError:'',authDetail:''}; applyRole(); showDenied(); }
    else showConnect(String(err.message||err));
  }
}

function setLive(on){
  srcEl.classList.toggle('live',on);
  // The app count already sits next to the title, so don't repeat it here.
  srcText.textContent = on ? 'Live from local database' : 'Connecting…';
  reloadBtn.style.display = on ? '' : 'none';
  updateChrome();   // Add + Dashboard buttons are role-gated (admins only)
}

