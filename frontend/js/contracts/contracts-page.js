// Contracts: what Northwind pays for each app next to the vendor's public price, so pricing can be
// compared across the catalog without opening every app. Admin view only, like contract data.
let ctQuery='', ctFilter='contract', ctSort={key:'name',dir:1}, ctFiltersOpen=false;

const CONTRACT_SOON_DAYS=90;
// Vendor contracts (admins only, /api/vendor-contracts): one contract billed to a vendor that covers
// several apps (Clovity's Atlassian contract). Kept apart from an app's own contract (a.contract),
// so a vendor price is never shown as an app's product price. RESELLER_LIST is the editable reseller list.
let VENDOR_CONTRACTS=[], RESELLER_LIST=[], MATCH_LIST=[], FORMAT_LIST=[];
async function loadVendorContracts(){
  if(!isAdmin()) return;
  try{
    const r=await fetch(apiUrl('/api/vendor-contracts'),{headers:devHeaders()});
    const body=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(body.error||`request failed (${r.status})`);
    VENDOR_CONTRACTS=body.contracts||[]; RESELLER_LIST=body.resellers||[]; MATCH_LIST=body.matches||[]; FORMAT_LIST=body.formats||[];
  }catch(e){ VENDOR_CONTRACTS=[]; }
}
const vendorContractsOf=a=>VENDOR_CONTRACTS.filter(v=>v.contract&&v.appIds.includes(a._id)).sort((x,y)=>(y.contract.start||'').localeCompare(x.contract.start||''));
// What an app's contract status follows: its own price, else the newest vendor contract covering it.
const effectiveContract=a=>a.contract||(vendorContractsOf(a)[0]||{}).contract||null;
// Auto-renewing contracts keep running on the same terms past the end SaaS Manager shows.
const contractEnded=c=>!!(c&&c.end&&c.end<todayIso()&&!c.autoRenew);
// Contract type chips, from the record's own fields (the pricing doc's naming key).
const contractKindHtml=c=>[c.autoRenew?'Auto-renews':''].filter(Boolean).map(t=>`<span class="ct-kind">${esc(t)}</span>`).join('');
// Every app is assumed to have a contract. Its status says what Northwind can record: unavailable
// (there is one, but IT has no permission to add its details), available (its terms are entered)
// or subscription (no contract: users hold individual subscriptions, recorded as a plan and,
// optionally, a seat count). A contract on file, the app's own or a vendor's, reads as available.
const CONTRACT_STATUS={unavailable:'Contract unavailable',available:'Contract available',subscription:'No contract (subscription)'};
const CONTRACT_STATUS_TEXT={unavailable:'There is a contract for this app, but we don’t have permission to add its details.',
  available:'Add the contract’s term and price.',subscription:'No contract: users pay for individual subscriptions.'};
