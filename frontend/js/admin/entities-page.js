function renderEntitiesAdmin(){
  const v=$('#entitiesView'); if(!v||!isAdminView()) return;
  countEl.textContent='';
  const usage=entityUsage();
  const active=ENTITY_LIST.filter(e=>!e.archived), archived=ENTITY_LIST.filter(e=>e.archived);

  const row=e=>{
    const appIdx=usage.get(e.name)||[], used=appIdx.length;
    const editing=entityEditingId===e.id, open=used&&entityExpanded.has(e.id);
    return `<div class="ent-row${e.archived?' archived':''}">
      <div class="ent-name">${editing
        ? `<input class="ent-input" id="entName_${e.id}" value="${esc(e.name)}">`
        : `<span>${esc(e.name)}</span>${e.archived?'<span class="chip entity archived" style="margin-left:8px">archived</span>':''}`}</div>
      <div class="ent-use">${used
        ? `<button class="ent-use-toggle" data-ent-toggle="${e.id}" aria-expanded="${open?'true':'false'}">${used} app${used===1?'':'s'} <span class="chev">&#9654;</span></button>`
        : '<span class="muted-note">unused</span>'}</div>
      <div class="ent-actions">${editing
        ? `<button class="btn" data-ent-save="${e.id}" ${entityBusy?'disabled':''}>Save</button>
           <button class="btn ghost" data-ent-cancel="1">Cancel</button>`
        : `<button class="btn ghost" data-ent-edit="${e.id}" ${entityBusy?'disabled':''}>Rename</button>
           ${e.archived
             ? `<button class="btn ghost" data-ent-restore="${e.id}" ${entityBusy?'disabled':''}>Restore</button>`
             : `<button class="btn ghost" data-ent-archive="${e.id}" ${entityBusy?'disabled':''}>Archive</button>`}`}
      </div>
      ${open?`<div class="ent-apps">${appIdx.map(i=>{const a=APPS[i];
        return `<button class="ent-app" data-ent-app="${i}"><span>${esc(a.name||'(unnamed)')}</span><span class="ent-app-vendor">${a.vendor&&a.vendor.trim().toLowerCase()!==(a.name||'').trim().toLowerCase()?esc(a.vendor):''}</span></button>`;}).join('')}</div>`:''}
    </div>`;
  };

  v.innerHTML=`
    <div class="view-head"><div>
      <button class="btn ghost back-link" id="entBack">&larr; Back to dashboard</button>
      <h2>Entities</h2>
      <div class="sub">Renaming updates every app tagged with that entity. Archiving keeps the tag on those apps but removes it from the pickers.</div>
    </div><div class="head-actions">
      <button class="btn ghost" id="entRefresh" ${entityBusy?'disabled':''}>${entityRefreshing?'Refreshing&hellip;':'Refresh entities'}</button>
    </div></div>
    <div class="ent-add">
      <input id="entNew" placeholder="New entity name" ${entityBusy?'disabled':''}>
      <button class="btn" id="entAdd" ${entityBusy?'disabled':''}>Add entity</button>
    </div>
    ${entityAdminError?`<div class="callout reject" style="margin:0 0 14px"><p>${esc(entityAdminError)}</p></div>`:''}
    <div class="ent-section"><h3>Active <span class="muted-note">(${active.length})</span></h3>
      <div class="ent-list">${active.map(row).join('')||'<div class="muted-note">None.</div>'}</div></div>
    <div class="ent-section"><h3>Archived <span class="muted-note">(${archived.length})</span></h3>
      ${archived.length
        ? `<div class="ent-list">${archived.map(row).join('')}</div>`
        : '<div class="muted-note">None. Archiving an entity moves it here and keeps its tags on the apps that used it.</div>'}</div>`;

  $('#entBack').onclick=()=>navigateTo('dashboard');
  $('#entRefresh').onclick=refreshEntitiesAdmin;
  const add=()=>{const name=$('#entNew').value.trim();if(!name)return;entityAction(()=>entityApi('',{method:'POST',body:JSON.stringify({name})}));};
  $('#entAdd').onclick=add;
  $('#entNew').addEventListener('keydown',e=>{if(e.key==='Enter')add();});
  if(entityEditingId){const i=$(`#entName_${entityEditingId}`);if(i){i.focus();i.select();}}

  v.querySelectorAll('[data-ent-toggle]').forEach(b=>b.onclick=()=>{
    const id=b.dataset.entToggle; entityExpanded.has(id)?entityExpanded.delete(id):entityExpanded.add(id); renderEntitiesAdmin();
  });
  v.querySelectorAll('[data-ent-app]').forEach(b=>b.onclick=()=>openModal(APPS[+b.dataset.entApp]));
  v.querySelectorAll('[data-ent-edit]').forEach(b=>b.onclick=()=>{entityEditingId=b.dataset.entEdit;entityAdminError='';renderEntitiesAdmin();});
  v.querySelectorAll('[data-ent-cancel]').forEach(b=>b.onclick=()=>{entityEditingId=null;entityAdminError='';renderEntitiesAdmin();});
  v.querySelectorAll('[data-ent-save]').forEach(b=>b.onclick=()=>{
    const id=b.dataset.entSave, name=$(`#entName_${id}`).value.trim();
    entityAction(()=>entityApi('/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify({action:'rename',name})}));
  });
  v.querySelectorAll('[data-ent-archive]').forEach(b=>b.onclick=()=>{
    const id=b.dataset.entArchive, e=ENTITY_LIST.find(x=>x.id===id), used=(usage.get(e.name)||[]).length;
    if(!confirm(`Archive "${e.name}"?\n\nIt stays on ${used} app${used===1?'':'s'} as history, but nobody will be able to assign it to anything new.`))return;
    entityAction(()=>entityApi('/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify({action:'archive'})}));
  });
  v.querySelectorAll('[data-ent-restore]').forEach(b=>b.onclick=()=>{
    entityAction(()=>entityApi('/'+encodeURIComponent(b.dataset.entRestore),{method:'PATCH',body:JSON.stringify({action:'restore'})}));
  });
}

