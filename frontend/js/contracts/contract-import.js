// Import contract prices from any mix of files, planned together (rules: api/contracts/contracts-core.js):
// SaaS Manager contract exports (.xlsx/.csv), the finance team's contract portfolio (.pdf) and the NetSuite GL
// detail (.xlsx), which checks prices against what was paid. Nothing is written until the admin has
// reviewed the plan. Each pick for a row the rules couldn't place re-plans, and is remembered on import.
let ciState=null;
const CI_KIND={'saas-manager':'SaaS Manager export',portfolio:'Finance contract portfolio',gl:'GL detail'};
// Northwind only for now. Other entities' contracts come later: their outline is shown grayed out
// (WIP) so the shape is visible, and the server refuses any other entity until then.
const CI_ENTITY='Northwind';
function ciEntityHtml(){
  const others=activeEntityNames().filter(n=>![CI_ENTITY,ALL_ENTITIES,'Other'].some(x=>x.toLowerCase()===n.toLowerCase())).sort((a,b)=>a.localeCompare(b));
  const steps=['Contracts sorted by entity: the Entity column, then what earlier rows taught (done)','Each entity&rsquo;s contracts saved against its own apps','GL spend checked per subsidiary','Cost rolled up per entity on the Contracts page'];
  return `<div class="ci-entity">
      <span class="ci-ent-on">${esc(CI_ENTITY)}</span><span class="pc-sub">Every entity&rsquo;s contracts are read and sorted by entity. Only Northwind&rsquo;s are imported for now.</span>
      <div class="ci-wip" aria-disabled="true" title="Work in progress: other entities come later">
        <div class="ci-wip-head">Other entities <span class="ci-wip-tag">WIP</span></div>
        ${others.length?`<div class="ci-wip-ents">${others.map(n=>`<span>${esc(n)}</span>`).join('')}</div>`:''}
        <ol class="ci-wip-steps">${steps.map(t=>`<li>${t}</li>`).join('')}</ol>
      </div>
    </div>`;
}
function openContractImport(){
  ciState={files:[],entity:CI_ENTITY,map:{},skip:{},choose:{},open:new Set(),columns:{},kinds:{},kindLearn:[],plan:null};
  const m=$('#modal'); m.className='modal req-modal'; m.style.maxWidth='1100px';
  m.innerHTML=`<div class="modal-head"><button class="close" id="x">&times;</button><h2>Import contract prices</h2>
      <div class="v">Upload SaaS Manager&rsquo;s contract export, Finance&rsquo;s contract portfolio and the GL detail together. They&rsquo;re read as one import.</div></div>
    <div class="modal-body"><div class="form-grid">
      <label for="ci_file">Files (.xlsx, .csv or .pdf)</label><input id="ci_file" type="file" accept=".xlsx,.csv,.pdf" multiple>
      <label>Entity</label>${ciEntityHtml()}
      <div class="field-note">How the files are read:</div>
      <ul class="ci-rules">
        <li>Each contract is sorted to its entity: the Entity column first, then the entity its app&rsquo;s other contracts have, then what earlier imports learned. One with nothing to go on counts as Northwind, with a warning. Rows with no value (NDAs) are skipped.</li>
        <li>Contracts with the same dates: the highest dollar value wins. Contracts whose dates overlap: the most recent wins. Nothing is added together.</li>
        <li>Companies Northwind buys through (Clovity, Cyderes, Bridge IT and others) are matched to the product they sold, not to their own name.</li>
        <li>Finance&rsquo;s portfolio sums line items without quantities, so its values are used only when nothing better covers that term.</li>
        <li>The GL never sets a price. It shows what was paid next to each contract, and which apps were paid for with no contract on file.</li>
        <li>Apps whose price looks wrong are left unticked with the reason. Your picks for rows that didn&rsquo;t match are remembered for next time.</li>
      </ul>
      <div class="pc-actions"><button type="button" class="btn" id="ci_preview">Preview import</button><span class="pc-sub" id="ci_msg"></span></div>
      <div id="ci_plan"></div>
    </div></div>`;
  $('#overlay').classList.add('open');document.body.style.overflow='hidden';
  $('#x').onclick=()=>{m.style.maxWidth='';ciState=null;closeModal();};
  $('#ci_preview').onclick=async()=>{
    const list=[...$('#ci_file').files],msg=$('#ci_msg'),btn=$('#ci_preview');
    if(!list.length){msg.textContent='Choose a file first.';return;}
    const big=list.find(f=>f.size>10e6); if(big){msg.textContent=`${big.name} is over 10 MB.`;return;}
    btn.disabled=true;msg.textContent=`Reading ${list.length} file${list.length===1?'':'s'}…`;
    try{
      ciState.files=await Promise.all(list.map(async f=>{
        const buf=new Uint8Array(await f.arrayBuffer());let bin='';for(let i=0;i<buf.length;i+=0x8000)bin+=String.fromCharCode.apply(null,buf.subarray(i,i+0x8000));
        return {filename:f.name,data:btoa(bin)};
      }));
      ciState.entity=CI_ENTITY;ciState.map={};ciState.skip={};ciState.choose={};ciState.open=new Set();ciState.columns={};ciState.kinds={};ciState.kindLearn=[];
      await ciReplan();msg.textContent='';
    }catch(e){msg.textContent='Couldn’t read the files: '+(e.message||e);}
    btn.disabled=false;
  };
}
async function ciReplan(){
  const r=await fetch(apiUrl('/api/contracts/preview'),{method:'POST',headers:{'Content-Type':'application/json',...devHeaders()},
    body:JSON.stringify({files:ciState.files,entity:ciState.entity,map:ciState.map,choose:ciState.choose,columns:ciState.columns,kinds:ciState.kinds})});
  const plan=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(plan.error||`request failed (${r.status})`);
  if(plan.needs&&plan.needs.length){ renderColumnQuestions(plan.needs); return; }
  ciState.plan=plan;renderContractPlan(plan);
}
// A file the import can't read yet — renamed columns, or a layout it doesn't recognise. Ask which
// column holds each missing field (the likeliest one pre-picked), or what kind of file it is.
// Answers re-plan the import and are remembered when it's applied (Import rules lists them).
const CI_KIND_NAMES={'saas-manager':'SaaS Manager export',portfolio:'contract portfolio',gl:'GL detail'};
function renderColumnQuestions(needs){
  const fieldSelect=(n,f)=>`<select data-ci-col="${esc(n.kind)}|${esc(f.field)}" aria-label="Column for ${esc(f.label)}">
      <option value="">${f.required?'— Pick the column —':'Not in this file'}</option>
      ${n.headers.map(h=>`<option value="${esc(h.name)}"${f.guess===h.name?' selected':''}>${esc(h.name)}${h.sample?` — ${esc(String(h.sample).slice(0,40))}`:''}</option>`).join('')}</select>`;
  const block=n=>n.ask==='kind'
    ?`<div class="ci-need"><p><b>${esc(n.file)}</b>: what kind of file is this?</p>
        <p class="pc-sub">Its columns: ${esc(n.headers.join(', '))}</p>
        <select data-ci-kind="${esc(n.file)}" data-sig="${esc(n.signature)}" data-heads="${esc(n.headers.join(', '))}"><option value="">— Pick —</option>${n.kinds.map(k=>`<option value="${esc(k.value)}">${esc(k.label)}</option>`).join('')}</select></div>`
    :`<div class="ci-need"><p><b>${esc(n.file)}</b> (${esc(CI_KIND_NAMES[n.kind]||n.kind)}): couldn&rsquo;t find ${n.missing.map(f=>`<b>${esc(f.label)}</b>`).join(', ')}.</p>
        <div class="ci-need-grid">${n.missing.map(f=>`<label>${esc(f.label)} *</label>${fieldSelect(n,f)}`).join('')}</div>
        ${n.optional.length?`<details class="ci-older"><summary>Optional columns (${n.optional.length})</summary><div class="ci-need-grid">${n.optional.map(f=>`<label>${esc(f.label)}</label>${fieldSelect(n,f)}`).join('')}</div></details>`:''}</div>`;
  $('#ci_plan').innerHTML=`<h3 class="ci-h">Which column is which?</h3>
    <p class="pc-sub">These files don&rsquo;t match the layout the import knows, probably a renamed export. Pick the columns once; the import remembers them for files laid out the same way.</p>
    ${needs.map(block).join('')}
    <div class="pc-actions"><button type="button" class="btn" id="ci_cols">Continue</button><span class="pc-sub" id="ci_cmsg"></span></div>`;
  $('#ci_cols').onclick=async()=>{
    const msg=$('#ci_cmsg');
    const missingPick=[...$('#ci_plan').querySelectorAll('[data-ci-col]')].find(sel=>!sel.value&&sel.closest('.ci-need-grid')&&!sel.closest('details'));
    const kindUnpicked=[...$('#ci_plan').querySelectorAll('[data-ci-kind]')].find(sel=>!sel.value);
    if(missingPick||kindUnpicked){ msg.textContent='Pick a column for every required field (marked *).'; return; }
    $('#ci_plan').querySelectorAll('[data-ci-col]').forEach(sel=>{
      const [kind,field]=sel.dataset.ciCol.split('|');
      if(sel.value) (ciState.columns[kind]=ciState.columns[kind]||{})[field]=sel.value;
    });
    $('#ci_plan').querySelectorAll('[data-ci-kind]').forEach(sel=>{
      ciState.kinds[sel.dataset.ciKind]=sel.value;
      ciState.kindLearn.push({how:'kind',signature:sel.dataset.sig,kind:sel.value,label:sel.dataset.heads});
    });
    msg.textContent='Reading the files…'; $('#ci_cols').disabled=true;
    try{ await ciReplan(); }catch(e){ msg.textContent='Couldn’t read the files: '+(e.message||e); $('#ci_cols').disabled=false; }
  };
}
const CI_ACTION={new:'New',update:'Update',unchanged:'No change'};
// What the files hold for other entities: read and sorted, not imported yet (WIP, grayed out).
function ciOtherEntitiesHtml(o){
  if(!o||!(o.contracts.length||o.gl.length)) return '';
  const term=c=>`${esc(c.start?fmtIso(c.start):'?')} – ${esc(fmtIso(c.end))}`;
  const ents=o.contracts.map(e=>`<div class="ci-wip-ent"><b>${esc(e.entity)}</b> · ${e.contracts.length} contract${e.contracts.length===1?'':'s'}
      <ul>${e.contracts.slice(0,8).map(c=>`<li>${esc(c.app||c.label)} · ${esc(money(c.total))} · ${term(c)}</li>`).join('')}</ul></div>`).join('');
  const gl=o.gl.slice(0,8).map(g=>`<li>${esc(g.subsidiary)} · ${esc(money(Math.round(g.amount)))}</li>`).join('');
  return `<div class="ci-wip ci-wip-found" aria-disabled="true" title="Work in progress: other entities come later">
      <div class="ci-wip-head">Other entities in these files <span class="ci-wip-tag">WIP</span></div>
      <p>Read and sorted, not imported yet.</p>${ents}${gl?`<div class="ci-wip-ent"><b>GL spend by subsidiary</b> (${o.gl.length})<ul>${gl}</ul></div>`:''}
    </div>`;
}
function renderContractPlan(plan){
  const apps=[...plan.apps].sort((x,y)=>x.name.localeCompare(y.name));
  const nameOf=id=>(apps.find(x=>x.id===id)||{}).name||'';
  const yr=c=>c.yearly??c.total;
  const term=l=>`${esc(l.start?fmtIso(l.start):'?')} – ${esc(fmtIso(l.end))}`;
  const order={update:0,new:1,unchanged:2};
  const items=plan.items.map((it,i)=>({...it,i})).sort((x,y)=>(y.tick-x.tick)||order[x.action]-order[y.action]||x.appName.localeCompare(y.appName));
  const appRow=it=>{
    const c=it.contract,live=it.action!=='unchanged';
    const was=it.current&&live?`<span class="pc-sub">was ${esc(money(yr(it.current)))}/yr · ${term(it.current)}</span>`:'';
    const lines=c.lines?`<ul class="ci-lines">${c.lines.map(l=>`<li>${esc(l.label||'Contract')} · ${esc(money(l.total))} · ${term(l)}</li>`).join('')}</ul>`:'';
    const flags=it.flags.length?`<ul class="ci-flags">${it.flags.map(f=>`<li class="${f.level}">${esc(f.text)}</li>`).join('')}</ul>`:'';
    const older=compareHtml(it);
    return `<tr class="${live?'':'ci-skip'}"><td>${live?`<input type="checkbox" data-ci-on="${it.i}"${it.tick?' checked':''} aria-label="Import ${esc(it.appName)}">`:''}</td>
      <td><span class="ci-act ${it.action}">${CI_ACTION[it.action]}</span></td>
      <td><b>${esc(it.appName)}</b><span class="pc-sub">${esc(c.reseller?`via ${c.reseller}`:it.how)}${it.picked?' · your pick':''}</span>${flags}${older}</td>
      <td class="num">${term(c)}${was}</td>
      <td class="num">${esc(money(yr(c)))}/yr${c.total!==yr(c)?`<span class="pc-sub">${esc(money(c.total))} total</span>`:''}${lines}</td>
      <td class="num">${it.paid?esc(money(Math.round(it.paid.amount))):''}</td></tr>`;
  };
  // Compare: every contract found for the app — from each file, and the price stored now — side by
  // side. The rules' pick is preselected; choosing another re-plans with it as the app's contract.
  const compareHtml=it=>{
    const on=it.lines[0]&&it.lines[0].key;
    // The app's contract first, then the rest newest first.
    const all=[...it.lines,...it.older,...it.merged.map(m=>m.line)]
      .sort((x,y)=>(y.key===on)-(x.key===on)||(y.start||'').localeCompare(x.start||'')||(y.total||0)-(x.total||0));
    if(all.length<2) return '';
    const src=l=>l.current?'Stored now':`${CI_KIND[l.kind]||l.kind}${l.file?` · ${l.file}`:''}${l.rowNo?` · row ${l.rowNo}`:''}`;
    const opt=l=>`<label class="ci-cmp-opt"><input type="radio" name="ci_cmp_${esc(it.appId)}" data-ci-cmp="${esc(it.appId)}" value="${esc(l.key)}"${l.key===on?' checked':''}>
        <span>${esc(l.label||l.application||it.appName)}<span class="pc-sub">${esc(src(l))}${l.status&&!/^accepted$/i.test(l.status)?` · ${esc(l.status)}`:''}</span></span>
        <span class="num">${esc(money(l.yearly??l.total))}/yr<span class="pc-sub">${term(l)}${l.total!==(l.yearly??l.total)?` · ${esc(money(l.total))} total`:''}</span></span></label>`;
    return `<details class="ci-cmp" data-ci-cmp-for="${esc(it.appId)}"${ciState.open.has(it.appId)?' open':''}><summary>Compare ${all.length} contracts</summary>
      <div class="ci-cmp-list">${all.map(opt).join('')}</div>
      ${it.picked?`<button type="button" class="btn ghost mini ci-cmp-reset" data-ci-cmp-reset="${esc(it.appId)}">Use the import rules&rsquo; pick</button>`:''}</details>`;
  };
  // Rows the rules couldn't place, one line per label: a pick covers every row with that label.
  const groups={};
  for(const u of plan.unmatched){const k=u.row.application||'(no name)';(groups[k]=groups[k]||[]).push(u);}
  const pickSelect=(label,candidates,skip)=>{
    const cur=ciState.map[label];
    const close=candidates.map(id=>`<option value="${esc(id)}"${cur===id?' selected':''}>${esc(nameOf(id))}</option>`).join('');
    return `<select data-ci-pick="${esc(label)}" aria-label="App for ${esc(label)}"><option value="">${skip?`Skipped: ${esc(skip)}`:'— Pick an app —'}</option>
      <option value="skip:not in directory"${ciState.skip[label]==='not in directory'?' selected':''}>Not in the directory</option>
      <option value="skip:not software"${ciState.skip[label]==='not software'?' selected':''}>Not software / not a subscription</option>
      ${close?`<optgroup label="Close matches">${close}</optgroup>`:''}<optgroup label="All apps">${apps.map(x=>`<option value="${esc(x.id)}"${cur===x.id?' selected':''}>${esc(x.name)}</option>`).join('')}</optgroup></select>`;
  };
  const unRows=Object.entries(groups).sort((a,b)=>!!a[1][0].skip-!!b[1][0].skip||b[1][0].row.start.localeCompare(a[1][0].row.start)).map(([label,list])=>{
    const r=list.sort((a,b)=>b.row.start.localeCompare(a.row.start))[0].row;
    return `<tr class="${list[0].skip?'ci-skip':''}"><td>${esc(label)}<span class="pc-sub">${esc(CI_KIND[r.kind]||'')}${list.length>1?` · ${list.length} rows`:''}</span></td>
      <td class="num">${term(r)}</td><td class="num">${esc(money(r.total))}</td><td>${pickSelect(label,list[0].candidates,list[0].skip)}</td></tr>`;
  }).join('');
  const sp=plan.spend;
  const glRows=sp?sp.paidNoContract.slice(0,25).map(p=>`<tr><td>${esc(p.appName)}</td><td class="num">${esc(money(Math.round(p.amount)))}</td></tr>`).join(''):'';
  const glUnplaced=sp?sp.unplaced.slice(0,15).map(u=>`<tr><td>${esc(u.payee)}</td><td class="num">${esc(money(Math.round(u.amount)))}</td><td>${pickSelect(u.payee,[],'')}</td></tr>`).join(''):'';
  const fileLine=f=>`${esc(f.file)} <span class="pc-sub">${esc(CI_KIND[f.kind]||f.kind)}: ${f.rows} of ${f.total} rows used${f.from?` · ${esc(fmtIso(f.from))} – ${esc(fmtIso(f.to))}`:''}</span>`;
  const ticked=items.filter(it=>it.tick).length;
  $('#ci_plan').innerHTML=`<ul class="ci-files">${plan.files.map(f=>`<li>${fileLine(f)}</li>`).join('')}</ul>
    ${plan.warning?`<p class="pc-msg">${esc(plan.warning)}</p>`:''}
    ${(plan.vendorItems||[]).length?`<h3 class="ci-h">Vendor contracts (${plan.vendorItems.length})</h3><p class="pc-sub">One contract billed to a vendor for several apps. Saved as a vendor price, never as each app&rsquo;s own price.</p>
      <div class="ci-wrap ci-short"><table class="ci-table"><thead><tr><th></th><th>Action</th><th>Vendor contract</th><th>Term</th><th>Vendor price</th><th>GL paid</th></tr></thead><tbody>${plan.vendorItems.map((v,i)=>{const live=v.action!=='unchanged';return `<tr class="${live?'':'ci-skip'}"><td>${live?`<input type="checkbox" data-ci-von="${i}"${v.tick?' checked':''} aria-label="Save ${esc(v.name)}">`:''}</td>
        <td><span class="ci-act ${v.action}">${CI_ACTION[v.action]}</span></td>
        <td><b>${esc(v.name)}</b><span class="pc-sub">${v.reseller?`via ${esc(v.reseller)} · `:''}covers ${esc(v.appNames.join(', '))}</span>${v.flags.length?`<ul class="ci-flags">${v.flags.map(f=>`<li class="${f.level}">${esc(f.text)}</li>`).join('')}</ul>`:''}</td>
        <td class="num">${term(v.contract)}${v.current&&live?`<span class="pc-sub">was ${esc(money(yr(v.current)))}/yr · ${term(v.current)}</span>`:''}</td>
        <td class="num">${esc(money(yr(v.contract)))}/yr</td><td class="num">${v.paid?esc(money(Math.round(v.paid.amount))):''}</td></tr>`;}).join('')}</tbody></table></div>`:''}
    <h3 class="ci-h">Apps&rsquo; own prices (${items.length})</h3>
    <div class="ci-wrap"><table class="ci-table"><thead><tr><th></th><th>Action</th><th>App</th><th>Term</th><th>Northwind pays</th><th>GL paid${sp?` <span class="ci-th-sub">${sp.months} mo</span>`:''}</th></tr></thead><tbody>${items.map(appRow).join('')||'<tr><td colspan="6">No contracts matched an app.</td></tr>'}</tbody></table></div>
    ${unRows?`<h3 class="ci-h">Not placed (${Object.keys(groups).length})</h3><p class="pc-sub">Pick the app, or say it isn&rsquo;t in the directory. Picks re-plan the import and are remembered when you import.</p>
      <div class="ci-wrap ci-short"><table class="ci-table"><thead><tr><th>Name in the file</th><th>Newest term</th><th>Value</th><th>App</th></tr></thead><tbody>${unRows}</tbody></table></div>`:''}
    ${glRows?`<h3 class="ci-h">Paid in the GL, no contract on file</h3><div class="ci-wrap ci-short"><table class="ci-table"><thead><tr><th>App</th><th>GL paid</th></tr></thead><tbody>${glRows}</tbody></table></div>`:''}
    ${ciOtherEntitiesHtml(plan.otherEntities)}
    ${glUnplaced?`<details class="ci-older"><summary>GL payees not matched to an app (${sp.unplaced.length})</summary><div class="ci-wrap ci-short"><table class="ci-table"><tbody>${glUnplaced}</tbody></table></div></details>`:''}
    <div class="pc-actions"><button type="button" class="btn" id="ci_apply">Import ticked contracts</button><span class="pc-sub" id="ci_amsg">${ticked} ticked</span></div>`;
  $('#ci_plan').querySelectorAll('[data-ci-pick]').forEach(sel=>sel.onchange=async()=>{
    const label=sel.dataset.ciPick,v=sel.value;
    delete ciState.map[label];delete ciState.skip[label];
    if(v.startsWith('skip:')){ciState.map[label]='skip';ciState.skip[label]=v.slice(5);}else if(v) ciState.map[label]=v;
    const msg=$('#ci_amsg');msg.textContent='Updating the plan…';
    $('#ci_plan').querySelectorAll('select,input,button').forEach(el=>el.disabled=true);
    try{await ciReplan();}catch(e){msg.textContent='Couldn’t update: '+(e.message||e);}
  });
  // A Compare pick re-plans with that contract as the app's; the ticks follow the new plan.
  const rechoose=async(appId,key)=>{
    if(key) ciState.choose[appId]=key; else delete ciState.choose[appId];
    ciState.open.add(appId);
    const msg=$('#ci_amsg');msg.textContent='Updating the plan…';
    $('#ci_plan').querySelectorAll('select,input,button').forEach(el=>el.disabled=true);
    try{await ciReplan();}catch(e){msg.textContent='Couldn’t update: '+(e.message||e);}
  };
  $('#ci_plan').querySelectorAll('[data-ci-cmp]').forEach(r=>r.onchange=()=>rechoose(r.dataset.ciCmp,r.value));
  $('#ci_plan').querySelectorAll('[data-ci-cmp-reset]').forEach(b=>b.onclick=()=>rechoose(b.dataset.ciCmpReset,''));
  $('#ci_plan').querySelectorAll('[data-ci-cmp-for]').forEach(d=>d.ontoggle=()=>{d.open?ciState.open.add(d.dataset.ciCmpFor):ciState.open.delete(d.dataset.ciCmpFor);});
  $('#ci_plan').querySelectorAll('[data-ci-on]').forEach(b=>b.onchange=()=>{$('#ci_amsg').textContent=`${$('#ci_plan').querySelectorAll('[data-ci-on]:checked').length} ticked`;});
  $('#ci_apply').onclick=async()=>{
    const msg=$('#ci_amsg'),btn=$('#ci_apply');
    const chosen=[...$('#ci_plan').querySelectorAll('[data-ci-on]:checked')].map(b=>plan.items[+b.dataset.ciOn]);
    const vendorChosen=[...$('#ci_plan').querySelectorAll('[data-ci-von]:checked')].map(b=>plan.vendorItems[+b.dataset.ciVon]);
    // Remember this import's picks, and the vendors it learned (they place next year's portfolio and GL rows).
    // A row with no Application is labelled by its contract title; that pick is used now, never remembered.
    const titles=new Set(plan.unmatched.filter(u=>u.row.applicationFromName).map(u=>u.row.application));
    const learn=[...plan.learn.map(l=>({label:l.label,ids:l.ids,entity:l.entity,how:l.how||'vendor'})),
      ...Object.entries(ciState.map).filter(([label])=>!titles.has(label)).map(([label,v])=>v==='skip'?{label,skip:ciState.skip[label]}:{label,ids:[v],how:'admin'}),
      // Column and file-kind answers, so the next file laid out the same way needs no questions.
      ...Object.entries(ciState.columns).flatMap(([kind,f])=>Object.entries(f).map(([field,header])=>({how:'column',kind,field,header}))),
      ...ciState.kindLearn];
    if(!chosen.length&&!vendorChosen.length&&!learn.length){msg.textContent='Nothing ticked.';return;}
    btn.disabled=true;msg.textContent=`Importing ${chosen.length+vendorChosen.length}…`;
    try{
      const res=await applyContracts(chosen.map(it=>({appId:it.appId,contract:it.contract})),learn,
        vendorChosen.map(v=>({id:v.id,name:v.name,vendor:v.vendor,reseller:v.reseller,entity:v.entity,appIds:v.appIds,contract:v.contract})));
      await loadVendorContracts();
      render();
      const failed=(res.results||[]).filter(r=>!r.ok);
      msg.textContent=`Imported ${res.written} contract${res.written===1?'':'s'}${res.learned?`, remembered ${res.learned} name${res.learned===1?'':'s'}`:''}.`
        +(failed.length?` ${failed.length} failed: ${failed.map(f=>f.error).join('; ')}`:'')+(res.learnError?` Couldn’t remember picks: ${res.learnError}`:'');
      btn.textContent='Done';btn.onclick=()=>{$('#modal').style.maxWidth='';ciState=null;closeModal();};btn.disabled=false;
    }catch(e){btn.disabled=false;msg.textContent='Couldn’t import: '+(e.message||e);}
  };
}

