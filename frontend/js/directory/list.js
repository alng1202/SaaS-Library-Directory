function render(){
  if(isFullPageRoute(routeName())){   // those views own the main area
    if(routeName()==='contracts') renderContractsAdmin();   // app data it lists may have changed
    return;
  }
  // Contract prices are admin data, so the filter only exists in the admin view.
  buildAlertFilter();
  const activeAlert=ALERTS.find(x=>x.id===fAlert.value);
  const q=qEl.value.trim().toLowerCase(), o=fOkta.value, ap=fApproved.value, cat=fCategory.value;
  // What the current POV is allowed to list at all, before any filter. The server sends an admin
  // every app including the not-yet-approved ones and sends everyone else only the approved ones —
  // so end-user POV has to apply that same rule, or an admin's default view shows apps no end user
  // can see, with nothing to mark them as such now the approval badge is gone.
  const povApps=isAdmin()&&!isAdminView()?APPS.filter(a=>approvalState(a.approved)==='yes'):APPS;
  const listed=povApps.filter(a=>{
    if(o && oktaClass(a.okta)!==o) return false;
    if(ap){
      const state=approvalState(a.approved);
      if(ap==='yes'&&state!=='yes')return false;
      if(ap==='no'&&state!=='no')return false;
      if(ap==='pending'&&state!=='pending')return false;
    }
    // An app can serve several entities, so match on membership rather than equality.
    // Archived tags count too, otherwise filtering by an archived entity — the way you find
    // what a wound-down entity used — would return nothing. Non-admins have no archived
    // tags to match against, since the server strips them.
    if(fEntity.value && !matchesEntity(a,fEntity.value)) return false;
    if(isAdminView() && fHelpdesk.value && (a.helpdesk===true)!==(fHelpdesk.value==='yes')) return false;
    if(cat && a.category!==cat) return false;
    if(activeAlert && !activeAlert.test(a)) return false;
    if(coreOnly && !coreGroupOf(a)) return false;
    if(q){const blob=(a.name+' '+a.vendor+' '+a.description+' '+a.subscription+' '+a.category+' '+a.folder+' '+a.entity.join(' ')+' '+(a.entityArchived||[]).join(' ')+(isAdminView()&&a.helpdesk?' helpdesk':'')).toLowerCase(); if(!blob.includes(q))return false;}
    return true;
  });
  const name=a=>(a.name||'').toLowerCase();
  const oktaRank={yes:0,no:1};
  const cmp=(a,b)=>{
    if(fSort.value==='infosec'){const da=parseDate(a.infosec),db=parseDate(b.infosec);const va=da?da.getTime():-Infinity,vb=db?db.getTime():-Infinity;let r=va-vb;if(r===0)r=name(a).localeCompare(name(b));return descending?-r:r;}
    let r; switch(fSort.value){case 'vendor':r=(a.vendor||'~').toLowerCase().localeCompare((b.vendor||'~').toLowerCase());break;default:r=0;}
    if(r===0)r=name(a).localeCompare(name(b));
    return descending?-r:r;
  };
  listed.sort(cmp);

  countEl.textContent = povApps.length ? `${listed.length} of ${povApps.length} apps` : '';
  const coreTotal=povApps.filter(coreGroupOf).length;
  $('#coreBtnCount').textContent=coreTotal?String(coreTotal):'';
  $('#viewAllCount').textContent=povApps.length?String(povApps.length):'';
  renderFilterChips();
  if(!listed.length){
    empty.style.display='block';
    // An admin who searches for an app they know exists and gets nothing deserves to know why:
    // end-user POV is hiding it because it isn't approved. Only shown when it is the explanation.
    const hidden=APPS.length-povApps.length;
    empty.innerHTML='No apps match your search.'+(hidden?`<p class="muted-note">${hidden} app${hidden===1?'':'s'} awaiting approval ${hidden===1?'is':'are'} hidden in the end-user view. Switch to admin view to include ${hidden===1?'it':'them'}.</p>`:'');
    list.innerHTML='';return;
  }
  empty.style.display='none';
  // Core view: the same rows, under the four group headings in their fixed order, with no vendor
  // folders — the point is the grouping, and "Adobe Creative Cloud" must sit under its group.
  if(coreOnly){
    list.innerHTML=CORE_GROUPS.map((g,i)=>{
      const apps=listed.filter(a=>a.coreGroup===g.id);
      if(!apps.length) return '';
      return `<div class="core-head" style="--core:${g.color}"><span class="core-num">${i+1}</span><h2>${esc(g.label)}</h2><span class="core-n">${apps.length}</span></div>${apps.map(rowHtml).join('')}`;
    }).join('');
    return;
  }
  // Folder heads come from APPS rather than `listed`, so a search for "captivate" still shows
  // Captivate inside its Adobe folder even though the Adobe row itself doesn't match.
  // A folder needs at least two products in this view; a folder with one (Google) is just its row.
  // Named as the folder list spells it, falling back to the app's own text for a folder that has
  // since left the list.
  const famSize={};povApps.forEach(m=>{const v=m.folder.toLowerCase();if(v)famSize[v]=(famSize[v]||0)+1;});
  const folderName=v=>(FOLDER_LIST.find(f=>f.name.toLowerCase()===v)||{}).name||povApps.find(m=>m.folder.toLowerCase()===v).folder;
  const familyOf=a=>{const v=a.folder.toLowerCase();return v&&famSize[v]>1?folderName(v):'';};
  // The base app: the folder's own app, named exactly like it.
  const headOf=fam=>povApps.find(h=>familyOf(h)===fam&&(h.name||'').trim().toLowerCase()===fam.toLowerCase())||null;
  // One entry per folder, sorted like an app: by its base app when it has one, otherwise by a
  // stand-in named after the folder, so "Microsoft" sits under M rather than under its first product.
  const famKeys=[...new Set(listed.map(familyOf).filter(Boolean))].map(fam=>({fam,key:headOf(fam)||{name:fam,vendor:fam}}));
  const entries=[...listed.filter(a=>!familyOf(a)).map(a=>({a,key:a})),...famKeys].sort((x,y)=>cmp(x.key,y.key));
  list.innerHTML=entries.map(({a,fam})=>{
    if(!fam) return rowHtml(a);
    const head=headOf(fam);
    // No base app: borrow the icon of a member whose icon is the vendor's own (Power BI's
    // microsoft.com favicon, not LinkedIn's).
    const famMembers=povApps.filter(m=>familyOf(m)===fam);
    const host=u=>{try{return new URL(u).hostname.replace(/^www\./,'');}catch(e){return '';}};
    const iconFrom=famMembers.find(m=>m.iconUrl&&host(m.vendorUrl)&&m.iconUrl.includes(host(m.vendorUrl)))||famMembers[0];
    // When no member's icon is the vendor's own (every Autodesk product has its own badge), use the
    // vendor's favicon rather than dressing the whole folder as one of its products. A folder of
    // several vendors' apps ("Design tools") belongs to none of them, so it gets a folder icon.
    const hosts=[...new Set(famMembers.map(m=>host(m.vendorUrl)).filter(Boolean))];
    const vendorHost=hosts.length===1?hosts[0]:'';
    const folderIcon=!vendorHost?'':iconFrom&&iconFrom.iconUrl&&iconFrom.iconUrl.includes(vendorHost)?iconFrom.iconUrl
      :`https://www.google.com/s2/favicons?domain=${encodeURIComponent(vendorHost)}&sz=128`;
    const folder=head||{name:fam,iconUrl:folderIcon,category:'',isFolder:!vendorHost};
    // The head's own row is listed first inside the folder as the base product, then the rest A–Z
    // in the current sort order.
    const members=listed.filter(m=>familyOf(m)===fam).sort((x,y)=>(x===head?-1:y===head?1:0));
    const total=famMembers.length;
    // Searching opens the folder, since the match the user typed may be inside it.
    const open=q?!closedWhileSearching.has(fam):openFamilies.has(fam);
    const idx=head?APPS.indexOf(head):APPS.indexOf(members[0]);
    return `<div class="family${open?' open':''}" data-family="${esc(fam)}">
      <div class="row family-head" data-family="${esc(fam)}" role="button" tabindex="0" aria-expanded="${open}" style="--row-index:${Math.min(idx,10)}">
        <div class="r-top">
          <div class="r-left">
            ${folder.isFolder?FOLDER_TILE:iconTileHtml(folder)}
            <div class="r-name"><span class="nm">${esc(folder.name)}</span><span class="vd r-count">${members.length<total?`${members.length} of ${total}`:total} product${total===1?'':'s'}</span></div>
          </div>
          <div class="r-tags">
            ${folder.category?`<span class="chip">${esc(folder.category)}</span>`:''}
            <span class="family-caret" aria-hidden="true">&#9654;</span>
          </div>
        </div>
      </div>
      <div class="family-body"${open?'':' inert'}><div class="family-children">${vendorRowHtml(fam,folder)}${members.map(rowHtml).join('')}</div></div>
    </div>`;
  }).join('');
}
// The first row inside a vendor's dropdown: opens the vendor's own card rather than an app.
function vendorRowHtml(fam,folder){
  const v=vendorInfoOf(fam);
  const status=v&&v.assessment_status;
  return `<div class="row vendor-row" data-vendor="${esc(fam)}" role="button" tabindex="0">
      <div class="r-top">
        <div class="r-left">
          ${folder.isFolder?FOLDER_TILE:iconTileHtml(folder)}
          <div class="r-name"><span class="nm">About ${esc(fam)}</span><span class="vd">Vendor information</span></div>
        </div>
        <div class="r-tags">${status?`<span class="flag${/approved/i.test(status)?' ok':''}">${esc(status)}</span>`:''}</div>
      </div>
      ${v&&v.company_mission?`<p class="r-desc">${esc(v.company_mission)}</p>`:''}
    </div>`;
}
const vendorInfoOf=fam=>(FOLDER_LIST.find(f=>f.name.toLowerCase()===String(fam).toLowerCase())||{}).vendor||null;
const FOLDER_TILE=`<span class="r-icon r-folder" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></span>`;
function rowHtml(a){
    const idx=APPS.indexOf(a);
    const appr=(a.approved||'').toLowerCase().startsWith('yes');
    const apprNo=(a.approved||'').toLowerCase().startsWith('no');
    return `<div class="row" data-i="${idx}" style="--row-index:${Math.min(idx,10)}">
      <div class="r-top">
        <div class="r-left">
          ${iconTileHtml(a)}
          <div class="r-name"><span class="nm">${esc(a.name)}</span>${a.vendor?`<span class="vd">${esc(a.vendor)}</span>`:''}</div>
        </div>
        <div class="r-tags">
          ${entityChipsHtml(a)}
          ${a.category?`<span class="chip">${esc(a.category)}</span>`:''}
          ${isStale(a)?`<span class="flag" title="InfoSec review over 5 years old or missing">&#9888; Stale InfoSec Review</span>`:''}
          ${isAdminView()&&contractExpired(a)?`<span class="flag" title="Northwind's contract ended ${esc(effectiveContract(a).end)}. Renew it or import the new contract.">&#9888; Contract expired &middot; update price</span>`:''}
          ${isAdminView()&&a.helpdesk?helpdeskLabelHtml():''}
          ${isAdminView()?approvalBadge(a.approved):''}
          <span class="okta ${oktaClass(a.okta)}">Okta: ${esc(sel(a.okta)||'No')}</span>
        </div>
      </div>
      ${a.homepageDesc?`<p class="r-desc">${esc(a.homepageDesc)}</p>`:''}
    </div>`;
}

