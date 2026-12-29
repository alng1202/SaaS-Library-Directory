// Edit form: laid out like the Pricing box (Plan / Monthly / Yearly, section headings, enterprise
// box). Reading the editor back produces the same JSON shape the scraper writes.
// Same three units as priceUnit() in pricing-core.js. Records saved before the list was cut down
// may still say seat, member, license or host; priceUnit() maps those so the dropdown and the
// Pricing box show them as per user or per device instead of silently dropping them.
const PRICE_UNITS=['','user','device'];
const priceUnit=u=>{u=String(u||'').trim().toLowerCase();return !u?'':/^(?:device|endpoint|host)s?$/.test(u)?'device':'user';};
const PE_HANDLE='<button type="button" class="pe-handle" aria-label="Drag to reorder (or use arrow keys)" title="Drag to reorder">&#x2807;</button>';
function pricingRowHtml(t={}){
  const num=v=>v==null?'':esc(String(v));
  const estYear=t.yearlyEstimated&&t.yearly!=null;
  // The second line (unit, Contact sales, billed-annually price) shows only when it carries
  // something; otherwise it appears once the row is clicked into, so unused rows stay one line.
  const meta=t.custom||priceUnit(t.unit)||Number(t.annualMonthly)>0;
  return `<div class="pe-row pe-plan${t.custom?' is-custom':''}${meta?' has-meta':''}">
    ${PE_HANDLE}
    <input class="pe-name" placeholder="Plan name" value="${esc(t.name||'')}" aria-label="Plan name">
    <input class="pe-mo" inputmode="decimal" placeholder="—" value="${num(t.monthly)}" aria-label="Monthly price, billed monthly">
    <input class="pe-yr" inputmode="decimal" placeholder="—" value="${estYear?'':num(t.yearly)}" aria-label="Yearly price (leave blank to work it out)">
    <span class="pe-contact-text">Contact sales</span>
    <button type="button" class="vendor-contact-remove pe-remove" aria-label="Remove plan">&times;</button>
    <div class="pe-plan-meta">
      <select class="pe-unit" aria-label="Priced per">${PRICE_UNITS.map(u=>`<option value="${u}"${priceUnit(t.unit)===u?' selected':''}>${u?'per '+u:'flat price'}</option>`).join('')}</select>
      <label class="pe-custom"><input type="checkbox" class="pe-cust"${t.custom?' checked':''}>Contact sales</label>
    </div>
    <div class="pe-am-wrap"><input class="pe-am" inputmode="decimal" placeholder="—" value="${num(t.annualMonthly)}" aria-label="Price per month when billed annually">/mo billed annually</div>
  </div>`;
}
// A section heading (a product line such as Email or WhatsApp). Plans below it, up to the next
// heading, belong to it — the same way the Pricing box groups them.
function pricingSectionHtml(name=''){
  return `<div class="pe-row pe-sec">${PE_HANDLE}<input class="pe-sec-name" placeholder="Section name, e.g. Email" value="${esc(name)}" aria-label="Section name"><button type="button" class="vendor-contact-remove pe-remove" aria-label="Remove section heading">&times;</button></div>`;
}
// The enterprise option is one of three kinds, so every app words it the same way:
//   contact — "Contact sales for pricing"
//   priced  — a monthly and/or yearly price, typed as numbers and formatted on save
//   custom  — free text for anything else ("From $15,000/yr", "Volume discounts available")
// Older and scraped records carry only { price, note }, so the kind is inferred from those.
const ENT_CONTACT='Contact sales for pricing';
function enterpriseKind(ent){
  if(!ent||!ent.available) return {kind:''};
  if(ent.kind==='priced') return {kind:'priced',monthly:ent.monthly??null,yearly:ent.yearly??null};
  if(ent.kind==='custom') return {kind:'custom',text:ent.price||ent.note||''};
  if(ent.kind==='contact'||(!ent.price&&(!ent.note||/\bcontact\b|\bquote\b/i.test(ent.note)))) return {kind:'contact'};
  return {kind:'custom',text:ent.price||ent.note};   // a scraped price's note ("Published starting price") is a caption, not part of it
}
function enterpriseEditorHtml(ent){
  const e=enterpriseKind(ent),num=v=>v==null?'':esc(String(v));
  const opt=(kind,label)=>`<label class="pe-ent-opt"><input type="checkbox" class="pe-ent-choice" value="${kind}"${e.kind===kind?' checked':''}>${label}</label>`;
  return `<div class="pe-enterprise" id="pe_entbox" data-kind="${e.kind}">
      <div class="pe-ent-k">Enterprise option</div>
      ${opt('contact',ENT_CONTACT)}
      ${opt('priced','Monthly and yearly price')}
      <div class="pe-ent-fields" data-for="priced">
        <input id="pe_ent_mo" inputmode="decimal" placeholder="Per month" value="${num(e.monthly)}" aria-label="Enterprise price per month">
        <input id="pe_ent_yr" inputmode="decimal" placeholder="Per year" value="${num(e.yearly)}" aria-label="Enterprise price per year">
      </div>
      ${opt('custom','Custom')}
      <div class="pe-ent-fields" data-for="custom"><input id="pe_ent" value="${esc(e.text||'')}" placeholder="e.g. From $15,000/yr, or Volume discounts available" aria-label="Custom enterprise option"></div>
    </div>`;
}
// One-line summaries shown on the collapsed Enterprise / Token usage sections of the editor.
function peEntSummary(ent){
  const e=enterpriseKind(ent);
  return e.kind==='contact'?'Contact sales':e.kind==='custom'?(e.text||'Custom'):e.kind==='priced'?[e.monthly!=null?money(e.monthly)+'/mo':'',e.yearly!=null?money(e.yearly)+'/yr':''].filter(Boolean).join(' · ')||'Priced':'None';
}
function usageSummary(u){
  if(!u) return 'Off';
  const n=(u.models||[]).length;
  return n?`${n} model${n===1?'':'s'}`:'On';
}
function readEnterpriseEditor(root,currency){
  const box=root.querySelector('#pe_entbox .pe-ent-choice:checked'); if(!box) return null;
  if(box.value==='contact') return {available:true,kind:'contact',price:null,note:ENT_CONTACT};
  if(box.value==='custom'){
    const text=root.querySelector('#pe_ent').value.trim();
    return text?{available:true,kind:'custom',price:/\d/.test(text)?text:null,note:/\d/.test(text)?'':text}:null;
  }
  const monthly=priceNum(root.querySelector('#pe_ent_mo').value),yearly=priceNum(root.querySelector('#pe_ent_yr').value);
  if(monthly==null&&yearly==null) return null;
  const parts=[monthly!=null?money(monthly,currency)+'/mo':'',yearly!=null?money(yearly,currency)+'/yr':''].filter(Boolean);
  return {available:true,kind:'priced',monthly,yearly,price:parts.join(' or '),note:''};
}
// Token usage: API rates for AI apps (per-model input / output / cached token prices, other
// metered charges, notes), the "API usage rates" box on the app's Pricing card. Admins switch it on
// for an app with token pricing and edit it here; switched off, saving removes the rates.
const usageNum=v=>v==null?'':esc(String(v));
function usageModelRowHtml(m={}){
  return `<div class="pe-urow pe-umodel" data-condition="${esc(m.condition||'')}" data-cachewrite="${usageNum(m.cacheWrite)}">
    <input class="pu-name" value="${esc(m.name||'')}" placeholder="Model, e.g. GPT-6 Astra" aria-label="Model">
    <input class="pu-kind" value="${esc(m.kind||'')}" placeholder="Tokens (optional), e.g. Image" aria-label="Kind of tokens">
    <label class="pu-f pu-in-f"><span>Input</span><input class="pu-in" inputmode="decimal" value="${usageNum(m.input)}" placeholder="—"></label>
    <label class="pu-f pu-out-f"><span>Output</span><input class="pu-out" inputmode="decimal" value="${usageNum(m.output)}" placeholder="—"></label>
    <label class="pu-f pu-cache-f"><span>Cached</span><input class="pu-cache" inputmode="decimal" value="${usageNum(m.cacheRead)}" placeholder="—"></label>
    <label class="pu-old" title="Shown under Older models"><input type="checkbox" class="pu-legacy"${m.legacy?' checked':''}>Older</label>
    <button type="button" class="pe-remove pu-remove" aria-label="Remove model">&times;</button></div>`;
}
function usageOtherRowHtml(o={}){
  return `<div class="pe-urow pe-uother">
    <input class="pu-name" value="${esc(o.name||'')}" placeholder="Charge, e.g. Web search" aria-label="Charge">
    <label class="pu-f pu-price-f"><span>Price</span><input class="pu-price" inputmode="decimal" value="${usageNum(o.price)}" placeholder="—"></label>
    <label class="pu-f pu-per-f"><span>Per</span><input class="pu-per" value="${esc(o.per||'')}" placeholder="e.g. 1K calls"></label>
    <button type="button" class="pe-remove pu-remove" aria-label="Remove charge">&times;</button></div>`;
}
function usageEditorHtml(u){
  const on=!!u;
  return `<div class="pe-usage${on?' on':''}" id="pe_usage">
      <label class="pe-ent-opt"><input type="checkbox" id="pe_usage_on"${on?' checked':''}>Token usage <span class="pc-sub">API rates, for AI apps priced by tokens</span></label>
      <div class="pe-usage-body">
        <div class="pe-usage-per"><label for="pe_usage_per">Token prices are per</label><input id="pe_usage_per" value="${esc((u&&u.per)||'1M tokens')}"></div>
        <div class="pe-ent-k">Models</div>
        <div id="pe_umodels">${((u&&u.models)||[]).map(usageModelRowHtml).join('')}</div>
        <button type="button" class="btn ghost mini" id="pe_uaddmodel">+ Add model</button>
        <div class="pe-ent-k">Other charges</div>
        <div id="pe_uother">${((u&&u.other)||[]).map(usageOtherRowHtml).join('')}</div>
        <button type="button" class="btn ghost mini" id="pe_uaddother">+ Add charge</button>
        <div class="pe-ent-k">Notes</div>
        <textarea id="pe_unotes" rows="3" placeholder="One per line, e.g. Batch API: 50% off inputs and outputs">${esc(((u&&u.notes)||[]).join('\n'))}</textarea>
      </div>
    </div>`;
}
function readUsageEditor(root){
  const on=root.querySelector('#pe_usage_on'); if(!on||!on.checked) return null;
  const v=(row,c)=>row.querySelector(c).value.trim();
  const models=[...root.querySelectorAll('#pe_umodels .pe-umodel')].map(r=>{
    const m={name:v(r,'.pu-name')};
    if(v(r,'.pu-kind')) m.kind=v(r,'.pu-kind');
    if(r.dataset.condition) m.condition=r.dataset.condition;
    return {...m,legacy:r.querySelector('.pu-legacy').checked,input:priceNum(v(r,'.pu-in')),output:priceNum(v(r,'.pu-out')),
      cacheRead:priceNum(v(r,'.pu-cache')),cacheWrite:priceNum(r.dataset.cachewrite)};
  }).filter(m=>m.name&&(m.input!=null||m.output!=null||m.cacheRead!=null));
  const other=[...root.querySelectorAll('#pe_uother .pe-uother')].map(r=>({name:v(r,'.pu-name'),price:priceNum(v(r,'.pu-price')),per:v(r,'.pu-per')}))
    .filter(o=>o.name&&o.price!=null);
  const notes=root.querySelector('#pe_unotes').value.split('\n').map(x=>x.trim()).filter(Boolean);
  if(!models.length&&!other.length&&!notes.length) return null;   // switched on but left empty: nothing to keep
  return {per:root.querySelector('#pe_usage_per').value.trim()||'1M tokens',models,other,notes};
}
function wireUsageEditor(){
  const box=$('#pe_usage'),on=$('#pe_usage_on'); if(!box) return;
  const wire=row=>{row.querySelector('.pu-remove').onclick=()=>row.remove();};
  box.querySelectorAll('.pe-urow').forEach(wire);
  const add=(list,html)=>{const tmp=document.createElement('div');tmp.innerHTML=html;const row=tmp.firstElementChild;$(list).appendChild(row);wire(row);row.querySelector('input').focus();};
  $('#pe_uaddmodel').onclick=()=>add('#pe_umodels',usageModelRowHtml());
  $('#pe_uaddother').onclick=()=>add('#pe_uother',usageOtherRowHtml());
  on.onchange=()=>{
    box.classList.toggle('on',on.checked);
    // A fresh section starts with one empty model row to fill in.
    if(on.checked&&!box.querySelector('.pe-urow')) add('#pe_umodels',usageModelRowHtml());
  };
}
function pricingEditorHtml(p){
  const tiers=(p&&p.tiers)||[];
  // Same order as the Pricing box: plans with no section first, then each section in turn.
  const order=[...new Set(tiers.map(t=>t.group||''))].sort((x,y)=>(x?1:0)-(y?1:0));
  const rows=order.map(g=>(g?pricingSectionHtml(g):'')+tiers.filter(t=>(t.group||'')===g).map(pricingRowHtml).join('')).join('');
  return `<div class="pricing-editor" id="pe">
    <div class="pe-table">
      <div class="pe-thead" aria-hidden="true"><span></span><span>Plan</span><span>Monthly</span><span>Yearly</span><span></span></div>
      <div id="pe_rows">${rows}</div><div class="pe-empty">No plans yet.</div>
    </div>
    <div class="pe-actions">
      <button type="button" class="btn ghost mini" id="pe_add">+ Add plan</button>
      <button type="button" class="btn ghost mini" id="pe_addsec">+ Add section</button>
      <button type="button" class="link-btn danger-link" id="pe_clear">Clear pricing</button>
    </div>
    <div class="pe-actions pe-pull">
      <button type="button" class="btn ghost mini" id="pe_recheck">Pull pricing data</button>
      <span class="pc-sub" id="pe_msg" style="display:inline"></span>
    </div>
    <details class="pe-fold"><summary><span>Enterprise option</span><span class="pe-fold-sum" data-sum="ent">${esc(peEntSummary(p&&p.enterprise))}</span></summary>${enterpriseEditorHtml(p&&p.enterprise)}</details>
    <details class="pe-fold"><summary><span>Token usage</span><span class="pe-fold-sum" data-sum="usage">${esc(usageSummary(p&&p.usage))}</span></summary>${usageEditorHtml(p&&p.usage)}</details>
    <div class="pe-meta">
      <div><label for="pe_cur">Currency</label><select id="pe_cur">${Object.keys(CURRENCY_SYMBOL).map(c=>`<option${((p&&p.currency)||'USD')===c?' selected':''}>${c}</option>`).join('')}</select></div>
      <div class="pe-wide"><label for="pe_src">Pricing page URL</label><input id="pe_src" type="url" value="${esc((p&&p.sourceUrl)||'')}" placeholder="https://..."></div>
    </div>
  </div>`;
}
const readPricingEditorSafe=()=>{try{const v=readPricingEditor();return typeof v==='string'?JSON.parse(v):v;}catch{return null;}};
const priceNum=v=>{const s=String(v||'').replace(/[^0-9.]/g,'');return s===''||isNaN(Number(s))?null:Number(s);};
// Two numbers in one box ("6000-7000", "6,000 / 7,000") would read as one run of digits (60007000).
const twoAmounts=v=>/\d[^\d.,]+\d/.test(String(v||'').trim());
const round2=n=>Math.round(n*100)/100;
// `root` defaults to the open form; pass a detached copy to read what a pricing object would look
// like on screen (used to tell whether a re-checked result was edited before saving).
function readPricingEditor(root=document){
  const q=s=>root.querySelector(s);
  let section='';
  const tiers=[...root.querySelectorAll('#pe_rows .pe-row')].map(row=>{
    if(row.classList.contains('pe-sec')){section=row.querySelector('.pe-sec-name').value.trim();return null;}
    const t={name:row.querySelector('.pe-name').value.trim(),monthly:priceNum(row.querySelector('.pe-mo').value),
      annualMonthly:priceNum(row.querySelector('.pe-am').value),yearly:priceNum(row.querySelector('.pe-yr').value),
      yearlyEstimated:false,unit:row.querySelector('.pe-unit').value,startsAt:false,oneTime:false,custom:row.querySelector('.pe-cust').checked};
    if(section) t.group=section;
    if(t.yearly==null&&t.annualMonthly!=null){t.yearly=round2(t.annualMonthly*12);t.yearlyEstimated=true;}
    return t;
  }).filter(t=>t&&t.name);
  const enterprise=readEnterpriseEditor(root,q('#pe_cur').value);
  // An enterprise price typed as Custom text ("$40 per month") counts too, or the app saves as
  // "quote" and the Pricing box shows "doesn't publish a price list" in place of it.
  const priced=tiers.some(t=>!t.custom&&(t.monthly!=null||t.annualMonthly!=null||t.yearly!=null))||!!(enterprise&&enterprise.price);
  const usage=readUsageEditor(root);
  const rated=!!(usage&&(usage.models.length||usage.other.length));
  return {v:1,status:priced||rated?'found':enterprise?'quote':'none',sourceUrl:q('#pe_src').value.trim(),
    currency:q('#pe_cur').value,freePlan:tiers.some(isFreeTier),tiers,enterprise,...(usage?{usage}:{})};
}
// Compares what the admin can see, so opening and saving the form untouched never marks pricing
// as hand-entered (which would stop future refreshes for no reason).
const pricingEditorKey=p=>JSON.stringify(p,['status','sourceUrl','currency','freePlan','tiers','group','name','monthly','annualMonthly','yearly','unit','custom','enterprise','available','kind','price','note',
  'usage','per','models','other','notes','condition','legacy','input','output','cacheRead','cacheWrite']);
