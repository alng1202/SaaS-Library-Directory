// ---- Manage folders --------------------------------------------------------
// Folders group apps under one row in the directory. Each app stores its folder's name, so a
// rename moves every app in it along, and deleting a folder puts its apps back at the top level.
// An app is in one folder at a time: adding it to another moves it.
let folderBusy=false, folderAdminError='', folderEditingId=null, folderPickingId=null;
let folderPending=null;   // {id, add, remove}: the apps an Add apps or Remove is saving, drawn with a spinner
let folderDraft='';   // the New folder box survives re-renders, and a failed add, until it's made
const folderExpanded=new Set();   // folder ids whose app list is open

const folderApi=(path,opts)=>fetch(apiUrl('/api/folders'+path),
  {...opts,headers:{'Content-Type':'application/json',...devHeaders()}})
  .then(async r=>{const b=await r.json().catch(()=>({}));if(!r.ok)throw new Error(b.error||`request failed (${r.status})`);return b;});

// Every folder change rewrites apps too, so the directory is re-read along with the list.
// Adding or removing apps only changes their folder, so `local` applies that to APPS instead of
// waiting on another round of BigQuery reads.
async function folderAction(fn,local){
  if(folderBusy) return;
  folderBusy=true; folderAdminError=''; renderFoldersAdmin();
  try{
    await fn(); folderEditingId=null;
    if(local){ local(); render(); }
    else{
      const [nextApps]=await Promise.all([fetchProxy(),loadFolders()]);
      APPS=nextApps.sort((a,b)=>a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
      render();
      if(foldersError) folderAdminError=foldersError;
    }
  }
  catch(e){ folderAdminError=e.message||String(e); }
  finally{ folderBusy=false; folderPending=null; renderFoldersAdmin(); }
}
// Add or remove apps under a vendor, showing them as saving until the server answers.
function folderMove(f,{add=[],remove=[]}){
  folderExpanded.add(f.id); folderPending={id:f.id,add,remove};
  folderAction(()=>folderApi('/'+encodeURIComponent(f.id),{method:'PATCH',body:JSON.stringify(add.length?{add}:{remove})}),
    ()=>APPS.forEach(a=>{if(add.includes(a._id))a.folder=f.name;else if(remove.includes(a._id))a.folder='';}));
}

// Folder name (lowercased) → indexes into APPS, sorted by app name.
function folderUsage(){
  const apps=new Map();
  APPS.forEach((a,i)=>{const f=a.folder.toLowerCase(); if(!f)return;
    if(!apps.has(f)) apps.set(f,[]); apps.get(f).push(i);});
  apps.forEach(l=>l.sort((x,y)=>(APPS[x].name||'').localeCompare(APPS[y].name||'')));
  return apps;
}

// Deep link to vendor_information in the BigQuery console, the same ws= form as the activity log's.
function vendorTableUrl(){
  const t=VENDOR_TABLE; if(!t||!t.project) return null;
  const p=encodeURIComponent(t.project);
  return `https://console.cloud.google.com/bigquery?project=${p}&ws=!1m5!1m4!4m3!1s${p}!2s${encodeURIComponent(t.dataset)}!3s${encodeURIComponent(t.table)}`;
}
document.addEventListener('click',e=>{document.querySelectorAll('.fold-menu[open]').forEach(d=>{if(!d.contains(e.target))d.open=false;});});
document.addEventListener('keydown',e=>{if(e.key==='Escape')document.querySelectorAll('.fold-menu[open]').forEach(d=>{d.open=false;d.querySelector('summary').focus();});});
function renderFoldersAdmin(){
  const v=$('#foldersView'); if(!v||!isAdminView()) return;
  countEl.textContent='';
  const usage=folderUsage();
  const known=new Set(FOLDER_LIST.map(f=>f.name.toLowerCase()));
  // Folders an app carries that aren't in the list (removed outside the app). The directory still
  // groups them, so they're shown here where they can be added back and managed.
  const orphans=[...new Set(APPS.map(a=>a.folder).filter(f=>f&&!known.has(f.toLowerCase())))].sort((a,b)=>a.localeCompare(b));
  const vendorNote=a=>a.vendor&&a.vendor.trim().toLowerCase()!==(a.name||'').trim().toLowerCase()?esc(a.vendor):'';

  const spin='<span class="snap-dl-spin" aria-hidden="true"></span>';
  // Apps being added show at the end of the list with a spinner; one being removed fades.
  const members=(f,idx,pend,adding)=>idx.length||adding.length?`<div class="ent-apps">${idx.map(i=>{const a=APPS[i], going=pend&&pend.remove.includes(a._id);
    return `<div class="fold-member${going?' fold-member-saving':''}"><button class="ent-app" data-fold-app="${i}"><span>${esc(a.name||'(unnamed)')}</span><span class="ent-app-vendor">${vendorNote(a)}</span></button>
      <button class="btn ghost mini fold-busy-btn" data-fold-remove="${f.id}" data-app-id="${esc(a._id)}" ${folderBusy?'disabled':''} ${going?'aria-busy="true"':''} title="Take ${esc(a.name)} out of ${esc(f.name)}">${going?spin+'Removing…':'Remove'}</button></div>`;}).join('')}${adding.map(i=>{const a=APPS[i];
    return `<div class="fold-member fold-member-adding" aria-busy="true"><div class="ent-app"><span>${esc(a.name||'(unnamed)')}</span><span class="ent-app-vendor">${vendorNote(a)}</span></div>
      <span class="fold-member-status">${spin}Adding…</span></div>`;}).join('')}</div>`:'';
  // Everything not already in this folder, A–Z. Apps in another folder say which, since adding
  // one here moves it.
  // The apps table, with apps whose vendor or name is this vendor's listed first.
  const vkey=s=>String(s||'').trim().toLowerCase().replace(/^https?:\/\//,'').replace(/^www\./,'').replace(/\/.*$/,'').replace(/\.(com|io|net|org|co|ai|app)$/,'').replace(/[^a-z0-9]/g,'');
  const picker=f=>{
    const keys=[f.name,f.vendor&&f.vendor.vendor_name,f.vendor&&f.vendor.vendor_website].map(vkey).filter(Boolean);
    const ours=a=>{const v=vkey(a.vendor),n=vkey(a.name);return keys.some(k=>v===k||(k.length>2&&n.startsWith(k)));};
    const pool=APPS.map((a,i)=>({a,i,mine:ours(a)})).filter(({a})=>a.folder.toLowerCase()!==f.name.toLowerCase())
      .sort((x,y)=>(y.mine-x.mine)||(x.a.name||'').localeCompare(y.a.name||''));
    const head=(p,j)=>p.mine&&j===0?`<div class="fold-pick-head">Matches ${esc(f.name)}</div>`:!p.mine&&j>0&&pool[j-1].mine?'<div class="fold-pick-head">All apps</div>':'';
    return `<div class="ent-apps fold-pick">
      <input class="ent-input" id="foldPickQ" type="search" placeholder="Search apps to add to ${esc(f.name)}…" autocomplete="off">
      <div class="fold-pick-list">${pool.map((p,j)=>{const a=p.a;return head(p,j)+`<label class="fold-pick-opt" data-q="${esc(((a.name||'')+' '+(a.vendor||'')+' '+a.folder).toLowerCase())}"${a.folder?' data-moving="1"':''}>
        <input type="checkbox" value="${esc(a._id)}"><span>${esc(a.name||'(unnamed)')}</span>
        <span class="ent-app-vendor">${a.folder?`in ${esc(a.folder)}`:vendorNote(a)}</span></label>`;}).join('')||'<div class="muted-note">Every app is already under this vendor.</div>'}</div>
      <div class="fold-pick-foot"><button class="btn" id="foldPickAdd" data-fold-id="${f.id}" disabled>Add apps</button>
        <button class="btn ghost" id="foldPickCancel">Done</button><span class="muted-note" id="foldPickMoves"></span></div>
    </div>`;
  };
  const row=f=>{
    const idx=usage.get(f.name.toLowerCase())||[], used=idx.length;
    const pend=folderPending&&folderPending.id===f.id?folderPending:null;
    const adding=pend?pend.add.map(id=>APPS.findIndex(a=>a._id===id)).filter(i=>i>=0&&!idx.includes(i)):[];
    const editing=folderEditingId===f.id, picking=folderPickingId===f.id, open=(used||adding.length)&&folderExpanded.has(f.id);
    return `<div class="ent-row">
      <div class="ent-name">${editing
        ? `<input class="ent-input" id="foldName_${f.id}" value="${esc(f.name)}" maxlength="100">`
        : `<span>${esc(f.name)}</span>`}</div>
      <div class="ent-use">${used
        ? `<button class="ent-use-toggle" data-fold-toggle="${f.id}" aria-expanded="${open?'true':'false'}">${used} app${used===1?'':'s'} <span class="chev">&#9654;</span></button>`
        : '<span class="muted-note">empty</span>'}</div>
      <div class="ent-actions">${editing
        ? `<button class="btn" data-fold-save="${f.id}" ${folderBusy?'disabled':''}>Save</button>
           <button class="btn ghost" data-fold-cancel="1">Cancel</button>`
        : `<button class="btn${picking?'':' ghost'} fold-busy-btn" data-fold-pick="${f.id}" ${folderBusy?'disabled':''} aria-pressed="${picking}" ${adding.length?'aria-busy="true"':''}>${adding.length?`${spin}Adding ${adding.length} app${adding.length===1?'':'s'}…`:'Add apps'}</button>
           <details class="fold-menu"><summary class="btn ghost" aria-label="More actions for ${esc(f.name)}" title="More">&#8943;</summary>
             <div class="fold-menu-list" role="menu">
               <button type="button" role="menuitem" data-fold-info="${esc(f.name)}" ${folderBusy?'disabled':''}>Edit info</button>
               <button type="button" role="menuitem" data-fold-edit="${f.id}" ${folderBusy?'disabled':''}>Rename</button>
               <button type="button" role="menuitem" class="danger" data-fold-delete="${f.id}" ${folderBusy?'disabled':''}>Delete</button>
             </div></details>`}
      </div>
      ${picking?picker(f):''}
      ${open?members(f,idx,pend,adding):''}
    </div>`;
  };

  v.innerHTML=`
    <div class="view-head"><div>
      <button class="btn ghost back-link" id="foldBack">&larr; Back to dashboard</button>
      <h2>Vendors</h2>
      <div class="sub">Each vendor opens as a dropdown in the directory once it has 2+ apps.</div>
      <div class="vendor-flow" aria-label="How a vendor dropdown is laid out">
        <span class="vf-step"><b>Adobe</b> &#9662;</span><span class="vf-arrow">&rarr;</span>
        <span class="vf-step vf-about">About Adobe <small>vendor card</small></span><span class="vf-arrow">&rarr;</span>
        <span class="vf-step">Adobe Acrobat, Photoshop&hellip; <small>its apps</small></span>
      </div>
    </div><div class="head-actions">
      <button class="btn ghost" id="foldRefresh" ${folderBusy?'disabled':''}>Refresh vendors</button>
      ${vendorTableUrl()?`<a class="btn ghost" href="${esc(vendorTableUrl())}" target="_blank" rel="noopener" title="Open vendor_information in BigQuery">Open &#8599;</a>`:''}
    </div></div>
    <div class="ent-add">
      <div class="vend-search"><input id="foldNew" type="search" placeholder="Search vendor_information to add a vendor" maxlength="100" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="foldNewResults" value="${esc(folderDraft)}" ${folderBusy?'disabled':''}>
        <div class="vend-results" id="foldNewResults" role="listbox" hidden></div></div>
      <button class="btn" id="foldAdd" ${folderBusy?'disabled':''}>New vendor</button>
    </div>
    ${folderAdminError?`<div class="callout reject" style="margin:0 0 14px"><p>${esc(folderAdminError)}</p></div>`:''}
    ${foldersError&&!folderAdminError?`<div class="callout reject" style="margin:0 0 14px"><p>Couldn't load vendors: ${esc(foldersError)}</p></div>`:''}
    <div class="ent-section"><h3>Vendors <span class="muted-note">(${FOLDER_LIST.length})</span></h3>
      <div class="ent-list">${FOLDER_LIST.map(row).join('')||'<div class="muted-note">None yet. Name one above, then add apps to it.</div>'}</div></div>
    ${orphans.length?`<div class="ent-section"><h3>Not in the list <span class="muted-note">(${orphans.length})</span></h3>
      <div class="sub" style="margin-bottom:8px">Apps carry these vendor names, but the vendors aren&rsquo;t in the list. Add one back to manage it here.</div>
      <div class="ent-list">${orphans.map(n=>{const used=(usage.get(n.toLowerCase())||[]).length;
        return `<div class="ent-row"><div class="ent-name"><span>${esc(n)}</span></div>
          <div class="ent-use"><span class="muted-note">${used} app${used===1?'':'s'}</span></div>
          <div class="ent-actions"><button class="btn ghost" data-fold-readd="${esc(n)}" ${folderBusy?'disabled':''}>Add to list</button></div></div>`;}).join('')}</div></div>`:''}`;

  const byId=id=>FOLDER_LIST.find(f=>f.id===id);
  const patch=(id,body)=>folderApi('/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify(body)});
  $('#foldBack').onclick=()=>navigateTo('dashboard');
  $('#foldRefresh').onclick=()=>folderAction(async()=>{});
  // A new folder opens straight onto its app picker: making one is almost always to fill it.
  const add=name=>{name=String(name||'').trim();if(!name)return;
    folderAction(async()=>{const b=await folderApi('',{method:'POST',body:JSON.stringify({name})});folderPickingId=b.folder&&b.folder.id;folderDraft='';});};
  // Add a vendor searches vendor_information, so the new vendor is named exactly as its row and picks
  // up that row's info. A name with no row can still be added; Edit info then creates its row.
  const vIn=$('#foldNew'), vOut=$('#foldNewResults');
  const taken=n=>known.has(n.toLowerCase())||FOLDER_LIST.some(f=>f.vendor&&f.vendor.vendor_name===n);
  let vHits=[], vAt=-1;
  const vClose=()=>{vOut.hidden=true;vIn.setAttribute('aria-expanded','false');vAt=-1;};
  const vShow=()=>{
    const t=vIn.value.trim().toLowerCase();
    const hit=o=>!t||o.name.toLowerCase().includes(t)||(o.website||'').toLowerCase().includes(t);
    // Names that start with what's typed come first, then the rest A–Z.
    vHits=VENDOR_OPTIONS.filter(hit).sort((a,b)=>(t&&!a.name.toLowerCase().startsWith(t))-(t&&!b.name.toLowerCase().startsWith(t))).slice(0,60);
    const exact=t&&VENDOR_OPTIONS.some(o=>o.name.toLowerCase()===t);
    if(t&&!exact&&!known.has(t)) vHits.push({name:vIn.value.trim(),custom:true});
    vAt=vHits.findIndex(o=>o.custom||!taken(o.name));
    vOut.innerHTML=vHits.map((o,i)=>`<button type="button" role="option" class="vend-opt${i===vAt?' active':''}" data-vend="${i}" ${!o.custom&&taken(o.name)?'disabled':''}>
        <span>${o.custom?`Add &ldquo;${esc(o.name)}&rdquo;`:esc(o.name)}</span>
        <small>${o.custom?'Not in vendor_information. Edit info adds its row.':!o.custom&&taken(o.name)?'Already a vendor':esc([o.website,o.hq].filter(Boolean).join(' \u00b7 ')||'vendor_information')}</small></button>`).join('')
      ||'<div class="vend-empty">No vendors in vendor_information match.</div>';
    vOut.hidden=false; vIn.setAttribute('aria-expanded','true');
    vOut.querySelectorAll('[data-vend]').forEach(b=>b.onmousedown=e=>{e.preventDefault();add(vHits[+b.dataset.vend].name);});
  };
  const vMove=d=>{const ok=vHits.map((o,i)=>o.custom||!taken(o.name)?i:-1).filter(i=>i>=0);if(!ok.length)return;
    const at=ok.indexOf(vAt); vAt=ok[(at+d+ok.length)%ok.length];
    vOut.querySelectorAll('.vend-opt').forEach((b,i)=>b.classList.toggle('active',i===vAt));
    const el=vOut.querySelector('.vend-opt.active'); if(el) el.scrollIntoView({block:'nearest'});};
  const vPick=()=>{const o=vHits[vAt]; add(o&&!vOut.hidden?o.name:vIn.value);};
  $('#foldAdd').onclick=vPick;
  vIn.addEventListener('input',e=>{folderDraft=e.target.value;vShow();});
  vIn.addEventListener('focus',vShow);
  vIn.addEventListener('blur',vClose);
  vIn.addEventListener('keydown',e=>{
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();if(vOut.hidden)vShow();else vMove(e.key==='ArrowDown'?1:-1);}
    else if(e.key==='Enter'){e.preventDefault();vPick();}
    else if(e.key==='Escape'&&!vOut.hidden){e.preventDefault();vClose();}
  });
  v.querySelectorAll('[data-fold-readd]').forEach(b=>b.onclick=()=>add(b.dataset.foldReadd));
  if(folderEditingId){const i=$(`#foldName_${folderEditingId}`);if(i){i.focus();i.select();}}

  v.querySelectorAll('[data-fold-toggle]').forEach(b=>b.onclick=()=>{
    const id=b.dataset.foldToggle; folderExpanded.has(id)?folderExpanded.delete(id):folderExpanded.add(id); renderFoldersAdmin();
  });
  v.querySelectorAll('[data-fold-app]').forEach(b=>b.onclick=()=>openModal(APPS[+b.dataset.foldApp]));
  v.querySelectorAll('.fold-menu-list button').forEach(b=>b.addEventListener('click',()=>b.closest('details').open=false));
  v.querySelectorAll('[data-fold-info]').forEach(b=>b.onclick=()=>openVendorEditForm(b.dataset.foldInfo,{after:()=>{closeModal();renderFoldersAdmin();}}));
  v.querySelectorAll('[data-fold-edit]').forEach(b=>b.onclick=()=>{folderEditingId=b.dataset.foldEdit;folderAdminError='';renderFoldersAdmin();});
  v.querySelectorAll('[data-fold-cancel]').forEach(b=>b.onclick=()=>{folderEditingId=null;folderAdminError='';renderFoldersAdmin();});
  v.querySelectorAll('[data-fold-save]').forEach(b=>{
    const id=b.dataset.foldSave, input=$(`#foldName_${id}`);
    const save=()=>{const name=input.value.trim();if(!name)return;folderAction(()=>patch(id,{name}));};
    b.onclick=save;
    input.addEventListener('keydown',e=>{if(e.key==='Enter')save();if(e.key==='Escape'){folderEditingId=null;renderFoldersAdmin();}});
  });
  v.querySelectorAll('[data-fold-pick]').forEach(b=>b.onclick=()=>{
    const id=b.dataset.foldPick; folderPickingId=folderPickingId===id?null:id; folderAdminError=''; renderFoldersAdmin();
  });
  v.querySelectorAll('[data-fold-remove]').forEach(b=>b.onclick=()=>{
    const f=byId(b.dataset.foldRemove); if(f) folderMove(f,{remove:[b.dataset.appId]});
  });
  v.querySelectorAll('[data-fold-delete]').forEach(b=>b.onclick=()=>{
    const f=byId(b.dataset.foldDelete); if(!f)return;
    const used=(usage.get(f.name.toLowerCase())||[]).length;
    if(!confirm(`Delete the vendor "${f.name}"?${used?`\n\nIts ${used} app${used===1?'':'s'} stay${used===1?'s':''} in the directory, back at the top level.`:''}`))return;
    if(folderPickingId===f.id) folderPickingId=null;
    folderAction(()=>folderApi('/'+encodeURIComponent(f.id),{method:'DELETE'}));
  });

  // The picker filters and counts in place, so typing doesn't redraw the page and lose focus.
  const q=$('#foldPickQ');
  if(q){
    const go=$('#foldPickAdd'), moves=$('#foldPickMoves');
    const boxes=[...v.querySelectorAll('.fold-pick-opt input')];
    const sync=()=>{
      const picked=boxes.filter(x=>x.checked);
      go.disabled=folderBusy||!picked.length;
      go.textContent=picked.length?`Add ${picked.length} app${picked.length===1?'':'s'}`:'Add apps';
      const moving=picked.filter(x=>x.closest('.fold-pick-opt').dataset.moving).length;
      moves.textContent=moving?`${moving} will move out from under another vendor.`:'';
    };
    q.addEventListener('input',()=>{const t=q.value.trim().toLowerCase();
      v.querySelectorAll('.fold-pick-opt').forEach(o=>{o.hidden=!!t&&!o.dataset.q.includes(t);});
      v.querySelectorAll('.fold-pick-head').forEach(h=>{h.hidden=!!t;});});
    boxes.forEach(x=>x.addEventListener('change',sync));
    go.onclick=()=>{
      const f=byId(go.dataset.foldId), ids=boxes.filter(x=>x.checked).map(x=>x.value);
      if(!f||!ids.length) return;
      folderPickingId=null;
      folderMove(f,{add:ids});
    };
    $('#foldPickCancel').onclick=()=>{folderPickingId=null;renderFoldersAdmin();};
    if(!folderBusy) q.focus();
    sync();
  }
}

