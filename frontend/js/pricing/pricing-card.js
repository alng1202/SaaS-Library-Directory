// ---- Pricing --------------------------------------------------------------------
// The Pricing column holds JSON written by api/scrape/pricing-core.js (shape documented there):
// plan tiers with monthly / annual / yearly prices, an Enterprise option, and the page it came
// from. Admin edits use the same shape with `manual: true`, which the backfill never overwrites.
function parsePricing(raw){
  if(!raw) return null;
  try{const p=typeof raw==='string'?JSON.parse(raw):raw;return p&&typeof p==='object'?p:null;}catch(e){return null;}
}
const CURRENCY_SYMBOL={USD:'$',EUR:'€',GBP:'£',CAD:'CA$',AUD:'A$'};
function money(n,currency){
  if(n==null||n===''||isNaN(Number(n))) return '';
  const v=Number(n);
  return (CURRENCY_SYMBOL[currency]||'$')+v.toLocaleString('en-US',{minimumFractionDigits:v%1?2:0,maximumFractionDigits:2});
}
const isFreeTier=t=>t.monthly===0&&(t.annualMonthly==null||t.annualMonthly===0);
// Monthly and Yearly cells for one plan. A yearly figure computed from an annual-billing price is
// what that plan really costs per year. One computed from a month-to-month price is only a guess
// (older saved records still carry them), so Yearly shows a dash instead.
function pricingCellsHtml(t,cur){
  if(t.custom) return `<td colspan="2" class="pc-contact">Contact sales</td>`;
  if(isFreeTier(t)) return `<td colspan="2" class="pc-free">Free</td>`;
  if(t.oneTime) return `<td colspan="2">${money(t.yearly,cur)}<span class="pc-sub">one-time purchase</span></td>`;
  const from=t.startsAt?'<span class="pc-from">from</span> ':'';
  let mo='—';
  if(t.monthly!=null) mo=from+money(t.monthly,cur)+(t.annualMonthly!=null?`<span class="pc-sub">${money(t.annualMonthly,cur)}/mo billed annually</span>`:'');
  else if(t.annualMonthly!=null) mo=from+money(t.annualMonthly,cur)+'<span class="pc-sub">billed annually</span>';
  let yr='—';
  if(t.yearly!=null&&!(t.yearlyEstimated&&t.annualMonthly==null)){
    yr=(t.monthly==null&&t.annualMonthly==null?from:'')+money(t.yearly,cur);
  }
  // Only a monthly price (Okta): the year at that rate, marked as worked out rather than published.
  else if(t.monthly!=null&&t.annualMonthly==null) yr=from+money(round2(t.monthly*12),cur)+'<span class="pc-sub">calculated</span>';
  return `<td>${mo}</td><td>${yr}</td>`;
}
const PRICING_STATUS_TEXT={
  unreadable:'The vendor’s pricing page doesn’t list its prices in a form we can read automatically. Check the page for current plans.',
  quote:'This vendor doesn’t publish a price list. Contact them for a quote.',
  // Neither of these means the vendor sells by quote for certain, but asking for a quote is the
  // useful next step either way. "error" is mostly sites that refuse automated checks (403), not
  // sites that are down, so it no longer blames the website.
  none:'No public prices for this app. Contact the vendor for a quote.',
  error:'Prices for this app aren’t published where we can check them. Contact the vendor for a quote, or see their website.',
  // Bot protection (401/403/429): only a person can read the page, so IT enters it by hand.
  blocked:'The vendor’s website blocks automated price checks, so IT enters this app’s pricing by hand. Until then, see the vendor’s pricing page.'
};
// Usage-based (API) rates for AI apps, shape in pricing-core.js extractUsage(): per-model token
// prices, other metered charges, and the page's notes on discounts and multipliers. Current
// models show; older ones fold away so the card stays readable.
function usageRatesHtml(u,cur){
  const models=Array.isArray(u.models)?u.models:[];
  if(!models.length&&!(u.other||[]).length&&!(u.notes||[]).length) return '';
  const sym=CURRENCY_SYMBOL[cur]||'$';
  // Token rates go below a cent ($0.125, $0.0045), so they keep up to four decimals; within a
  // table every price shows cents once any does, so the columns line up.
  const fmt=(n,cents)=>sym+Number(n).toLocaleString('en-US',{minimumFractionDigits:cents||n%1?2:0,maximumFractionDigits:4});
  const hasCache=models.some(m=>m.cacheRead!=null||m.cacheWrite!=null);
  const table=list=>{
    const cents=list.some(m=>['input','output','cacheRead','cacheWrite'].some(k=>m[k]!=null&&m[k]%1));
    const rate=n=>n==null?'<span class="pc-none">—</span>':fmt(n,cents);
    // A model priced per kind of token (image, audio, text) or per prompt size gets one name and
    // a line per variant, rather than its name repeated on every line.
    const rows=list.map((m,i)=>{
      const cont=i>0&&list[i-1].name===m.name, multi=cont||(list[i+1]&&list[i+1].name===m.name);
      const variant=[m.kind&&m.kind+' tokens',m.condition].filter(Boolean).join(' · ');
      const label=multi?(cont?'':`<span class="pc-model">${esc(m.name)}</span>`)+(variant?`<span class="pc-variant">${esc(variant)}</span>`:''):`${esc(m.name)}${variant?`<span class="pc-sub">${esc(variant)}</span>`:''}`;
      return `<tr class="${cont?'pc-cont':''}${multi&&!cont?' pc-first':''}"><th scope="row">${label}</th><td>${rate(m.input)}</td><td>${rate(m.output)}</td>${hasCache?`<td>${rate(m.cacheRead)}${m.cacheWrite!=null?`<span class="pc-sub">write ${fmt(m.cacheWrite,cents)}</span>`:''}</td>`:''}</tr>`;
    }).join('');
    return `<table class="pc-table pc-rates"><thead><tr><th>Model</th><th>Input</th><th>Output</th>${hasCache?'<th>Cached</th>':''}</tr></thead><tbody>${rows}</tbody></table>`;
  };
  const current=models.filter(m=>!m.legacy),legacy=models.filter(m=>m.legacy);
  let html=`<aside class="usage-card" aria-labelledby="pcUsageTitle"><div class="pc-head"><h3 id="pcUsageTitle">${models.length?'API usage rates':'Included usage'}</h3>${models.length?`<span class="pc-unit">per ${esc(u.per||'1M tokens')}</span>`:''}</div>`;
  if(current.length) html+=table(current);
  if(legacy.length) html+=`<details class="pc-legacy"${current.length?'':' open'}><summary>Older models (${legacy.length})</summary>${table(legacy)}</details>`;
  if((u.other||[]).length) html+=`<dl class="pc-meters">${u.other.map(o=>`<div><dt>${esc(o.name)}</dt><dd>${fmt(o.price)} <span>per ${esc(o.per)}</span></dd></div>`).join('')}</dl>`;
  if((u.notes||[]).length) html+=`<ul class="pc-notes">${u.notes.map(n=>`<li>${esc(n)}</li>`).join('')}</ul>`;
  return html+'</aside>';
}
function pricingCardHtml(a){
  const p=a.pricing, cur=(p&&p.currency)||'USD';
  const tiers=p&&Array.isArray(p.tiers)?p.tiers:[];
  const badges=[];
  if(p&&p.freePlan) badges.push('<span class="pc-badge ok">Free plan</span>');
  // Admins get the scraper's reason in place of the end-user wording, which only says where to look.
  const manualReason=needsManualPricing(a)&&isAdminView()?manualPricingReason(p):'';
  if(manualReason) badges.push(`<span class="pc-badge warn">Needs manual entry</span>`);
  // What Northwind pays gets its own box on top; the vendor's public list below is for comparison.
  const c=a.contract;
  let body=manualReason?`<p class="pc-reason"><b>Why:</b> ${esc(manualReason)}</p>`:'';
  if(!p) body='<p class="pc-msg">Pricing hasn’t been checked for this app yet.</p>';
  else{
    if(tiers.length){
      // Vendors with several product lines (ActiveCampaign: Email / WhatsApp / Email + WhatsApp)
      // get one labelled section per line. Plans with no line come first, unlabelled.
      const order=[...new Set(tiers.map(t=>t.group||''))].sort((x,y)=>(x?1:0)-(y?1:0));
      // Claude Enterprise: a seat price plus usage at the API rates listed below the plans.
      const entExtra=p.enterprise&&/usage/i.test(p.enterprise.note||'')&&p.usage?'<span class="pc-sub">+ usage at API rates</span>':'';
      const row=t=>{const ent=/\b(?:enterprise|corporate)\b/i.test(t.name);
        return `<tr${ent?' class="pc-ent-row"':''}><th scope="row">${esc(t.name)}${t.unit?`<span class="pc-sub">per ${esc(priceUnit(t.unit))}</span>`:''}${ent&&!t.custom?entExtra:''}</th>${pricingCellsHtml(t,cur)}</tr>`;};
      const rows=order.map(g=>(g?`<tr class="pc-group"><th colspan="3" scope="colgroup">${esc(g)}</th></tr>`:'')+tiers.filter(t=>(t.group||'')===g).map(row).join('')).join('');
      body+=`<table class="pc-table"><thead><tr><th>Plan</th><th>Monthly</th><th>Yearly</th></tr></thead><tbody>${rows}</tbody></table>`;
    // "Contact the vendor for a quote" is wrong once Northwind holds the quote.
    }else if(!manualReason&&!c&&!p.usage&&!(p.enterprise&&p.enterprise.price)&&!quoteOffered(p)) body+=`<p class="pc-msg">${esc(p.note||PRICING_STATUS_TEXT[p.status]||PRICING_STATUS_TEXT.none)}</p>`;
    // Shown separately only when no plan row already stands for it, and not when it only says
    // "contact sales" for a vendor that sells by quote (the message above already says so). Custom
    // text such as "Volume discounts available" still shows on a quote-only app.
    const ent=p.enterprise;
    const contactOnly=ent&&!ent.price;
    // A contact-sales plan row under another name (Rev's "Unlimited") already says the same thing.
    if(ent&&ent.available&&!(p.status==='quote'&&enterpriseKind(ent).kind==='contact')&&!(c&&contactOnly)&&!(contactOnly&&tiers.some(t=>t.custom))&&!tiers.some(t=>/\b(?:enterprise|corporate)\b/i.test(t.name))){
      body+=`<div class="pc-enterprise"><div class="pc-ent-k">Enterprise option</div><div>${esc(ent.price||ent.note||'Contact sales for pricing')}</div>${ent.price&&ent.note?`<span class="pc-sub">${esc(ent.note)}</span>`:''}</div>`;
    }
  }
  const link=p&&safeHref(p.sourceUrl)?p.sourceUrl:(safeHref(a.vendorUrl)||'');
  const foot=p&&link?`<p class="pc-foot"><a href="${esc(link)}" target="_blank" rel="noopener">${p.sourceUrl?'Vendor pricing page':'Vendor website'}&nbsp;↗</a></p>`:'';
  const actions=CONFIG.allowEditing&&isAdminView()?`<div class="pc-actions"><button type="button" class="btn${needsManualPricing(a)?'':' ghost'} mini" id="pcEdit">Edit pricing</button><button type="button" class="btn ghost mini" id="pcRecheck">Update pricing</button><span class="pc-sub" id="pcMsg"></span></div>`:'';
  // API usage rates get a card of their own under the plans, so the two price lists don't run together.
  const usage=p&&p.usage?usageRatesHtml(p.usage,cur):'';
  const vcs=isAdminView()?vendorContractsOf(a):[];
  if(!body&&(c||vcs.length)) body='<p class="pc-msg">No public price list. What Northwind pays is in the contract above.</p>';
  const contract=c?`<aside class="contract-card${contractEnded(c)?' expired':''}" aria-label="Northwind contract">${contractBoxHtml(c,{actions:CONFIG.allowEditing&&isAdminView(),card:true})}</aside>`
    :isAdminView()&&!vcs.length?contractStatusCardHtml(a):'';
  return `<div class="pc-stack">${contract}${vcs.map(vendorContractCardHtml).join('')}<aside class="pricing-card" aria-labelledby="pcTitle"><div class="pc-head"><h3 id="pcTitle">Pricing</h3>${badges.join('')}</div>${body}${foot}${actions}</aside>${usage}</div>`;
}
// Admin view, for an app with no contract on file: a line saying what we know, like the Pricing
// box's "doesn't publish a price list". The status is set in Edit app; Edit here adds the contract.
const CONTRACT_CARD_TEXT={unavailable:'Contract information is unavailable.',
  available:'There is a contract for this app. Its details haven’t been added yet.',subscription:'No contract. Users pay for individual subscriptions.'};
