// Goes to a snapshot type's own page (/snapshots/apps, /snapshots/actions).
function openSnapKind(kind){
  const path=`/snapshots/${kind}`;
  if(location.pathname!==path) history.pushState({view:'snapshots'},'',path);
  syncRouteState();
}
function showSnapKind(kind){
  snapKind=kind; snapExpandedId=null; snapFormError=''; snapDateMode=null; snapIncludePricing=false; snapPricingOnly=false;
  renderSnapshots(); window.scrollTo(0,0);
  // History only, so filters picked while this is in flight survive it.
  loadSnapshots().then(()=>{ if(snapKind===kind) renderSnapHistory(); });
}

function renderSnapshotLanding(v){
  const meta=kind=>{
    if(!snapshotsLoaded||snapshotError) return '';
    const mine=SNAPSHOTS.filter(s=>snapKindOf(s)===kind);
    if(!mine.length) return 'No exports yet';
    return `${mine.length} export${mine.length===1?'':'s'} · last ${esc(snapWhen(mine[0].requestedAt))}`;
  };
  const icon={
    apps:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    actions:'<path d="M4 6h16M4 12h10M4 18h13"/><circle cx="19" cy="12" r="2"/>'
  };
  v.innerHTML=`<div class="view-head">
      <div><button class="btn ghost back-link" id="snapBack">&larr; Back to dashboard</button>
        <h2>Snapshots</h2>
        <div class="sub">Point-in-time exports as CSV, PDF or Excel — stored on this computer so every admin can see and download them. Pick what to export.</div></div>
      <div class="head-actions">${SNAP_BUCKET?`<a class="btn ghost" href="https://console.cloud.google.com/storage/browser/${esc(SNAP_BUCKET)}" target="_blank" rel="noopener noreferrer">Open bucket&nbsp;&#8599;</a>`:''}</div></div>
    ${snapshotError?`<div class="form-err" style="margin-bottom:14px">Couldn&rsquo;t load export history: ${esc(snapshotError)}</div>`:''}
    <div class="snap-kinds">${Object.entries(SNAP_KINDS).map(([k,info])=>`<button type="button" class="snap-kind" data-snap-kind="${k}">
        <span class="snap-kind-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">${icon[k]}</svg></span>
        <span class="snap-kind-title">${esc(info.title)}</span>
        <span class="snap-kind-desc">${esc(info.desc)}</span>
        <span class="snap-kind-meta">${meta(k)}</span>
      </button>`).join('')}</div>`;
  $('#snapBack').onclick=()=>navigateTo('dashboard');
  v.querySelectorAll('[data-snap-kind]').forEach(b=>b.onclick=()=>openSnapKind(b.dataset.snapKind));
}

// App categories and entities run to dozens of values, so they get a compact, searchable picker
// instead of the full-size checkbox grid the short label groups use. Searching only hides
// options (never re-renders), so what's already checked stays checked. `sections` is
// [[subheading, values]]; a section with no values is skipped.
function snapPicker({key,name,label,placeholder,sections,emptyText}){
  const any=sections.some(([,items])=>items.length);
  const chip=item=>{
    const [v,text]=Array.isArray(item)?item:[item,item];
    return `<label class="snap-chip" data-snap-pick-text="${esc(text.toLowerCase())}"><input type="checkbox" name="${esc(name)}" value="${esc(v)}"><span>${esc(text)}</span></label>`;
  };
  return `<div class="snap-pick" data-snap-pick="${esc(key)}">
    <div class="snap-pick-head">
      <span class="snap-pick-title">${esc(label)}</span>
      <span class="snap-pick-count" data-snap-pick-count></span>
      <span class="snap-pick-actions"><button type="button" class="snap-link" data-snap-pick-all>Select all</button><button type="button" class="snap-link" data-snap-pick-clear>Clear</button></span>
    </div>
    ${any?`<input type="search" class="snap-pick-search" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}" autocomplete="off">
    <div class="snap-pick-list">${sections.filter(([,items])=>items.length).map(([sub,items])=>`${sub?`<div class="snap-pick-sub">${esc(sub)}</div>`:''}
      <div class="snap-pick-chips">${items.map(chip).join('')}</div>`).join('')}
      <div class="snap-hint snap-pick-none" hidden>No matches.</div>
    </div>`:`<div class="snap-hint">${esc(emptyText)}</div>`}
    <div class="snap-pick-warn" data-snap-pick-warn hidden>Pick at least one</div>
  </div>`;
}
function wireSnapPickers(v){
  v.querySelectorAll('[data-snap-pick]').forEach(pick=>{
    const search=pick.querySelector('.snap-pick-search');
    const shown=()=>[...pick.querySelectorAll('.snap-chip')].filter(c=>!c.hidden);
    if(search) search.addEventListener('input',()=>{
      const q=search.value.trim().toLowerCase();
      pick.querySelectorAll('.snap-chip').forEach(c=>{c.hidden=!!q&&!c.dataset.snapPickText.includes(q);});
      // A subheading (e.g. "Archived") disappears when none of its options match.
      pick.querySelectorAll('.snap-pick-chips').forEach(g=>{
        const has=[...g.children].some(c=>!c.hidden);
        g.hidden=!has; const sub=g.previousElementSibling; if(sub&&sub.classList.contains('snap-pick-sub')) sub.hidden=!has;
      });
      const none=pick.querySelector('.snap-pick-none'); if(none) none.hidden=shown().length>0;
    });
    pick.querySelector('[data-snap-pick-all]').onclick=()=>{ pick.querySelectorAll('input[type=checkbox]').forEach(cb=>{cb.checked=true;}); updateSnapGate(); };
    pick.querySelector('[data-snap-pick-clear]').onclick=()=>{ pick.querySelectorAll('input[type=checkbox]').forEach(cb=>{cb.checked=false;}); updateSnapGate(); };
  });
}

function renderSnapshots(){
  const v=$('#snapshotsView'); if(!v) return;
  if(!snapKind){ renderSnapshotLanding(v); return; }
  const kind=snapKind, info=SNAP_KINDS[kind];
  const withActivity=kind==='actions', withApps=kind==='apps';

  const bucketLink=SNAP_BUCKET?`<a class="btn ghost" href="https://console.cloud.google.com/storage/browser/${esc(SNAP_BUCKET)}" target="_blank" rel="noopener noreferrer">Open bucket&nbsp;&#8599;</a>`:'';
  const formatSelect=`<select id="snapFormat" aria-label="Format"><option value="xlsx" selected>Excel</option><option value="csv">CSV</option><option value="pdf">PDF</option></select>`;
  const isApps=kind==='apps';
  const quickAttr=isApps?'data-snap-app-quick':'data-snap-quick';
  const head=`<div class="snap-top-row"><button class="btn ghost back-link" id="snapBack">&larr; Back to snapshot types</button>
      <div class="head-actions">${bucketLink}<button class="btn ghost" id="snapRefresh">Refresh</button></div></div>
    <div class="snap-apps-head">
      <div><h2>${isApps?'Apps + Price':'Action'} snapshots</h2>
        <div class="sub">${isApps?'Filter the app directory, then export.':'Filter the activity log, then export.'}</div>
        <div class="sub snap-tip">Tip: click a group&rsquo;s name (like ${isApps?'Approval':'Decisions'}) to select every option in it.</div></div>
      <div class="snap-apps-tools">
        <div class="snap-seg" role="group" aria-label="Select or clear every filter">
          <button type="button" class="snap-seg-btn" ${quickAttr}="all" aria-pressed="false"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>Select all</button>
          <button type="button" class="snap-seg-btn" ${quickAttr}="none" aria-pressed="false"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>Clear all</button>
        </div>
        <label class="snap-format"><span>Format</span>${formatSelect}</label>
      </div></div>`;
  const lopt=(name,value,label,color)=>`<label class="snap-lopt"><input type="checkbox" name="${esc(name)}" value="${esc(value)}"><span class="snap-dot ${color}"></span>${esc(label)}</label>`;

  // Actions: the date range is the first card, then one card per activity category group.
  const activitySection=!withActivity?'':`<div class="snap-lcards">
      <div class="snap-lcard snap-date-card">
        <div class="snap-opt-group-label">Date range</div>
        <label class="snap-field"><span>From</span><input type="date" id="snapFrom"></label>
        <label class="snap-field"><span>To</span><input type="date" id="snapTo"></label>
        <div class="snap-date-quick">
          <button type="button" class="snap-quick-btn" data-snap-date-quick="today">Today</button>
          <button type="button" class="snap-quick-btn" data-snap-date-quick="allTime">All time</button>
        </div>
      </div>
      ${SNAP_CATEGORY_GROUPS.map(([groupLabel,keys])=>`<div class="snap-lcard">
        <button type="button" class="snap-opt-group-label snap-lcard-toggle" data-snap-card-toggle title="Select or clear every option in this group">${esc(groupLabel)}</button>
        ${keys.map(key=>lopt('snap_cat',key,...SNAP_CATEGORY_INFO[key])).join('')}
      </div>`).join('')}</div>`;

  // Apps: Include pricing toggle. Switched on, it opens the pricing filter cards (subscription,
  // contract, public pricing, an optional contract end-date range) and adds the pricing columns.
  const on=snapIncludePricing;
  const pricingSection=!withApps?'':`<div class="snap-pricing${on?' on':''}">
      <button type="button" class="snap-pricing-toggle" id="snapPricingToggle" role="switch" aria-checked="${on}" aria-controls="snapPricingBody">
        <span class="snap-switch" aria-hidden="true"></span>
        <span class="snap-pricing-copy"><span class="snap-pricing-title">Include pricing</span>
          <span class="snap-pricing-sub">Subscription, Northwind&rsquo;s contract and the vendor&rsquo;s public plans for each app${on?'':' — turn on to filter by them'}</span></span>
        <svg class="snap-pricing-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </button>
      <div class="snap-lcards snap-pricing-body" id="snapPricingBody"${on?'':' hidden'}>
      <div class="snap-pricing-all">
        <span class="snap-pricing-k">Export</span>
        <div class="snap-seg" role="group" aria-label="What the export includes">
          <button type="button" class="snap-seg-btn${snapPricingOnly?'':' on'}" data-snap-pricing-only="false" aria-pressed="${!snapPricingOnly}">App details + pricing</button>
          <button type="button" class="snap-seg-btn${snapPricingOnly?' on':''}" data-snap-pricing-only="true" aria-pressed="${snapPricingOnly}">Pricing only</button>
        </div>
        <span class="field-note" id="snapPricingOnlyNote">${snapPricingOnly?'Each app&rsquo;s name, vendor and subscription model, then its pricing. App details are left out.':'Every app detail column, then the pricing columns.'}</span>
      </div>
      <div class="snap-pricing-all">
        <label class="snap-lopt"><input type="checkbox" id="snapPricingAll"><span class="snap-dot ok"></span>Select all prices</label>
        <span class="field-note">Every subscription, contract and public-pricing option</span>
      </div>
      ${PRICING_LABEL_GROUPS.filter(([g])=>g!=='public').map(([g,label,opts,aside])=>`<div class="snap-lcard">
        ${snapCardHtml(snapPricingInput(g),label,opts,aside,lopt)}
      </div>`).join('')}
      <div class="snap-lcard snap-date-card" title="Leave both blank to include every app, with or without a contract.">
        <div class="snap-opt-group-label">Contract ends</div>
        <label class="snap-field"><span>From</span><input type="date" id="snapFrom"></label>
        <label class="snap-field"><span>To</span><input type="date" id="snapTo"></label>
      </div>
      ${PRICING_LABEL_GROUPS.filter(([g])=>g==='public').map(([g,label,opts,aside])=>`<details class="snap-lcard snap-lcard-fold">
        <summary>${esc(label)}<span class="snap-fold-hint">Whether the vendor&rsquo;s prices could be read</span></summary>
        ${snapCardHtml(snapPricingInput(g),'Select all',opts,aside,lopt)}
      </details>`).join('')}</div></div>`;

  const cats=snapAppCategories(), ents=snapAppEntities();
  const appsSection=!withApps?'':`
      <div class="snap-lcards snap-lcards-apps" title="A group with nothing picked includes every app.">${[...APP_LABEL_GROUPS].sort((x,y)=>(y[0]==='core')-(x[0]==='core')).map(([g,label,opts,aside])=>g==='core'
        // First card, on the left. All apps vs Core apps, one or the other. Picking Core apps opens its groups, all ticked;
        // the two switches only mirror the group boxes (synced in updateSnapGate), which are what's sent.
        ? `<div class="snap-lcard">
        <div class="snap-opt-group-label">${esc(label)}</div>
        <label class="snap-lopt"><input type="checkbox" id="snapCoreAll" checked><span class="snap-dot neutral"></span>All apps</label>
        <label class="snap-lopt"><input type="checkbox" id="snapCoreOnly"><span class="snap-dot ok"></span>Core apps<span class="snap-core-caret" aria-hidden="true"></span></label>
        <div class="snap-core-groups" id="snapCoreGroups" hidden>${opts.map(([value,long,color,short])=>lopt(snapAppInput(g),value,short||long,color)).join('')}</div>
      </div>`
        : `<div class="snap-lcard"${SNAP_DETAIL_GROUPS.includes(g)?' data-snap-detail-card':''}>
        ${snapCardHtml(snapAppInput(g),label,opts,aside,lopt)}
      </div>`).join('')}</div>
      <div class="snap-pickers" id="snapAppPickers">
        ${snapPicker({key:'categories',name:snapAppInput('categories'),label:'Category',placeholder:'Search category…',sections:[['',cats]],emptyText:'No categories loaded.'})}
        ${snapPicker({key:'entities',name:snapAppInput('entities'),label:'Entity',placeholder:'Search entity…',sections:[['',ents.active],['Archived',ents.archived],['Untagged',[[SNAP_NO_ENTITY,'No entity']]]],emptyText:'No entities loaded.'})}
      </div>`;

  const form=`<div class="snap-request snap-request-apps">
      ${activitySection}${appsSection}${pricingSection}
      <div class="snap-request-actions">
        <span class="form-err snap-gate-err" id="snapGateError"></span>
        <button class="btn primary" id="snapGenerate" disabled>${snapshotBusy?'Generating…':'Generate snapshot'}</button>
      </div>
      ${snapFormError?`<div class="form-err">${esc(snapFormError)}</div>`:''}
    </div>`;

  v.innerHTML=head+form+'<div id="snapHistory"></div>';
  renderSnapHistory();
  $('#snapBack').onclick=()=>navigateTo('snapshots');
  $('#snapRefresh').onclick=refreshSnapHistory;
  $('#snapGenerate').onclick=requestSnapshot;
  v.querySelectorAll('[data-snap-quick]').forEach(b=>b.onclick=()=>applySnapCategorySet(SNAP_QUICK_SETS[b.dataset.snapQuick]));
  // Select all / Clear all cover the pricing cards too, while they're shown.
  v.querySelectorAll('[data-snap-app-quick]').forEach(b=>b.onclick=()=>{
    const k=b.dataset.snapAppQuick;
    // Clear all also empties the contract-end dates; blank there already means every app.
    if(k==='none') ['snapFrom','snapTo'].forEach(id=>{ const el=$('#'+id); if(el) el.value=''; });
    applySnapAppSet(k); if(snapIncludePricing||k==='none') applySnapPricingSet(k);
  });
  const pt=$('#snapPricingToggle');
  if(pt) pt.onclick=()=>{
    snapIncludePricing=!snapIncludePricing;
    const box=pt.closest('.snap-pricing'); box.classList.toggle('on',snapIncludePricing);
    pt.setAttribute('aria-checked',String(snapIncludePricing));
    $('#snapPricingBody').hidden=!snapIncludePricing;
    pt.querySelector('.snap-pricing-sub').textContent=`Subscription, Northwind’s contract and the vendor’s public plans for each app${snapIncludePricing?'':' — turn on to filter by them'}`;
    syncSnapDetailCards();   // pricing only applies only while pricing is on
  };
  wireSnapPickers(v);
  // Select all prices ticks every pricing option (public pricing included, folded or not), or clears them.
  v.querySelectorAll('[data-snap-pricing-only]').forEach(b=>b.onclick=()=>{
    snapPricingOnly=b.dataset.snapPricingOnly==='true';
    v.querySelectorAll('[data-snap-pricing-only]').forEach(x=>{ const on=x===b; x.classList.toggle('on',on); x.setAttribute('aria-pressed',String(on)); });
    $('#snapPricingOnlyNote').innerHTML=snapPricingOnly?'Each app&rsquo;s name, vendor and subscription model, then its pricing. App details are left out.':'Every app detail column, then the pricing columns.';
    syncSnapDetailCards();
  });
  const prAll=$('#snapPricingAll');
  if(prAll) prAll.onchange=()=>applySnapPricingSet(prAll.checked?'all':'none');
  // All apps clears the core groups; Core apps ticks every one. Unticking either just flips to the
  // other, and unticking the last core group falls back to All apps.
  const coreAll=$('#snapCoreAll'),coreOnly=$('#snapCoreOnly');
  // Category/Entity picks made before Core apps come back when it's turned off again.
  let pickersBefore=null;
  const pickerBoxes=()=>[...document.querySelectorAll('#snapAppPickers input[type=checkbox]')];
  const setCore=on=>{
    const wasCore=checkedValues(snapAppInput('core')).length>0;
    if(on&&!wasCore) pickersBefore=new Set(pickerBoxes().filter(cb=>cb.checked).map(cb=>cb.name+'\n'+cb.value));
    document.querySelectorAll(`input[name="${snapAppInput('core')}"]`).forEach(cb=>{cb.checked=on;});
    if(!on&&wasCore&&pickersBefore){ pickerBoxes().forEach(cb=>{cb.checked=pickersBefore.has(cb.name+'\n'+cb.value);}); pickersBefore=null; }
    updateSnapGate();
  };
  if(coreAll){ coreAll.onchange=()=>setCore(!coreAll.checked); coreOnly.onchange=()=>setCore(coreOnly.checked); }
  // A card's heading selects every main option in that card (not the aside ones under their own
  // heading), or clears them if they're all already on.
  v.querySelectorAll('[data-snap-card-toggle]').forEach(b=>b.onclick=()=>{
    const boxes=[...b.closest('.snap-lcard').querySelectorAll('input[type=checkbox][name]')].filter(cb=>!cb.closest('[data-snap-aside]'));
    const on=!boxes.every(cb=>cb.checked);
    boxes.forEach(cb=>{cb.checked=on;});
    updateSnapGate();
  });
  if(snapshotBusy) setSnapFormLocked(true);
  v.querySelectorAll('input[name="snap_cat"],input[name^="snap_app_"],input[name^="snap_pr_"]').forEach(cb=>cb.addEventListener('change',updateSnapGate));
  v.querySelectorAll('[data-snap-date-quick]').forEach(b=>b.onclick=()=>{
    const kind=b.dataset.snapDateQuick;
    if(kind==='allTime'){ $('#snapFrom').value=''; $('#snapTo').value=''; snapDateMode='allTime'; }
    else if(kind==='today'){ const t=new Date().toISOString().slice(0,10); $('#snapFrom').value=t; $('#snapTo').value=t; snapDateMode='range'; }
    updateSnapGate();
  });
  ['snapFrom','snapTo'].forEach(id=>$('#'+id)?.addEventListener('input',()=>{ snapDateMode='range'; updateSnapGate(); }));
  // A date field's Backspace only clears the focused month/day/year part, so with the month already
  // blank it seems to do nothing. Backspace or Delete clears the whole date instead.
  ['snapFrom','snapTo'].forEach(id=>$('#'+id)?.addEventListener('keydown',e=>{
    if(e.key!=='Backspace'&&e.key!=='Delete') return;
    e.preventDefault(); e.target.value=''; updateSnapGate();
  }));
  // A redraw (Refresh) keeps Include pricing / Pricing only, so put their
  // effect back on the fresh cards too; the picks themselves start blank again.
  snapDetailsBefore=null;
  const fmt=$('#snapFormat'); if(fmt){ fmt.value=snapFormatChoice; fmt.onchange=()=>{ snapFormatChoice=fmt.value; }; }
  syncSnapDetailCards();
}

