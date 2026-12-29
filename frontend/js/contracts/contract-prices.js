// ---- Northwind contract prices -------------------------------------------------------
// The Contract Pricing column (shape in api/contracts/contracts-core.js): what Northwind pays
// under its current contract, beside the vendor's public Pricing. Admin-only. When the term ends,
// the app is tagged "Contract expired" until it is renewed or a newer contract is imported.
const todayIso=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
const contractExpired=a=>contractEnded(a&&effectiveContract(a));
// The pricing scraper came back without prices and nobody has entered them by hand yet: blocked
// (only that one sets needsManual server-side), unreadable, unreachable, or no pricing page found.
// "quote" is not a failure — the vendor really does sell by quote. Worked out here rather than
// stored, so every existing record picks it up without a re-scrape.
const PRICING_FAILED=new Set(['blocked','unreadable','error','none']);
// A pricing page whose prices couldn't be read but that offers an Enterprise / contact-sales option
// has given the reader an answer (ask the vendor), so it isn't a failure: no "Needs manual entry"
// warning or "couldn't be read" message, just the option and the link (admin rule, 2026-10-13).
const quoteOffered=p=>!!(p&&p.status==='unreadable'&&p.enterprise&&p.enterprise.available&&!(p.tiers||[]).some(t=>!t.custom));
const needsManualPricing=a=>!!(a&&a.pricing&&!a.pricing.manual&&!quoteOffered(a.pricing)&&(a.pricing.needsManual||PRICING_FAILED.has(a.pricing.status)));
// Why the scraper failed, for the admin who has to fill the gap. Uses what the scrape recorded
// (manualReason, a shared-page note, the HTTP error) before falling back to the status.
function manualPricingReason(p){
  if(!p) return '';
  if(p.status==='blocked') return p.manualReason||'The vendor’s website blocks automated price checks.';
  if(p.status==='unreadable') return p.note||'The vendor’s pricing page was found, but its prices couldn’t be read automatically. They may load with JavaScript, sit behind a monthly/annual toggle, or be mixed in with promotional prices.';
  if(p.status==='error'){
    const code=(/\b(\d{3})\b/.exec(p.error||'')||[])[1];
    if(/no URL/i.test(p.error||'')) return 'This app has no App URL or Vendor URL to check.';
    if(code==='404') return 'The vendor’s website returned “page not found” (404), so the App URL or Vendor URL may be out of date.';
    if(code) return `The vendor’s website returned an error (${code}) when it was checked.`;
    return 'The vendor’s website couldn’t be reached when it was checked.';
  }
  if(p.status==='none') return 'No pricing page was found on the vendor’s website.';
  return p.manualReason||'';
}
const isoDays=(from,to)=>Math.round((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400000);
// fmtIso() would read "2026-09-24" as UTC midnight and show the 23rd west of London.
const fmtIso=iso=>{const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(iso||'');return m?new Date(+m[1],m[2]-1,+m[3]).toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'}):'';};
const addDaysIso=(iso,n)=>{const d=new Date(Date.parse(iso+'T00:00:00Z')+n*86400000);return d.toISOString().slice(0,10);};
// `card`: the contract's own box on the app page, headed like the Pricing box under it.
function contractBoxHtml(c,{actions=false,card=false}={}){
  const expired=contractEnded(c);
  const days=c.start&&c.end?isoDays(c.start,c.end)+1:0;
  const multiYear=days>400;
  // Monthly billing is new, so it only changes how the price reads inside the admin view.
  const mo=contractMonthly(c)&&isAdminView();
  const main=mo?`${money(round2((c.yearly??c.total)/12))}/mo`:c.yearly!=null&&multiYear?`${money(c.yearly)}/yr`:days&&days<330?`${money(c.total)}`:`${money(c.yearly??c.total)}/yr`;
  const sub=[mo||multiYear||(days&&days<330)?`${money(c.total)} total`:'',`${c.start?fmtIso(c.start):'?'} – ${fmtIso(c.end)}`].filter(Boolean).join(' · ');
  const left=!expired&&c.end&&c.end>=todayIso()?isoDays(todayIso(),c.end):null;
  const links=actions?`<span class="pc-contract-links"><button type="button" class="link-btn" id="pcEditContract">Edit</button><button type="button" class="link-btn${expired?' strong':''}" id="pcRenew">Renew</button></span>`:'';
  return `<div class="pc-contract${expired?' expired':''}"><div class="pc-contract-top">${card?'<h3>Northwind contract</h3>':'<div class="pc-ent-k">Northwind contract</div>'}${links}</div>
    <div class="pc-contract-price">${main}</div><span class="pc-sub">${esc(sub)}</span>
    ${isAdminView()?contractKindHtml(c):''}${actions?autoRenewToggleHtml(!!c.autoRenew,'pcAutoRenew'):''}${contractNotesHtml(c)}
    ${expired?`<span class="flag">&#9888; Contract expired ${esc(fmtIso(c.end))}. Audit this app and update its price.</span>`
      :left!=null&&left<=90?`<span class="flag">Ends in ${left} day${left===1?'':'s'}</span>`:''}</div>`;
}
// A vendor contract on an app's page: the vendor's price, not the app's. Everything shown is the
// record's own data, so a new vendor contract needs no new wording.
function vendorContractCardHtml(v){
  const c=v.contract,expired=contractEnded(c);
  const names=v.appIds.map(id=>(APPS.find(x=>x._id===id)||{}).name).filter(Boolean);
  const edit=CONFIG.allowEditing?`<span class="pc-contract-links"><button type="button" class="link-btn" data-vc-open="${esc(v.id)}">Edit</button></span>`:'';
  return `<aside class="contract-card vendor-card${expired?' expired':''}" aria-label="Vendor contract"><div class="pc-contract">
    <div class="pc-contract-top"><h3>Vendor contract &middot; ${esc(v.name)}</h3>${edit}</div>
    <div class="pc-contract-price">${money(c.yearly??c.total)}/yr</div>
    <span class="pc-sub">${esc(c.start?fmtIso(c.start):'?')} – ${esc(fmtIso(c.end))}${v.reseller?` · via ${esc(v.reseller)}`:''}</span>
    <span class="pc-sub">Covers ${esc(names.join(', '))}</span>${contractKindHtml(c)}${CONFIG.allowEditing?autoRenewToggleHtml(!!c.autoRenew,'',v.id):''}
    ${expired?`<span class="flag">&#9888; Ended ${esc(fmtIso(c.end))}. Renew it or import the new contract.</span>`:''}</div></aside>`;
}
document.addEventListener('click',e=>{const b=e.target.closest('[data-vc-open]');if(b) openVendorContract(VENDOR_CONTRACTS.find(x=>x.id===b.dataset.vcOpen));});
// A switch for "renews on the same terms": on, an ended term is carried forward instead of shown expired.
function autoRenewToggleHtml(on,id,vendorId){
  return `<button type="button" class="ar-toggle${on?' on':''}" role="switch" aria-checked="${on}"${id?` id="${id}"`:''}${vendorId?` data-vc-auto="${esc(vendorId)}"`:''}>
    <span class="ar-knob" aria-hidden="true"></span>Auto-renews</button>`;
}
// The switch shows its new state straight away: its knob, and the card's Auto-renews tag.
function arShow(btn,c){
  btn.classList.toggle('on',!!c.autoRenew); btn.setAttribute('aria-checked',String(!!c.autoRenew));
  const card=btn.closest('.pc-contract'); if(!card) return;
  card.querySelectorAll('.ct-kind').forEach(el=>el.remove());
  btn.insertAdjacentHTML('beforebegin',contractKindHtml(c));
}
// Saves one switch in the background. Saves for the same contract run one after another, so quick
// double clicks land in order; a failure undoes that click and says why. The page lists redraw once
// the save is in, since an expired tag may come or go.
const arQueue={};
function arSave(k,save,undo){
  arQueue[k]=(arQueue[k]||Promise.resolve()).then(save).then(()=>render(),e=>{ undo(); alert('Couldn’t save Auto-renews: '+(e.message||e)); });
}
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-vc-auto]'); if(!b) return;
  const v=VENDOR_CONTRACTS.find(x=>x.id===b.dataset.vcAuto); if(!v) return;
  const before=v.contract, next={...before,autoRenew:!before.autoRenew,source:before.source||'manual'};
  v.contract=next; arShow(b,next);
  arSave('vendor:'+v.id,async()=>{
    const r=await fetch(apiUrl('/api/vendor-contracts/'+encodeURIComponent(v.id)),{method:'PATCH',headers:{'Content-Type':'application/json',...devHeaders()},
      body:JSON.stringify({contract:next})});
    const body=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(body.error||`request failed (${r.status})`);
  },()=>{ v.contract=before; arShow(b,before); });
});