function wirePricingEditor(a,prefix='e'){
  const rows=$('#pe_rows'),msg=$('#pe_msg');
  wireUsageEditor();
  const wireRow=row=>{
    row.querySelector('.pe-remove').onclick=()=>{row.remove();};
    if(row.classList.contains('pe-plan')){
      // Yearly shows what it will be worked out as while it's left blank (only from an annual-billing price).
      const yr=row.querySelector('.pe-yr'),mo=row.querySelector('.pe-mo'),am=row.querySelector('.pe-am'),cust=row.querySelector('.pe-cust');
      const est=()=>{const a=priceNum(am.value),m=priceNum(mo.value);yr.placeholder=a!=null?String(round2(a*12)):'—';};
      mo.addEventListener('input',est);am.addEventListener('input',est);est();
      // The other way round, /mo billed annually is filled in as Yearly ÷ 12 and follows Yearly as
      // it's edited — until the admin types their own figure there, which is then left alone.
      // A saved value that already equals Yearly ÷ 12 counts as filled in, so it keeps following.
      const amFromYear=()=>{const y=priceNum(yr.value);return y==null?'':String(round2(y/12));};
      let amAuto=am.value===''||am.value===amFromYear();
      yr.addEventListener('input',()=>{ if(amAuto){ am.value=amFromYear(); est(); } });
      am.addEventListener('input',()=>{ amAuto=am.value===''; });
      cust.onchange=()=>row.classList.toggle('is-custom',cust.checked);
    }
    const handle=row.querySelector('.pe-handle');
    // Pointer events (not HTML5 drag-and-drop) so reordering also works on touch screens. The
    // dragged row follows the pointer and the rows it passes slide out of its way; the DOM is only
    // reordered on release, so nothing jumps mid-drag.
    handle.onpointerdown=e=>{
      if(e.button!==0) return;
      e.preventDefault();handle.setPointerCapture(e.pointerId);row.classList.add('pe-dragging');
      const all=[...rows.querySelectorAll('.pe-row')],from=all.indexOf(row),others=all.filter(r=>r!==row);
      const box=rows.getBoundingClientRect(),start=row.getBoundingClientRect(),h=start.height,startY=e.clientY;
      const mids=others.map(r=>{const b=r.getBoundingClientRect();return b.top+b.height/2;});
      others.forEach(r=>{r.style.transition='transform .15s ease';});
      let dy=0,to=from;
      const move=ev=>{
        dy=Math.max(box.top-start.top,Math.min(box.bottom-start.bottom,ev.clientY-startY));
        row.style.transform=`translateY(${dy}px)`;
        const center=start.top+h/2+dy;
        to=mids.filter(m=>m<center).length;   // the index the row would land at among the others
        others.forEach((r,k)=>{
          const j=all.indexOf(r);
          r.style.transform=j<from&&k>=to?`translateY(${h}px)`:j>from&&k<to?`translateY(${-h}px)`:'';
        });
      };
      const end=()=>{
        handle.removeEventListener('pointermove',move);handle.removeEventListener('pointerup',end);handle.removeEventListener('pointercancel',end);
        all.forEach(r=>{r.style.transition='';r.style.transform='';});
        rows.insertBefore(row,others[to]||null);
        // Glide the dropped row from where it was let go into its slot.
        const landed=row.getBoundingClientRect().top;
        row.style.transform=`translateY(${start.top+dy-landed}px)`;
        row.getBoundingClientRect();
        row.style.transition='transform .15s ease';row.style.transform='';
        setTimeout(()=>{row.style.transition='';row.classList.remove('pe-dragging');},160);
      };
      handle.addEventListener('pointermove',move);handle.addEventListener('pointerup',end);handle.addEventListener('pointercancel',end);
    };
    // Arrow keys move one place, sliding both rows rather than snapping them.
    handle.onkeydown=e=>{
      const other=e.key==='ArrowUp'?row.previousElementSibling:e.key==='ArrowDown'?row.nextElementSibling:null;
      if(!other) return;
      e.preventDefault();
      const before=[row,other].map(r=>r.getBoundingClientRect().top);
      if(e.key==='ArrowUp') rows.insertBefore(row,other); else rows.insertBefore(other,row);
      [row,other].forEach((r,k)=>{
        r.style.transition='';r.style.transform=`translateY(${before[k]-r.getBoundingClientRect().top}px)`;
        r.getBoundingClientRect();r.style.transition='transform .15s ease';r.style.transform='';
      });
      handle.focus();
    };
  };
  rows.querySelectorAll('.pe-row').forEach(wireRow);
  $('#pe_add').onclick=()=>{rows.insertAdjacentHTML('beforeend',pricingRowHtml());const row=rows.lastElementChild;wireRow(row);row.querySelector('.pe-name').focus();};
  $('#pe_addsec').onclick=()=>{rows.insertAdjacentHTML('beforeend',pricingSectionHtml());const row=rows.lastElementChild;wireRow(row);row.querySelector('.pe-sec-name').focus();};
  // The three enterprise boxes act as one choice; unticking the ticked one means no enterprise option.
  const entBox=$('#pe_entbox');
  entBox.querySelectorAll('.pe-ent-choice').forEach(cb=>cb.onchange=()=>{
    entBox.querySelectorAll('.pe-ent-choice').forEach(o=>{if(o!==cb)o.checked=false;});
    entBox.dataset.kind=cb.checked?cb.value:'';
    const first=cb.checked&&entBox.querySelector(`[data-for="${cb.value}"] input`);if(first)first.focus();
  });
  const pe=$('#pe'),syncSums=()=>{
    const cur=readPricingEditorSafe();
    const ent=pe.querySelector('[data-sum="ent"]'),use=pe.querySelector('[data-sum="usage"]');
    if(ent) ent.textContent=peEntSummary(cur&&cur.enterprise);
    if(use) use.textContent=usageSummary(cur&&cur.usage);
  };
  pe.addEventListener('change',syncSums);pe.addEventListener('input',syncSums);
  $('#pe').dataset.initial=pricingEditorKey(readPricingEditor());
  $('#pe').dataset.source='';
  // Empties every plan, the enterprise option and the link. Saving then removes the app's
  // pricing (API usage rates included); Cancel changes keeps it. A re-check result loaded into the
  // editor is dropped too, so what's saved is compared with the record, not with the scrape.
  $('#pe_clear').onclick=()=>{
    rows.innerHTML='';
    entBox.querySelectorAll('.pe-ent-choice').forEach(cb=>{cb.checked=false;});entBox.dataset.kind='';
    $('#pe_usage_on').checked=false;$('#pe_usage').classList.remove('on');
    $('#pe_umodels').innerHTML='';$('#pe_uother').innerHTML='';$('#pe_unotes').value='';
    $('#pe_src').value='';
    $('#pe').dataset.source='';$('#pe').dataset.cleared='1';
    msg.textContent=a.pricing?'Pricing cleared. Save changes to remove it, or Cancel changes to keep it.':'Cleared.';
  };
  $('#pe_recheck').onclick=async()=>{
    const btn=$('#pe_recheck');btn.disabled=true;msg.classList.remove('pc-ok');
    const typedUrl=(($(`#${prefix}_url`)||{}).value||'').trim()||a.appUrl||'';
    const pull=typedUrl?await urlAfterDomainMove(typedUrl,$(`#${prefix}_err`),$(`#${prefix}_url`)):{url:a.vendorUrl||''},pullUrl=pull.url;
    btn.textContent='Pulling…';msg.textContent=`Reading prices from ${pullUrl?siteOf(pullUrl):'the vendor’s website'}…`;
    const ctl=new AbortController(), cancel=cancelButton('pe_cancel',()=>ctl.abort());
    btn.after(cancel);
    try{
      const field=k=>($(`#${prefix}_${k}`)||{value:''}).value.trim();
      const p=await fetchScrapedPricing({...a,name:pull.name||field('name')||a.name,appUrl:typedUrl?pullUrl:a.appUrl,vendorUrl:field('vendorurl')||a.vendorUrl},{signal:ctl.signal});
      cancel.remove();
      if((p._meta||{}).readingInBackground){ btn.disabled=false;btn.textContent='Pull pricing data';msg.textContent=BACKGROUND_READ_MSG; return; }
      const shown=pricingEditorKey(readPricingEditor());
      loadScrapedPricing(p,a,prefix);
      if(pricingEditorKey(readPricingEditor())===shown){ $('#pe_msg').classList.add('pc-ok'); $('#pe_msg').textContent='✓ No new updates. The vendor’s website shows the same pricing.'; }
    }catch(e){
      cancel.remove();btn.disabled=false;btn.textContent='Pull pricing data';
      msg.textContent=ctl.signal.aborted?'Update cancelled. Nothing was changed.':'Couldn’t update: '+(e.message||e);
    }
  };
}
// Replace the editor with a scraped result. Untouched, it then saves as scraped (not hand-entered).
function loadScrapedPricing(p,a,prefix){
  // No pricing page found means the vendor doesn't publish prices, so the Enterprise option
  // defaults to Contact sales. One the vendor's site did state is kept.
  if(!p.sourceUrl&&!enterpriseKind(p.enterprise).kind) p={...p,enterprise:{available:true,kind:'contact',price:null,note:ENT_CONTACT}};
  $('#pe').outerHTML=pricingEditorHtml(p);
  wirePricingEditor(a,prefix);
  $('#pe').dataset.initial='';$('#pe').dataset.source=JSON.stringify(p);
  $('#pe_msg').textContent=p.status==='found'||quoteOffered(p)?'Filled in from the vendor’s website. Review, then save.':(PRICING_STATUS_TEXT[p.status]||'No readable prices found.');
}
// True while the editor still shows what it was loaded with (blank, saved, or last scraped result).
function pricingEditorUntouched(){
  const pe=$('#pe'); if(!pe) return false;
  const now=pricingEditorKey(readPricingEditor());
  if(!pe.dataset.source) return now===pe.dataset.initial;
  const shown=document.createElement('div');shown.innerHTML=pricingEditorHtml(JSON.parse(pe.dataset.source));
  return now===pricingEditorKey(readPricingEditor(shown));
}
// What the edit form should save for Pricing: undefined (unchanged), null (cleared), or JSON text.
function pricingEditorValue(a){
  const pe=$('#pe'); if(!pe) return undefined;
  const next=readPricingEditor();
  const empty=!next.tiers.length&&!next.enterprise&&!next.sourceUrl;
  if(pe.dataset.source){
    const scraped=JSON.parse(pe.dataset.source);
    const shown=document.createElement('div');shown.innerHTML=pricingEditorHtml(scraped);
    if(pricingEditorKey(next)===pricingEditorKey(readPricingEditor(shown))) return JSON.stringify(scraped);
  }else if(pricingEditorKey(next)===pe.dataset.initial) return undefined;
  // API usage rates are edited in the Token usage section; switched off, they're removed.
  if(empty&&!next.usage) return a.pricing?null:undefined;
  return JSON.stringify({...next,checkedAt:new Date().toISOString(),manual:true});
}