// The export history table, drawn into #snapHistory on its own so it can be refreshed (another
// admin's new export, a row expanded, a delete) without rebuilding the request form above it —
// which would throw away whatever filters are currently picked.
function renderSnapHistory(){
  const v=$('#snapHistory'); if(!v||!snapKind) return;
  const kind=snapKind;
  const history=SNAPSHOTS.filter(s=>snapKindOf(s)===kind);
  const html=snapshotError
    ? `<div class="empty" style="padding:48px 20px"><h2>Couldn&rsquo;t load snapshots</h2><p>${esc(snapshotError)}</p></div>`
    : !history.length
    ? `<div class="empty" style="padding:48px 20px">No ${esc(SNAP_KINDS[kind].title.toLowerCase())} snapshots requested yet.</div>`
    : `<h3 class="snap-history-title">Export history</h3><div class="snap-table" role="table">
        <div class="snap-row snap-head" role="row"><span>Requested</span><span>By</span><span>Format</span><span>Rows</span><span>Filters</span><span></span></div>
        ${history.map(s=>{const filt=snapFilterSummary(s);return `<div class="snap-row${snapExpandedId===s.id?' open':''}" role="row" data-snap-id="${esc(s.id)}">
          <span>${esc(snapWhen(s.requestedAt))}</span>
          <span>${esc((s.requestedBy&&(s.requestedBy.name||s.requestedBy.email))||'—')}</span>
          <span>${esc((s.format||'').toUpperCase())}</span>
          <span>${esc(snapRowCount(s))}</span>
          <span class="snap-filters" title="${esc(filt.title)}">${esc(filt.text)}</span>
          <span class="snap-row-actions"><button class="btn ghost snap-dl-btn${SNAP_DOWNLOADING.has(s.id)?' loading':''}" data-snap-download="${esc(s.id)}" data-snap-file="${esc(s.filename||'')}"${SNAP_DOWNLOADING.has(s.id)?' disabled aria-busy="true"':''}>${snapDownloadButtonInner(s.id)}</button><button class="btn danger snap-dl-btn snap-del-btn" data-snap-delete="${esc(s.id)}" data-snap-file="${esc(s.filename||'')}"${SNAP_DELETING.has(s.id)?' disabled aria-busy="true"':''}>${snapDeleteButtonInner(s.id)}</button></span>
          ${snapExpandedId===s.id?`<div class="snap-detail">
            ${snapKindOf(s)==='actions'?`<div class="snap-badges">${snapBadges(s.counts)}</div>`:''}
            ${snapKindOf(s)==='apps'?`<div class="snap-badges">${snapAppBadges(s.appCounts)}</div>`:''}
            <p>${esc(s.summary||'')}</p>
          </div>`:''}
        </div>`;}).join('')}
      </div>`;

  v.innerHTML=html;
  v.querySelectorAll('.snap-row:not(.snap-head)').forEach(row=>row.addEventListener('click',e=>{
    if(e.target.closest('[data-snap-download],[data-snap-badge-filter],[data-snap-app-badge]')) return;
    const id=row.dataset.snapId; snapExpandedId=snapExpandedId===id?null:id; renderSnapHistory();
  }));
  // A badge in a past snapshot's breakdown (see snapBadges()/snapAppBadges()) jumps the form
  // above to that same filter, so "what generated the '1 other' count" is one click away from
  // "show me just that".
  const badgeJump=(sel,apply)=>v.querySelectorAll(sel).forEach(b=>{
    const go=e=>{ e.stopPropagation(); if(snapshotBusy) return; apply(b); $('.snap-request')?.scrollIntoView({behavior:'smooth',block:'start'}); };
    b.addEventListener('click',go);
    b.addEventListener('keydown',e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); go(e); } });
  });
  badgeJump('[data-snap-badge-filter]',b=>applySnapCategorySet(SNAP_QUICK_SETS[b.dataset.snapBadgeFilter]));
  badgeJump('[data-snap-app-badge]',b=>applySnapAppSet(b.dataset.snapAppBadge));
  v.querySelectorAll('[data-snap-download]').forEach(b=>b.onclick=e=>{
    e.stopPropagation(); downloadSnapshot(b.dataset.snapDownload,b.dataset.snapFile);
  });
  v.querySelectorAll('[data-snap-delete]').forEach(b=>b.onclick=e=>{
    e.stopPropagation(); deleteSnapshot(b.dataset.snapDelete,b.dataset.snapFile);
  });
  // Delete re-renders too; keep it off while a snapshot generates, matching setSnapFormLocked().
  if(snapshotBusy) v.querySelectorAll('[data-snap-delete]').forEach(b=>{b.disabled=true;});
  // A row still deleting keeps its fade-out if the history redraws mid-animation.
  SNAP_DELETING.forEach(id=>{ const r=v.querySelector(`.snap-row[data-snap-id="${CSS.escape(id)}"]`); if(r) r.classList.add('snap-row-busy'); });
}

// Re-fetch the list and redraw only the history. Every admin shares the same bucket, so this is
// how exports made by someone else since this page was opened show up.
async function refreshSnapHistory(){
  const btn=$('#snapRefresh'); if(btn) btn.disabled=true;
  await loadSnapshots();
  renderSnapHistory();
  if(btn&&!snapshotBusy) btn.disabled=false;
}