const contractStatusOf=a=>effectiveContract(a)?'available':CONTRACT_STATUS[a.contractStatus]?a.contractStatus:'unavailable';
// The app's public plans, offered as the subscription plan (any other name can be typed).
const subscriptionPlanNames=a=>[...new Set(((a.pricing&&a.pricing.tiers)||[]).map(t=>t.group?`${t.group} · ${t.name}`:t.name).filter(Boolean))];
// What a subscription costs a month at the plan's public per-seat price, when the plan matches a
// public plan and the seats are known; null otherwise.
function subscriptionMonthly(a){
  if(!a.subscriptionPlan||!a.subscriptionSeats) return null;
  const t=((a.pricing&&a.pricing.tiers)||[]).find(t=>(t.group?`${t.group} · ${t.name}`:t.name).toLowerCase()===a.subscriptionPlan.toLowerCase());
  const per=t&&(t.monthly??t.annualMonthly);
  return per!=null?round2(per*a.subscriptionSeats):null;
}
const subscriptionSummary=a=>[a.subscriptionPlan||'Plan not set',a.subscriptionSeats?`${a.subscriptionSeats} seat${a.subscriptionSeats===1?'':'s'}`:''].filter(Boolean).join(' · ');
// Plan (required) and seats (optional) inputs, shared by the contract box and Edit app.
function subscriptionFieldsHtml(a,prefix){
  const plans=subscriptionPlanNames(a);
  return `<div class="cs-sub-fields"><div><label for="${prefix}_plan">Plan *</label><input id="${prefix}_plan" list="${prefix}_plans" value="${esc(a.subscriptionPlan||'')}" placeholder="${esc(plans[0]?`e.g. ${plans[0]}`:'e.g. Business')}">
    <datalist id="${prefix}_plans">${plans.map(n=>`<option value="${esc(n)}">`).join('')}</datalist></div>
    <div><label for="${prefix}_seats">Seats</label><input id="${prefix}_seats" type="number" min="1" step="1" inputmode="numeric" value="${a.subscriptionSeats||''}" placeholder="Optional"></div></div>`;
}
// {error} or {fields} with only what changed, for the app record.
function readSubscriptionFields(a,prefix){
  const plan=$(`#${prefix}_plan`).value.trim(),raw=$(`#${prefix}_seats`).value.trim(),seats=raw?Number(raw):null;
  if(!plan) return {error:'Choose the subscription plan.'};
  if(raw&&!(Number.isInteger(seats)&&seats>0)) return {error:'Seats must be a whole number, or left blank.'};
  const fields={};
  if(plan!==(a.subscriptionPlan||'')) fields["Subscription Plan"]=plan;
  if(seats!==(a.subscriptionSeats||null)) fields["Subscription Seats"]=seats;
  return {fields};
}
function contractState(a){
  const c=effectiveContract(a); if(!c) return 'none';
  if(contractEnded(c)) return 'expired';
  if(c.autoRenew&&c.end<todayIso()) return 'active';
  return c.end&&isoDays(todayIso(),c.end)<=CONTRACT_SOON_DAYS?'soon':'active';
}
// The cheapest paid plan's monthly price, plus a short line about the rest of the list.
function publicPriceSummary(a){
  const p=a.pricing; if(!p) return {text:'Not checked yet',cls:'ct-none',sortVal:null};
  if(needsManualPricing(a)) return {text:'Needs manual entry',cls:'ct-warn',sortVal:null};
  const cur=p.currency||'USD', tiers=Array.isArray(p.tiers)?p.tiers:[];
  const plans=tiers.length?`${tiers.length} plan${tiers.length===1?'':'s'}`:'';
  const paid=tiers.filter(t=>!t.custom&&!t.oneTime&&!isFreeTier(t)).map(t=>({t,mo:t.monthly??t.annualMonthly})).filter(x=>x.mo!=null);
  if(paid.length){
    const lo=paid.reduce((m,x)=>x.mo<m.mo?x:m), unit=priceUnit(lo.t.unit);
    return {text:`from ${money(lo.mo,cur)}${unit?'/'+unit:''}/mo`,sub:[p.freePlan&&'Free plan',plans].filter(Boolean).join(' · '),sortVal:lo.mo};
  }
  const once=tiers.find(t=>t.oneTime&&t.yearly!=null);
  if(once) return {text:`${money(once.yearly,cur)} one-time`,sub:plans,sortVal:once.yearly/12};
  if(p.freePlan||tiers.some(isFreeTier)) return {text:'Free',sub:plans,sortVal:0};
  if(p.usage&&(p.usage.models||[]).length) return {text:'Usage-based',sub:'API rates',sortVal:null};
  return {text:'Contact sales',cls:'ct-none',sortVal:null};
}
function renderContractsAdmin(){
  const v=$('#contractsView'); if(!v||!isAdminView()) return;
  countEl.textContent='';
  const rows=APPS.map((a,i)=>({a,i,state:contractState(a),price:publicPriceSummary(a)}));
  const FILTERS=[
    ['contract','With contract',r=>r.state!=='none'],
    ['soon',`Ending in ${CONTRACT_SOON_DAYS} days`,r=>r.state==='soon'],
    ['expired','Expired',r=>r.state==='expired'],
    ['unavailable','Contract unavailable',r=>contractStatusOf(r.a)==='unavailable'],
    ['pending','Available, not entered',r=>r.state==='none'&&contractStatusOf(r.a)==='available'],
    ['subscription','No contract (subscription)',r=>contractStatusOf(r.a)==='subscription'],
    ['manual','Needs manual pricing',r=>needsManualPricing(r.a)],
    ['all','All apps',()=>true],
  ];
  const test=(FILTERS.find(f=>f[0]===ctFilter)||FILTERS[0])[2];
  const q=ctQuery.trim().toLowerCase();
  const sortVal={
    name:r=>(r.a.name||'').toLowerCase(),
    pays:r=>{const c=effectiveContract(r.a);return c?Number(c.yearly??c.total)||0:null;},
    ends:r=>{const c=effectiveContract(r.a);return c&&c.end||null;},
    price:r=>r.price.sortVal,
  }[ctSort.key];
  // Blanks always sort last, whichever way the column is sorted.
  const shown=rows.filter(r=>test(r)&&(!q||`${r.a.name} ${r.a.vendor}`.toLowerCase().includes(q))).sort((x,y)=>{
    const a=sortVal(x),b=sortVal(y);
    if(a==null||b==null) return a==null&&b==null?0:a==null?1:-1;
    return (a<b?-1:a>b?1:0)*ctSort.dir||(x.a.name||'').localeCompare(y.a.name||'');
  });
  // Product prices plus each vendor contract once: a vendor price is never counted per app.
  const running=c=>c&&c.end&&(c.end>=todayIso()||c.autoRenew);
  const liveProducts=APPS.filter(a=>running(a.contract)), liveVendors=VENDOR_CONTRACTS.filter(v=>running(v.contract));
  const live={length:liveProducts.length+liveVendors.length};
  const annual=[...liveProducts.map(a=>a.contract),...liveVendors.map(v=>v.contract)].reduce((sum,c)=>sum+(Number(c.yearly??c.total)||0),0);
  const sortBtn=(key,label)=>`<button type="button" class="ct-sort${ctSort.key===key?' on':''}" data-ct-sort="${key}">${label}${ctSort.key===key?(ctSort.dir>0?' &uarr;':' &darr;'):''}</button>`;
  // Apps covered by a vendor contract are grouped under it: the group row carries the vendor price
  // once; each app below shows its own product price when it has one, else "Included".
  const vstate=c=>contractEnded(c)?'expired':c.end<todayIso()||isoDays(todayIso(),c.end)>CONTRACT_SOON_DAYS?'active':'soon';
  const groupRow=v=>{
    const c=v.contract,state=vstate(c);
    const left=state==='soon'?isoDays(todayIso(),c.end):null;
    const flag=state==='expired'?'<span class="flag no">Expired</span>':state==='soon'?`<span class="flag">Ends in ${left} day${left===1?'':'s'}</span>`:'';
    return `<button type="button" class="ct-row ct-group" data-ct-vendor="${esc(v.id)}"><div class="ct-name">${esc(v.name)}<span class="ct-sub">Vendor contract${v.reseller?` · via ${esc(v.reseller)}`:''} · ${v.appIds.length} app${v.appIds.length===1?'':'s'}</span></div>
      <div>${money(c.yearly??c.total)}/yr${c.total!==(c.yearly??c.total)?`<span class="ct-sub">${money(c.total)} total</span>`:''}</div>
      <div><div>${esc(c.start?fmtIso(c.start):'?')} &ndash; ${esc(fmtIso(c.end))}</div>${flag}${contractKindHtml(c)}</div><div></div></button>`;
  };
  const body=[],done=new Set();
  for(const r of shown){
    const v=vendorContractsOf(r.a)[0];
    if(!v){ body.push(row(r)); continue; }
    if(done.has(v.id)) continue; done.add(v.id);
    body.push(groupRow(v),...shown.filter(x=>(vendorContractsOf(x.a)[0]||{}).id===v.id).map(m=>row(m,v)));
  }
  function row({a,i,state,price},member){
    const c=a.contract;
    if(member&&c) state=contractState({...a,contract:c});
    const vendor=a.vendor&&a.vendor.trim().toLowerCase()!==(a.name||'').trim().toLowerCase()?`<span class="ct-sub">${esc(a.vendor)}</span>`:'';
    const pays=member&&!c?`<span class="ct-included">Included</span><span class="ct-sub">in the ${esc(member.name)} vendor contract</span>`:c?`${contractMonthly(c)?`${money(round2((c.yearly??c.total)/12))}/mo`:`${money(c.yearly??c.total)}/yr`}${c.total!=null&&c.yearly!=null&&c.total!==c.yearly?`<span class="ct-sub">${money(c.total)} total</span>`:''}`
      :subscriptionMonthly(a)!=null&&contractStatusOf(a)==='subscription'?`~${money(subscriptionMonthly(a))}/mo<span class="ct-sub">at the public price</span>`:'<span class="ct-none">&mdash;</span>';
    const left=state==='soon'?isoDays(todayIso(),c.end):null;
    const flag=state==='expired'?'<span class="flag no">Expired</span>':state==='soon'?`<span class="flag">Ends in ${left} day${left===1?'':'s'}</span>`:'';
    const term=c?`<div>${esc(c.start?fmtIso(c.start):'?')} &ndash; ${esc(fmtIso(c.end))}</div>${flag}${contractKindHtml(c)}`:contractStatusOf(a)==='subscription'?`<div>Subscription</div><span class="ct-sub">${esc(subscriptionSummary(a))}</span>`
      :`<span class="ct-none">${contractStatusOf(a)==='available'?'Available, not entered':CONTRACT_STATUS[contractStatusOf(a)]}</span>`;
    return `<button type="button" class="ct-row${member?' ct-member':''}" data-ct-app="${i}"><div class="ct-name">${esc(a.name||'(unnamed)')}${vendor}</div>
      <div>${pays}${member&&c?'<span class="ct-sub">Own price</span>':''}</div><div>${member&&!c?'':term}</div><div class="${price.cls||''}">${esc(price.text)}${price.sub?`<span class="ct-sub">${esc(price.sub)}</span>`:''}</div>
      ${c&&(c.adminNote||c.userNote)?`<div class="ct-notes">${contractNotesHtml(c)}</div>`:''}</button>`;
  }
  const hadFocus=document.activeElement&&document.activeElement.id==='ctQ';
  v.innerHTML=`
    <div class="view-head"><div>
      <button class="btn ghost back-link" id="ctBack">&larr; Back to dashboard</button>
      <h2>Contracts</h2>
      <div class="sub">${live.length} active contract${live.length===1?'':'s'} &middot; ${money(annual)}/yr</div>
    </div>${CONFIG.allowEditing?'<div class="head-actions"><button type="button" class="btn ghost" id="ctResellers">Import rules</button><button type="button" class="btn ghost" id="ctNewVendor">New vendor contract</button><button type="button" class="btn" id="ctImport">Import contracts</button></div>':''}</div>
    <div class="ct-tools">
      <input class="ent-input" id="ctQ" type="search" placeholder="Search apps or vendors&hellip;" autocomplete="off" value="${esc(ctQuery)}">
      <div class="ct-filter">
        <button type="button" class="ct-filter-btn" id="ctFilterBtn" aria-expanded="${ctFiltersOpen}" aria-controls="ctPills">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>
          Filter: ${(FILTERS.find(f=>f[0]===ctFilter)||FILTERS[0])[1]}<span class="filter-n">${shown.length}</span>
        </button>
        <div class="ct-pills" id="ctPills" role="dialog" aria-label="Contract filters"${ctFiltersOpen?'':' hidden'}>${FILTERS.map(([id,label,f])=>`<button type="button" class="ct-pill${ctFilter===id?' on':''}" data-ct-filter="${id}">${label}<b>${rows.filter(f).length}</b></button>`).join('')}</div>
      </div>
    </div>
    <div class="ct-table">
      <div class="ct-row ct-head"><div>${sortBtn('name','App')}</div><div>${sortBtn('pays','Northwind pays')}</div><div>${sortBtn('ends','Contract term')}</div><div>${sortBtn('price','Public price')}</div></div>
      ${body.join('')||'<div class="empty" style="padding:20px">No apps match.</div>'}
    </div>`;
  $('#ctBack').onclick=()=>navigateTo('dashboard');
  const imp=$('#ctImport'); if(imp) imp.onclick=()=>openContractImport();
  const nv=$('#ctNewVendor'); if(nv) nv.onclick=()=>openVendorContract(null);
  const rs=$('#ctResellers'); if(rs) rs.onclick=()=>openImportRules();
  v.querySelectorAll('[data-ct-vendor]').forEach(b=>b.onclick=()=>openVendorContract(VENDOR_CONTRACTS.find(x=>x.id===b.dataset.ctVendor)));
  const qIn=$('#ctQ');
  qIn.oninput=()=>{ ctQuery=qIn.value; renderContractsAdmin(); };
  if(hadFocus){ qIn.focus(); qIn.setSelectionRange(qIn.value.length,qIn.value.length); }
  $('#ctFilterBtn').onclick=()=>{ ctFiltersOpen=!ctFiltersOpen; renderContractsAdmin(); };
  v.querySelectorAll('[data-ct-filter]').forEach(b=>b.onclick=()=>{ ctFilter=b.dataset.ctFilter; ctFiltersOpen=false; renderContractsAdmin(); });
  v.querySelectorAll('[data-ct-sort]').forEach(b=>b.onclick=()=>{
    const k=b.dataset.ctSort; ctSort=ctSort.key===k?{key:k,dir:-ctSort.dir}:{key:k,dir:k==='pays'?-1:1}; renderContractsAdmin();
  });
  v.querySelectorAll('[data-ct-app]').forEach(b=>b.onclick=()=>openModal(APPS[+b.dataset.ctApp]));
}
