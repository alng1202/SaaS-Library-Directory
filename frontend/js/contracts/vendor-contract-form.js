// Add, edit, renew or remove a vendor contract, and choose the apps it covers.
function openVendorContract(v){
  const c=(v&&v.contract)||{};
  const picked=new Set(v?v.appIds:[]);
  const m=$('#modal'); m.className='modal req-modal'; m.style.maxWidth='720px';
  const appList=()=>[...APPS].sort((x,y)=>x.name.localeCompare(y.name)).map(a=>`<label class="vc-app" data-name="${esc(a.name.toLowerCase())}"><input type="checkbox" value="${esc(a._id)}"${picked.has(a._id)?' checked':''}> ${esc(a.name)}${a.vendor?` <span class="pc-sub">${esc(a.vendor)}</span>`:''}</label>`).join('');
  m.innerHTML=`<div class="modal-head"><button class="close" id="x">&times;</button><h2>${v?'Vendor contract':'New vendor contract'}</h2>
      <div class="v">One contract billed to a vendor that covers several apps. Its price is the vendor&rsquo;s, not any one app&rsquo;s.</div></div>
    <div class="modal-body"><div class="form-grid">
      <div class="form-pair"><div><label for="vc_name">Name</label><input id="vc_name" value="${esc(v?v.name:'')}" placeholder="Usually the vendor billed, e.g. Atlassian"></div>
        <div><label for="vc_vendor">Vendor billed</label><input id="vc_vendor" value="${esc(v?v.vendor:'')}"></div></div>
      <div class="form-pair"><div><label for="vc_reseller">Bought through</label><input id="vc_reseller" value="${esc(v?v.reseller:'')}" list="vc_resellers" placeholder="Blank when bought directly"><datalist id="vc_resellers">${RESELLER_LIST.map(r=>`<option value="${esc(r)}">`).join('')}</datalist></div>
        <div class="vc-auto"><label class="pe-custom"><input type="checkbox" id="vc_auto"${c.autoRenew?' checked':''}> Auto-renews on the same terms</label></div></div>
      <div class="form-pair"><div><label for="vc_start">Start</label><input id="vc_start" type="date" value="${esc(c.start||'')}"></div>
        <div><label for="vc_end">End</label><input id="vc_end" type="date" value="${esc(c.end||'')}"></div></div>
      <div class="form-pair"><div><label for="vc_total">Contract total</label><input id="vc_total" inputmode="decimal" value="${c.total??''}"></div>
        <div><label for="vc_yearly">Per year</label><input id="vc_yearly" inputmode="decimal" value="${c.yearly??''}" placeholder="From the total when blank"></div></div>
      <label>Apps it covers</label><div><input id="vc_q" type="search" placeholder="Filter apps…" class="ent-input"><div class="vc-apps-head" aria-hidden="true"><span>App</span><span>Vendor</span></div><div class="vc-apps" id="vc_apps">${appList()}</div></div>
      ${v&&(c.history||[]).length?`<div class="field-note">${c.history.length} earlier term${c.history.length===1?'':'s'} in history.</div>`:''}
      <div class="pc-actions">${v?'<button type="button" class="btn" id="vc_save">Save changes</button><button type="button" class="btn ghost" id="vc_renew">Save as a renewal</button><button type="button" class="btn ghost danger" id="vc_del">Remove</button>':'<button type="button" class="btn" id="vc_save">Add vendor contract</button>'}<span class="pc-sub" id="vc_msg"></span></div>
    </div></div>`;
  $('#overlay').classList.add('open');document.body.style.overflow='hidden';
  const done=()=>{m.style.maxWidth='';closeModal();};
  $('#x').onclick=done;
  $('#vc_q').oninput=()=>{const q=$('#vc_q').value.trim().toLowerCase();m.querySelectorAll('.vc-app').forEach(l=>{l.hidden=!!q&&!l.dataset.name.includes(q);});};
  const send=async(method,path,payload)=>{
    const r=await fetch(apiUrl('/api/vendor-contracts'+path),{method,headers:{'Content-Type':'application/json',...devHeaders()},body:payload?JSON.stringify(payload):undefined});
    const body=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(body.error||`request failed (${r.status})`);
    return body;
  };
  const save=async renew=>{
    const msg=$('#vc_msg');
    const two=[['#vc_total','contract total'],['#vc_yearly','per year']].find(([id])=>twoAmounts($(id).value));
    if(two){msg.textContent=`Enter one ${two[1]}, not a range or two amounts.`;return;}
    const payload={name:$('#vc_name').value.trim(),vendor:$('#vc_vendor').value.trim(),reseller:$('#vc_reseller').value.trim(),
      appIds:[...m.querySelectorAll('#vc_apps input:checked')].map(i=>i.value),
      contract:{start:$('#vc_start').value,end:$('#vc_end').value,total:$('#vc_total').value,yearly:$('#vc_yearly').value,source:renew?'renewal':'manual',
        autoRenew:$('#vc_auto').checked},renew};
    msg.textContent='Saving…';
    try{ await (v?send('PATCH','/'+encodeURIComponent(v.id),payload):send('POST','',payload)); await loadVendorContracts(); render(); done(); }
    catch(e){ msg.textContent=e.message||String(e); }
  };
  $('#vc_save').onclick=()=>save(false);
  if(v){
    $('#vc_renew').onclick=()=>save(true);
    $('#vc_del').onclick=async()=>{
      if(!confirm(`Remove the ${v.name} vendor contract? The apps keep their own prices.`)) return;
      try{ await send('DELETE','/'+encodeURIComponent(v.id)); await loadVendorContracts(); render(); done(); }catch(e){ $('#vc_msg').textContent=e.message||String(e); }
    };
  }
}
// Import rules: what the contract import knows, kept as data admins edit here — never code.
//   Resellers      companies whose own name never matches an app (Clovity, Cyderes, …)
//   Name matches   a name in contract files → the app it means ("JSM" → Jira Service Management,
//                  "Formagrid, Inc." → Airtable), or "not in the directory" / "not software".
//                  Picks made in the import land here too, and any of them can be forgotten.
function openImportRules(){
  const m=$('#modal'); m.className='modal req-modal'; m.style.maxWidth='760px';
  const appName=id=>(APPS.find(x=>x._id===id)||{}).name||'(removed app)';
  const send=async(path,payload)=>{
    const r=await fetch(apiUrl('/api/vendor-contracts/'+path),{method:'PATCH',headers:{'Content-Type':'application/json',...devHeaders()},body:JSON.stringify(payload)});
    const body=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(body.error||`request failed (${r.status})`);
    return body;
  };
  const appOptions=[...APPS].sort((x,y)=>x.name.localeCompare(y.name)).map(a=>`<option value="${esc(a._id)}">${esc(a.name)}</option>`).join('');
  const draw=(msg='')=>{
    const matches=MATCH_LIST.map(x=>`<tr><td>${esc(x.label)}</td><td>${x.skip?`<span class="pc-sub">${esc(x.skip==='not software'?'Not software':'Not in the directory')}</span>`:esc(x.appIds.map(appName).join(', '))}</td>
      <td class="pc-sub">${esc(x.how==='vendor'?'Learned':'Picked')}${x.by?` · ${esc(x.by.split('@')[0])}`:''}</td><td><button type="button" class="link-btn" data-mt-del="${esc(x.label)}">Forget</button></td></tr>`).join('');
    m.innerHTML=`<div class="modal-head"><button class="close" id="x">&times;</button><h2>Import rules</h2>
        <div class="v">What the contract import knows. Change it here; nothing needs a developer.</div></div>
      <div class="modal-body">
        <h3 class="ci-h">Bought through</h3>
        <p class="pc-sub">Companies Northwind buys other vendors&rsquo; software through. Their contracts are matched to the product, never to their own name.</p>
        <div class="rs-list">${RESELLER_LIST.map(r=>`<span class="rs-chip">${esc(r)}<button type="button" aria-label="Remove ${esc(r)}" data-rs-del="${esc(r)}">&times;</button></span>`).join('')}</div>
        <div class="pc-actions"><input id="rs_new" class="ent-input" placeholder="Add a company, e.g. Carahsoft"><button type="button" class="btn ghost" id="rs_add">Add company</button></div>
        <h3 class="ci-h">Name matches (${MATCH_LIST.length})</h3>
        <p class="pc-sub">A name in contract files and the app it means, including short names in contract titles (JSM, JPD). The import uses these before any name rule.</p>
        <div class="pc-actions"><input id="mt_label" class="ent-input" placeholder="Name in the file, e.g. JSM"><select id="mt_app" class="ent-input"><option value="">— App —</option>
          <option value="skip:not in directory">Not in the directory</option><option value="skip:not software">Not software</option>${appOptions}</select><button type="button" class="btn ghost" id="mt_add">Add match</button></div>
        <div class="ci-wrap ci-short"><table class="ci-table"><thead><tr><th>Name in the file</th><th>App</th><th>Source</th><th></th></tr></thead><tbody>${matches||'<tr><td colspan="4" class="pc-sub">Nothing remembered yet.</td></tr>'}</tbody></table></div>
        <h3 class="ci-h">Column mappings (${FORMAT_LIST.length})</h3>
        <p class="pc-sub">Which column holds what when an export is renamed or reorganised, and what kind of file a layout is. Added when you answer the import&rsquo;s column questions.</p>
        <div class="ci-wrap ci-short"><table class="ci-table"><thead><tr><th>File</th><th>Field</th><th>Column</th><th></th></tr></thead><tbody>${FORMAT_LIST.map(f=>`<tr>
          <td>${esc(CI_KIND_NAMES[f.kind]||f.kind)}</td><td>${f.type==='kind'?'<span class="pc-sub">File kind</span>':esc(f.field)}</td>
          <td>${esc(f.type==='kind'?f.headers.slice(0,60)+'…':f.header)}</td><td><button type="button" class="link-btn" data-fm-del="${esc(f.key)}">Forget</button></td></tr>`).join('')||'<tr><td colspan="4" class="pc-sub">None yet: today&rsquo;s exports are read by their own column names.</td></tr>'}</tbody></table></div>
        <p class="pc-sub" id="ir_msg">${esc(msg)}</p>
      </div>`;
    $('#x').onclick=()=>{m.style.maxWidth='';closeModal();};
    const run=async(fn,done)=>{ $('#ir_msg').textContent='Saving…'; try{ await fn(); draw(done); }catch(e){ $('#ir_msg').textContent=e.message||String(e); } };
    $('#rs_add').onclick=()=>{const n=$('#rs_new').value.trim(); if(n) run(async()=>{RESELLER_LIST=(await send('resellers',{add:[n]})).resellers;},`Added ${n}.`);};
    m.querySelectorAll('[data-rs-del]').forEach(b=>b.onclick=()=>run(async()=>{RESELLER_LIST=(await send('resellers',{remove:[b.dataset.rsDel]})).resellers;},`Removed ${b.dataset.rsDel}.`));
    $('#mt_add').onclick=()=>{
      const label=$('#mt_label').value.trim(),v=$('#mt_app').value;
      if(!label||!v){ $('#ir_msg').textContent='Enter the name and pick the app.'; return; }
      const add=v.startsWith('skip:')?{label,skip:v.slice(5)}:{label,appIds:[v]};
      run(async()=>{MATCH_LIST=(await send('matches',{add:[add]})).matches;},`Saved ${label}.`);
    };
    m.querySelectorAll('[data-mt-del]').forEach(b=>b.onclick=()=>run(async()=>{MATCH_LIST=(await send('matches',{forget:[b.dataset.mtDel]})).matches;},`Forgot ${b.dataset.mtDel}.`));
    m.querySelectorAll('[data-fm-del]').forEach(b=>b.onclick=()=>run(async()=>{FORMAT_LIST=(await send('matches',{forgetKeys:[b.dataset.fmDel]})).formats;},'Forgot that column mapping.'));
  };
  draw();
  $('#overlay').classList.add('open');document.body.style.overflow='hidden';
}
async function applyContracts(items,learn,vendor){
  const r=await fetch(apiUrl('/api/contracts/apply'),{method:'POST',headers:{'Content-Type':'application/json',...devHeaders()},body:JSON.stringify(learn||vendor?{items,learn:learn||[],vendor:vendor||[]}:{items})});
  const body=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(body.error||`request failed (${r.status})`);
  // Keep the local copy in step, so tags and the filter update without a full reload.
  for(const res of body.results||[]) if(res.ok){const app=APPS.find(x=>x._id===res.appId);if(app)app.contract=res.contract;}
  return body;
}
// The contract fields, shared by the Pricing box's contract form (prefix 'ct') and the Edit App
// form's Contract section ('ect' for a new term, 'ecte' for editing), so both save the same thing.
// `edit`: the current term's own values, to correct it in place. Otherwise a new term — a renewal
// starts the day after the old term ends and, by default, runs as long as it did.
function contractFieldsHtml(a,prefix,{edit=false}={}){
  const c=a.contract;
  let start,end;
  if(edit&&c){start=c.start||'';end=c.end||'';}
  else{
    start=c&&c.end?addDaysIso(c.end,1):todayIso();
    const len=c&&c.start&&c.end?isoDays(c.start,c.end):364;
    end=addDaysIso(start,len>0?len:364);
  }
  const num=v=>v==null?'':esc(String(v));
  const note=edit&&c?'Corrects the current term in place. It isn&rsquo;t added to the contract history; use Renew contract for a new term.'
    :c?`Current term: ${esc(fmtIso(c.start||c.end))} – ${esc(fmtIso(c.end))}, ${esc(money(c.total))}. It is kept in this app&rsquo;s contract history.`
    :'What Northwind pays for this app. Shown to admins only.';
  // A contract is billed either yearly (entered as the contract total) or monthly (entered as the
  // monthly price). A renewal keeps the billing of the term it renews.
  const monthly=contractMonthly(c);
  return `<div class="pc-contract-form"><div class="form-grid">
      <div><label for="${prefix}_start">Start date *</label><input id="${prefix}_start" type="date" value="${start}"></div>
      <div><label for="${prefix}_end">End date *</label><input id="${prefix}_end" type="date" value="${end}"></div>
      <div class="pc-wide"><label for="${prefix}_billing">Billed *</label><select id="${prefix}_billing" data-ct-billing="${prefix}">
        <option value="yearly"${monthly?'':' selected'}>Yearly</option><option value="monthly"${monthly?' selected':''}>Monthly</option></select></div>
      <div class="pc-wide"><label for="${prefix}_total" id="${prefix}_total_label">${monthly?'Monthly price':'Contract total'} *</label><input id="${prefix}_total" inputmode="decimal" value="${edit&&c?num(monthly?round2((c.yearly??c.total)/12):c.total):''}" placeholder="${monthly?'e.g. 2000':c?esc(String(c.total)):'e.g. 24000'}"></div>
      <div class="pc-wide ct-kind-fields"><label class="pe-custom"><input type="checkbox" id="${prefix}_auto"${c&&c.autoRenew?' checked':''}> Auto-renews on the same terms</label></div>
      <div class="pc-wide field-note" style="margin-top:8px">${note}</div>
    </div></div>`;
}
const contractMonthly=c=>!!(c&&c.billing==='monthly');
// Admin note: special cases for IT. Note for users: what end users should be told. Each box only
// appears when it has text. Contract data is admin-only, so for now both show in the admin view only.
function contractNotesHtml(c){
  if(!c||!isAdminView()) return '';
  const box=(cls,label,text)=>text?`<div class="ct-note ${cls}"><div class="ct-note-k">${label}</div><div class="ct-note-text">${esc(text)}</div></div>`:'';
  return box('admin','Admin note',c.adminNote)+box('user','Note for users',c.userNote);
}
// Outside the admin view (where the contract box shows both notes), the app page lists them as
// fields: the note for users to everyone, the admin note to admins only.
function contractNoteFieldsHtml(a){
  const c=a.contract;
  const userNote=a.contractUserNote||(c&&c.userNote)||'';
  const adminNote=isAdmin()&&c&&c.adminNote||'';
  const field=(label,html)=>`<div class="field"><div class="k">${label}</div><div class="val">${html}</div></div>`;
  return (userNote?field('Note from IT',`<div style="white-space:pre-line">${esc(userNote)}</div>`):'')
    +(adminNote?field('Contract admin note',`<div style="white-space:pre-line">${esc(adminNote)}</div><div class="field-note" style="margin:4px 0 0">Admin-facing only. End users cannot see this note.</div>`):'');
}
// Switching Billed relabels the amount field: monthly contracts are entered by their monthly price.
document.addEventListener('change',e=>{
  const sel=e.target.closest&&e.target.closest('[data-ct-billing]'); if(!sel) return;
  const prefix=sel.dataset.ctBilling,monthly=sel.value==='monthly';
  const label=$(`#${prefix}_total_label`),input=$(`#${prefix}_total`);
  if(label) label.textContent=(monthly?'Monthly price':'Contract total')+' *';
  if(!input) return;
  input.placeholder=monthly?'e.g. 2000':'e.g. 24000';
  // Carry the amount across: a total becomes the monthly price over the term's months, and back.
  const v=priceNum(input.value),st=$(`#${prefix}_start`).value,en=$(`#${prefix}_end`).value;
  if(v==null||!st||!en||en<st) return;
  const months=Math.max(1,Math.round((isoDays(st,en)+1)/30.4375));
  input.value=String(round2(monthly?v/months:v*months));
});
// {error} when the fields can't be saved, else {item} ready for applyContracts.
function readContractFields(a,prefix,{edit=false}={}){
  const c=a.contract;
  const s=$(`#${prefix}_start`).value,e=$(`#${prefix}_end`).value,amount=priceNum($(`#${prefix}_total`).value);
  const monthly=$(`#${prefix}_billing`).value==='monthly';
  if(!s||!e) return {error:'Enter the contract start and end dates.'};
  if(e<s) return {error:'The contract end date is before the start date.'};
  if(amount==null) return {error:monthly?'Enter the monthly price.':'Enter the contract total.'};
  if(twoAmounts($(`#${prefix}_total`).value)) return {error:`Enter one ${monthly?'monthly price':'contract total'}, not a range or two amounts.`};
  const days=isoDays(s,e)+1;
  let total,yearly;
  // Monthly: the total is the monthly price over the months in the term.
  if(monthly){ yearly=round2(amount*12); total=round2(amount*Math.max(1,Math.round(days/30.4375))); }
  // Yearly: per year is the total spread over the term (a one-year term is just the total).
  else{ total=amount; yearly=days>400?Math.round(total*365/days*100)/100:total; }
  return {item:{appId:a._id,...(edit&&c?{edit:true}:{}),contract:{application:c?c.application:a.name,vendor:c?c.vendor:a.vendor,
    start:s,end:e,total,yearly,...(monthly?{billing:'monthly'}:{}),
    adminNote:c&&c.adminNote||'',userNote:c&&c.userNote||'',source:edit&&c?c.source:c?'renewal':'manual',
    autoRenew:$(`#${prefix}_auto`).checked}}};
}
// Renew (or add) a contract: a new term and its price. The previous term is kept in history.
// With `edit`, correct the current term instead (Edit contract).
function openContractForm(a,{edit=false}={}){
  const card=$('#modal .contract-card')||$('#modal .pricing-card'); if(!card) return;
  card.classList.remove('expired');
  const c=a.contract;
  edit=edit&&!!c;
  card.innerHTML=`<div class="pc-head"><h3 id="pcTitle">${edit?'Edit contract':c?'Renew contract':'Add contract'}</h3></div>
    ${contractFieldsHtml(a,'ct',{edit})}
    <div class="pc-actions"><button type="button" class="btn mini" id="ct_save">Save</button><button type="button" class="btn ghost mini" id="ct_cancel">Cancel</button><span class="pc-sub" id="ct_msg"></span></div>`;
  $('#ct_cancel').onclick=()=>{ if(confirmLeave()) openModal(a); };
  $('#ct_save').onclick=async()=>{
    const msg=$('#ct_msg'),btn=$('#ct_save');
    const read=readContractFields(a,'ct',{edit});
    if(read.error){msg.textContent=read.error;return;}
    btn.disabled=true;msg.textContent='Saving…';
    try{
      await applyContracts([read.item]);
      render();
      openModal(a,edit?'Contract updated.':c?'Contract renewed.':'Contract added.');
    }catch(err){btn.disabled=false;msg.textContent='Couldn’t save: '+(err.message||err);}
  };
  markModalClean();   // the card is swapped in place, so the modal observer doesn't see it
  $('#ct_total').focus();
}