function contractStatusCardHtml(a){
  const s=contractStatusOf(a);
  const sub=s==='subscription'?`<div class="pc-sub"><b>${esc(subscriptionSummary(a))}</b></div>`:'';
  const est=s==='subscription'?subscriptionMonthly(a):null;
  return `<aside class="contract-card cs-card" aria-label="Northwind contract"><div class="pc-contract-top"><h3>Northwind contract</h3>${CONFIG.allowEditing?'<span class="pc-contract-links"><button type="button" class="link-btn" id="pcEditContract">Edit</button></span>':''}</div>
    <p class="pc-msg">${CONTRACT_CARD_TEXT[s]}</p>${sub}
    ${est!=null?`<span class="pc-sub">About ${esc(money(est))}/mo at the public price.</span>`:''}</aside>`;
}
// Admin-only. Scrapes server-side, then saves through the normal PATCH so the change is logged.
async function fetchScrapedPricing(a,{signal}={}){
  const r=await fetch(apiUrl('/api/scrape/pricing'),{method:'POST',headers:{'Content-Type':'application/json',...devHeaders()},
    body:JSON.stringify({appUrl:a.appUrl,vendorUrl:a.vendorUrl,name:a.name}),signal});
  const body=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(body.error||`request failed (${r.status})`);
  // How it was read rides along off the record (not enumerable, so it's never saved): readAt when
  // the answer is the background job's browser reading, readingInBackground when one was started.
  const {readAt,readingInBackground,...pricing}=body;
  if(readAt) pricing.checkedAt=readAt;
  Object.defineProperty(pricing,'_meta',{value:{readAt,readingInBackground},enumerable:false});
  return pricing;
}
const BACKGROUND_READ_MSG='This vendor’s page only shows its prices in a browser, so it’s being read in the background. Click Update pricing again in about 2 minutes.';
// Update pricing reads the vendor's site and shows what would change; nothing is saved until the admin
// chooses Save new pricing (or fixes it first under Edit before saving).
async function recheckPricing(a){
  const btn=$('#pcRecheck'),msg=$('#pcMsg');
  btn.disabled=true;btn.textContent='Checking…';msg.textContent='';msg.classList.remove('pc-ok');
  // A check takes 5–20 seconds; Cancel stops waiting for it and changes nothing.
  const ctl=new AbortController(), cancel=cancelButton('pcCancel',()=>ctl.abort());
  btn.after(cancel);
  try{ const next=await fetchScrapedPricing(a,{signal:ctl.signal}); cancel.remove(); openPricingReview(a,next); }
  catch(e){
    cancel.remove();btn.disabled=false;btn.textContent='Update pricing';
    msg.textContent=ctl.signal.aborted?'Update cancelled. Nothing was changed.':'Couldn’t update: '+(e.message||e);
  }
}
function cancelButton(id,onCancel){
  const b=document.createElement('button');b.type='button';b.className='btn ghost mini';b.id=id;b.textContent='Cancel';
  b.onclick=onCancel;return b;
}
// One plan's prices as a line of text, for comparing the saved and re-checked readings.
function tierSummary(t,cur){
  if(!t) return '';
  if(t.custom) return 'Contact sales';
  if(isFreeTier(t)) return 'Free';
  if(t.oneTime) return `${money(t.yearly,cur)} one-time`;
  const parts=[];
  if(t.monthly!=null) parts.push(`${money(t.monthly,cur)}/mo`);
  if(t.annualMonthly!=null) parts.push(`${money(t.annualMonthly,cur)}/mo billed annually`);
  if(t.yearly!=null&&!(t.yearlyEstimated&&t.annualMonthly==null)) parts.push(`${money(t.yearly,cur)}/yr`);
  else if(t.monthly!=null&&t.annualMonthly==null) parts.push(`${money(round2(t.monthly*12),cur)}/yr calculated`);
  return (t.startsAt?'from ':'')+(parts.join(' · ')||'—')+(t.unit?` per ${priceUnit(t.unit)}`:'');
}
const enterpriseSummary=e=>e&&e.available?(e.price||e.note||'Contact sales for pricing'):'';
// The review: saved vs re-checked, plan by plan, then Save / Edit before saving / Cancel (keeps what's saved).
const hasPricing=p=>!!(p&&((p.tiers||[]).length||p.enterprise||(p.usage&&(p.usage.models||[]).length)));
async function openPricingReview(a,next){
  const card=$('#modal .pricing-card'); if(!card) return;
  const meta=next._meta||{};
  if(meta.readingInBackground){ openModal(a); const m=$('#pcMsg'); if(m) m.textContent=BACKGROUND_READ_MSG; return; }
  const readNote=meta.readAt?` Read from the vendor’s website ${fmtDate(meta.readAt)}.`:'';
  const prev=a.pricing||{}, curPrev=prev.currency||'USD', curNext=next.currency||'USD';
  // The check failed (blocked, unreadable, unreachable, no pricing page) but prices are saved: saving
  // would only remove them, so there's nothing to review. Keep them and say why (Adobe blocks checks;
  // its pricing is entered by hand).
  const pricedPlans=p=>(p.tiers||[]).some(t=>!t.custom);
  if(PRICING_FAILED.has(next.status)&&!pricedPlans(next)&&!next.usage&&pricedPlans(prev)){
    openModal(a);
    const m=$('#pcMsg');
    const why={blocked:'The vendor’s website blocks automated price checks',unreadable:'The prices on the vendor’s pricing page couldn’t be read',
      error:'The vendor’s website couldn’t be reached',none:'No pricing page was found on the vendor’s website'}[next.status];
    if(m) m.textContent=`${why}, so the saved pricing${prev.manual?' (entered by hand)':''} is kept. To change it, use Edit pricing.`;
    return;
  }
  // Nothing saved yet (no plans, enterprise option or rates): there's nothing to compare with, so a
  // re-check that found something, even just "Enterprise: contact sales", is saved straight away.
  // No one reviewed it, so the scraper doesn't learn from it.
  if(!hasPricing(prev)&&hasPricing(next)){
    $('#pcMsg').textContent='Saving…';
    try{
      const updated=await updateRecord(a._id,{"Pricing":JSON.stringify(next)},{unreviewed:true});
      Object.assign(a,updated);render();openModal(a);
      const done=$('#pcMsg'); if(done){ done.classList.add('pc-ok'); done.textContent=next.status==='quote'?'✓ Pricing added: this vendor sells by quote.':'✓ Pricing added from the vendor’s website.'; }
    }catch(e){
      const btn=$('#pcRecheck'); if(btn){ btn.disabled=false; btn.textContent='Update pricing'; }
      $('#pcMsg').textContent='Couldn’t save: '+(e.message||e);
    }
    return;
  }
  const key=t=>`${(t.group||'').toLowerCase()}|${String(t.name||'').toLowerCase()}`;
  const before=new Map((prev.tiers||[]).map(t=>[key(t),t])), after=new Map((next.tiers||[]).map(t=>[key(t),t]));
  const keys=[...after.keys(),...[...before.keys()].filter(k=>!after.has(k))];
  const rows=keys.map(k=>{
    const o=before.get(k),n=after.get(k),t=n||o;
    const was=tierSummary(o,curPrev),now=tierSummary(n,curNext);
    const state=!o?'added':!n?'removed':was===now?'same':'changed';
    return {group:t.group||'',label:t.name,was,now,state};
  });
  const extra=[['Enterprise option',enterpriseSummary(prev.enterprise),enterpriseSummary(next.enterprise)]]
    .filter(([,w,n])=>w||n).map(([label,was,now])=>({label,was:was||'—',now:now||'—',state:was===now?'same':!was?'added':!now?'removed':'changed'}));
  const all=[...rows,...extra], changes=all.filter(r=>r.state!=='same').length;
  // Nothing new on the vendor's site: say so on the pricing card instead of a review with nothing to save.
  if(!changes&&next.status===prev.status){
    openModal(a);
    const done=$('#pcMsg'); if(done){ done.classList.add('pc-ok'); done.textContent='✓ No new updates. The vendor’s website shows the same pricing as what’s saved.'+readNote; }
    return;
  }
  const tag={added:'New',removed:'Removed',changed:'Changed'};
  const cell=v=>v?String(v).split(' · ').map(esc).join('<br>'):'—';   // one price per line
  const rowHtml=r=>`<tr class="rv-${r.state}"><th scope="row">${esc(r.label)}${tag[r.state]?`<span class="rv-tag">${tag[r.state]}</span>`:''}</th><td>${cell(r.was)}</td><td>${cell(r.now)}</td></tr>`;
  // Plans under their product-line headings (1Password: Enterprise / Business / Personal), in the
  // Pricing box's order: plans with no line first, then each line; the Enterprise option last.
  const order=[...new Set(rows.map(r=>r.group))].sort((x,y)=>(x?1:0)-(y?1:0));
  const tbody=order.map(g=>(g?`<tr class="pc-group"><th colspan="3" scope="colgroup">${esc(g)}</th></tr>`:'')+rows.filter(r=>r.group===g).map(rowHtml).join('')).join('')+extra.map(rowHtml).join('');
  const warn=[];
  if(prev.manual) warn.push('The current pricing was entered by hand. Saving replaces it with what the vendor’s website says now.');
  if(next.status!=='found'&&(prev.tiers||[]).some(t=>!t.custom)) warn.push(`The vendor’s website gave no plan prices (${esc(manualPricingReason(next)||PRICING_STATUS_TEXT[next.status]||next.status)}). Saving would remove the prices shown now.`);
  // The contract is shown as it stands and is never part of this save: what Northwind pays is a
  // separate record from the vendor's public prices (Save new pricing writes the Pricing field only).
  card.closest('.modal').classList.add('reviewing');   // openModal / openEditForm reset the classes
  card.innerHTML=`<div class="pc-head"><h3 id="pcTitle">Review updated pricing</h3></div>
    ${a.contract?`${contractBoxHtml(a.contract)}<p class="pc-sub" style="margin:-4px 0 12px">The contract isn&rsquo;t changed by updating pricing.</p>`:''}
    <p class="pc-sub" style="margin:0 0 10px">${changes?`${changes} change${changes===1?'':'s'} from what&rsquo;s saved.`:'Same as what&rsquo;s saved.'} Nothing is saved until you choose.${esc(readNote)}</p>
    ${warn.map(w=>`<p class="pc-reason">${w}</p>`).join('')}
    ${all.length?`<table class="pc-table pc-review"><thead><tr><th>Plan</th><th>Saved now</th><th>Vendor&rsquo;s site now</th></tr></thead><tbody>
      ${tbody}
    </tbody></table>`:`<p class="pc-msg">${esc(PRICING_STATUS_TEXT[next.status]||'No prices found.')}</p>`}
    <div class="pc-actions"><button type="button" class="btn mini" id="rv_save">Save new pricing</button><button type="button" class="btn ghost mini" id="rv_edit">Edit before saving</button><button type="button" class="btn ghost mini" id="rv_keep" title="Keep the current pricing">Cancel</button><span class="pc-sub" id="rv_msg"></span></div>`;
  $('#rv_keep').onclick=()=>{ openModal(a); const m=$('#pcMsg'); if(m) m.textContent='Update cancelled. Nothing was changed.'; };
  $('#rv_edit').onclick=()=>{ openEditForm(a,{focus:'pricing'}); loadScrapedPricing(next,a,'e'); markModalClean(); };
  $('#rv_save').onclick=async()=>{
    const btn=$('#rv_save');btn.disabled=true;$('#rv_msg').textContent='Saving…';
    try{
      const updated=await updateRecord(a._id,{"Pricing":JSON.stringify(next)});
      Object.assign(a,updated);render();
      openModal(a,next.status==='found'?'Pricing updated from the vendor’s website.':next.status==='blocked'?'The vendor’s website blocks automated checks. Enter this app’s pricing with Edit pricing.':'Pricing re-checked. The vendor’s website has no prices we could read.');
    }catch(e){btn.disabled=false;$('#rv_msg').textContent='Couldn’t save: '+(e.message||e);}
  };
  markModalClean();
}

