// ---- Manage categories -----------------------------------------------------
// The Category dropdown and the directory's category filter both read this list. Apps store the
// category name as text, so there is no rename, and a category can only be deleted once no app
// uses it — otherwise those apps would point at a category nobody can pick.
let categoryBusy=false, categoryAdminError='';
const categoryExpanded=new Set();   // category ids whose app list is open

const categoryApi=(path,opts)=>fetch(apiUrl('/api/categories'+path),
  {...opts,headers:{'Content-Type':'application/json',...devHeaders()}})
  .then(async r=>{const b=await r.json().catch(()=>({}));if(!r.ok)throw new Error(b.error||`request failed (${r.status})`);return b;});

async function categoryAction(fn){
  if(categoryBusy) return;
  categoryBusy=true; categoryAdminError=''; renderCategoriesAdmin();
  try{ await fn(); await loadCategories(); if(categoriesError) categoryAdminError=categoriesError; }
  catch(e){ categoryAdminError=e.message||String(e); }
  finally{ categoryBusy=false; renderCategoriesAdmin(); }
}

// Category name (lowercased) → indexes into APPS, sorted by app name.
function categoryUsage(){
  const apps=new Map();
  APPS.forEach((a,i)=>{const c=String(a.category||'').trim().toLowerCase(); if(!c)return;
    if(!apps.has(c)) apps.set(c,[]); apps.get(c).push(i);});
  apps.forEach(l=>l.sort((x,y)=>(APPS[x].name||'').localeCompare(APPS[y].name||'')));
  return apps;
}

function renderCategoriesAdmin(){
  const v=$('#categoriesView'); if(!v||!isAdminView()) return;
  countEl.textContent='';
  const usage=categoryUsage();
  const known=new Set(CATEGORY_LIST.map(c=>c.name.toLowerCase()));
  // Categories an app carries that aren't in the managed list — usually old values. Shown so an
  // admin can see them, and add one back if it should be pickable.
  const orphans=[...new Set(APPS.map(a=>String(a.category||'').trim()).filter(c=>c&&!known.has(c.toLowerCase())))].sort((a,b)=>a.localeCompare(b));

  const appList=idx=>`<div class="ent-apps">${idx.map(i=>{const a=APPS[i];
    return `<button class="ent-app" data-cat-app="${i}"><span>${esc(a.name||'(unnamed)')}</span><span class="ent-app-vendor">${a.vendor&&a.vendor.trim().toLowerCase()!==(a.name||'').trim().toLowerCase()?esc(a.vendor):''}</span></button>`;}).join('')}</div>`;
  const row=c=>{
    const idx=usage.get(c.name.toLowerCase())||[], used=idx.length, open=used&&categoryExpanded.has(c.id);
    return `<div class="ent-row">
      <div class="ent-name"><span>${esc(c.name)}</span></div>
      <div class="ent-use">${used
        ? `<button class="ent-use-toggle" data-cat-toggle="${c.id}" aria-expanded="${open?'true':'false'}">${used} app${used===1?'':'s'} <span class="chev">&#9654;</span></button>`
        : '<span class="muted-note">unused</span>'}</div>
      <div class="ent-actions"><button class="btn ghost" data-cat-delete="${c.id}" ${categoryBusy||used?'disabled':''} title="${used?'Move its apps to another category before deleting it':'Delete this category'}">Delete</button></div>
      ${open?appList(idx):''}
    </div>`;
  };

  v.innerHTML=`
    <div class="view-head"><div>
      <button class="btn ghost back-link" id="catBack">&larr; Back to dashboard</button>
      <h2>Categories</h2>
      <div class="sub">These are the choices in the Category dropdown on Add/Edit App and in the directory's category filter. A category can only be deleted once no app uses it.</div>
    </div><div class="head-actions">
      <button class="btn ghost" id="catRefresh" ${categoryBusy?'disabled':''}>Refresh categories</button>
    </div></div>
    <div class="ent-add">
      <input id="catNew" placeholder="New category name" maxlength="100" ${categoryBusy?'disabled':''}>
      <button class="btn" id="catAdd" ${categoryBusy?'disabled':''}>Add category</button>
    </div>
    ${categoryAdminError?`<div class="callout reject" style="margin:0 0 14px"><p>${esc(categoryAdminError)}</p></div>`:''}
    ${categoriesError&&!categoryAdminError?`<div class="callout reject" style="margin:0 0 14px"><p>Couldn't load categories: ${esc(categoriesError)}</p></div>`:''}
    <div class="ent-section"><h3>Categories <span class="muted-note">(${CATEGORY_LIST.length})</span></h3>
      <div class="ent-list">${CATEGORY_LIST.map(row).join('')||'<div class="muted-note">None.</div>'}</div></div>
    ${orphans.length?`<div class="ent-section"><h3>Not in the list <span class="muted-note">(${orphans.length})</span></h3>
      <div class="sub" style="margin-bottom:8px">Apps carry these categories, but they aren't choices any more. They still appear in the filter while apps use them.</div>
      <div class="ent-list">${orphans.map(n=>{const used=(usage.get(n.toLowerCase())||[]).length;
        return `<div class="ent-row"><div class="ent-name"><span>${esc(n)}</span></div>
          <div class="ent-use"><span class="muted-note">${used} app${used===1?'':'s'}</span></div>
          <div class="ent-actions"><button class="btn ghost" data-cat-readd="${esc(n)}" ${categoryBusy?'disabled':''}>Add to list</button></div></div>`;}).join('')}</div></div>`:''}`;

  $('#catBack').onclick=()=>navigateTo('dashboard');
  $('#catRefresh').onclick=()=>categoryAction(async()=>{});
  const add=name=>{name=String(name||'').trim();if(!name)return;categoryAction(()=>categoryApi('',{method:'POST',body:JSON.stringify({name})}));};
  $('#catAdd').onclick=()=>add($('#catNew').value);
  $('#catNew').addEventListener('keydown',e=>{if(e.key==='Enter')add($('#catNew').value);});
  v.querySelectorAll('[data-cat-readd]').forEach(b=>b.onclick=()=>add(b.dataset.catReadd));
  v.querySelectorAll('[data-cat-toggle]').forEach(b=>b.onclick=()=>{
    const id=b.dataset.catToggle; categoryExpanded.has(id)?categoryExpanded.delete(id):categoryExpanded.add(id); renderCategoriesAdmin();
  });
  v.querySelectorAll('[data-cat-app]').forEach(b=>b.onclick=()=>openModal(APPS[+b.dataset.catApp]));
  v.querySelectorAll('[data-cat-delete]').forEach(b=>b.onclick=()=>{
    const c=CATEGORY_LIST.find(x=>x.id===b.dataset.catDelete); if(!c)return;
    if(!confirm(`Delete the category "${c.name}"?\n\nIt will no longer be offered in the Category dropdown or the filter.`))return;
    categoryAction(()=>categoryApi('/'+encodeURIComponent(c.id),{method:'DELETE'}));
  });
}

