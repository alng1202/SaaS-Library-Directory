// ============================================================================
// ENTITY MANAGEMENT (admin) — /entities
// Add, rename, archive, restore. There is deliberately no delete: archiving keeps the entity
// attached to every app that used it, so the record of who used what survives, while removing
// it from the pickers so nobody can assign it again.
// ============================================================================
let entityBusy=false, entityRefreshing=false, entityEditingId=null, entityAdminError='';
const entityExpanded=new Set();   // entity ids whose app list is open

const entityApi=(path,opts)=>fetch(apiUrl('/api/entities'+path),
  {...opts,headers:{'Content-Type':'application/json',...devHeaders()}})
  .then(async r=>{const b=await r.json().catch(()=>({}));if(!r.ok)throw new Error(b.error||`request failed (${r.status})`);return b;});

async function entityAction(fn){
  if(entityBusy) return;
  entityBusy=true; entityAdminError=''; renderEntitiesAdmin();
  try{ await fn(); await loadEntities(); entityEditingId=null; }
  catch(e){ entityAdminError=e.message||String(e); }
  finally{ entityBusy=false; renderEntitiesAdmin(); }
}

async function refreshEntitiesAdmin(){
  if(entityBusy) return;
  entityBusy=true; entityRefreshing=true; entityAdminError=''; renderEntitiesAdmin();
  await loadEntities();
  if(entitiesError) entityAdminError=entitiesError;
  entityBusy=false; entityRefreshing=false; renderEntitiesAdmin();
}

// Which apps carry each tag, so an admin can see what archiving would affect first.
// Values are app indexes into APPS, sorted by app name.
function entityUsage(){
  const apps=new Map();
  APPS.forEach((a,i)=>[...new Set([...(a.entity||[]),...(a.entityArchived||[])])].forEach(n=>{
    if(!apps.has(n)) apps.set(n,[]); apps.get(n).push(i);
  }));
  apps.forEach(l=>l.sort((x,y)=>(APPS[x].name||'').localeCompare(APPS[y].name||'')));
  return apps;
}

