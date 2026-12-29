// Turns a plain text <input> into a type-to-filter combobox over `options`: typing narrows
// a panel of matches, clicking or Enter picks one. Used where a <select> would otherwise
// force scanning hundreds of entries (App) or dozens (Entity).
//
// Only a value from `options` can ever be "committed" — resolve() below is the single place
// that decides what actually got picked, so a half-typed search term can never silently reach
// the server as if it were a real selection.
// onPick fires only when a value is actually chosen from the list, never on keystrokes —
// callers that react to a selection (the new-app pre-check) need "they committed to this",
// not "they typed something that happens to match".
function initCombobox(inputId,options,onPick){
  const input=$(inputId); if(!input) return null;
  input.autocomplete='off';
  const panel=document.createElement('div');
  panel.className='combo-panel'; panel.hidden=true;
  input.insertAdjacentElement('afterend',panel);

  let committed='', lastTyped='', filtered=options, activeIdx=-1;

  // `showAll` is for opening the list (click, ArrowDown): with a value already picked, filtering on
  // it left a one-item list, so the dropdown looked broken and changing apps meant deleting the
  // text by hand. Typing still filters; opening shows everything with the current pick highlighted.
  function renderPanel(showAll){
    const q=showAll===true&&input.value===committed?'':input.value.trim().toLowerCase();
    filtered=q?options.filter(o=>o.toLowerCase().includes(q)):options;
    activeIdx=filtered.length?Math.max(0,filtered.indexOf(committed)):-1;
    panel.innerHTML=filtered.map((o,i)=>`<div class="combo-opt${i===activeIdx?' active':''}" data-i="${i}">${esc(o)}</div>`).join('');
    // An empty absolute-positioned panel used to cover the "Not listed?" action beneath the app
    // field. The click only blurred the input, erased the search and never reached the action.
    panel.hidden=!filtered.length;
    panel.querySelectorAll('[data-i]').forEach(el=>{
      // mousedown (not click) + preventDefault, so selecting a result never fires the
      // input's blur first — blur is what would otherwise close the panel out from under it.
      el.onmousedown=e=>{ e.preventDefault(); pick(filtered[+el.dataset.i]); };
    });
    if(activeIdx>0) panel.children[activeIdx].scrollIntoView({block:'nearest'});
  }
  function pick(v){ committed=v; lastTyped=v; input.value=v; panel.hidden=true; if(onPick) onPick(v); }
  function highlight(delta){
    if(!filtered.length) return;
    activeIdx=(activeIdx+delta+filtered.length)%filtered.length;
    panel.querySelectorAll('[data-i]').forEach((el,i)=>el.classList.toggle('active',i===activeIdx));
    panel.children[activeIdx].scrollIntoView({block:'nearest'});
  }
  // Open on a deliberate act — clicking the field, typing, or ArrowDown — but never on focus
  // alone. Both request forms focus their first combobox on open so you can type straight
  // away, and opening on focus meant every one of them launched with a list of options
  // covering the questions underneath before the person had done anything.
  // Selecting the text on open means typing replaces the current pick instead of appending to it.
  input.addEventListener('click',()=>{ if(panel.hidden){ renderPanel(true); if(input.value===committed) input.select(); } });
  input.addEventListener('input',()=>{lastTyped=input.value;renderPanel();});
  input.addEventListener('keydown',e=>{
    if(e.key==='ArrowDown'){ e.preventDefault(); if(panel.hidden) renderPanel(true); else highlight(1); }
    else if(e.key==='ArrowUp'){ e.preventDefault(); highlight(-1); }
    else if(e.key==='Enter'){ if(!panel.hidden&&filtered[activeIdx]){ e.preventDefault(); pick(filtered[activeIdx]); } }
    else if(e.key==='Escape'){ panel.hidden=true; }
  });
  // A blur not caused by clicking a result (Tab, clicking elsewhere) leaves whatever was
  // typed on screen; snap it back to the last real selection so the field can't be left
  // holding a search term that was never actually chosen.
  input.addEventListener('blur',()=>{ panel.hidden=true; input.value=committed; });

  return {
    setValue(v){ committed=options.find(o=>o.toLowerCase()===String(v||'').toLowerCase())||''; lastTyped=committed; input.value=committed; },
    getValue(){ return committed; },
    // Used only by the two "not listed" checks. Form submissions still use getValue(), so an
    // uncommitted search can never be submitted as an approved app or entity.
    getSearchValue(){ return String(input.value||lastTyped).trim(); }
  };
}
// Fills blanks only, like the spreadsheet pull before it. This step runs SECOND, and what it
// produces is inferred from the public vendor site, while step 1's values were
// recorded by InfoSec. When both have an opinion about a field, the record wins; a generated
// guess quietly overwriting a reviewed fact is the one failure this pair must not have.
function applyDetails(d,{replaceGeneratedCopy=false}={}){
  if(!d) return;
  const fill=(sel,val)=>{ const el=$(sel); if(el&&val&&!el.value.trim()){ el.value=val; return true; } return false; };
  const fillSelect=(sel,val)=>{ const el=$(sel); if(el&&val&&!el.value){ setSelectValue(sel,val); return true; } return false; };
  // Canonical product identity is allowed to replace the seed values: generation requires a name and
  // URL, and its purpose here is to turn "creative cloud" + adobe.com into the official product name
  // and page. The scraper returns these only after a same-vendor product match; otherwise the admin's
  // original values stay untouched.
  if(d.appName && $('#f_name') && $('#f_name').value.trim()!==d.appName) $('#f_name').value=d.appName;
  if(d.appUrl && $('#f_url') && $('#f_url').value.trim()!==d.appUrl) $('#f_url').value=d.appUrl;
  if(replaceGeneratedCopy&&d.vendor) $('#f_vendor').value=d.vendor;
  else fill('#f_vendor',d.vendor);
  fill('#f_vendorurl',d.vendorUrl);
  if(d.vendorContact) setVendorContacts('f',d.vendorContact,{onlyIfEmpty:true});
  // Clicking Generate is an explicit request to create catalog copy. A request's Business Purpose
  // is useful seed text, but it is not a public app description, so replace it after generation.
  if(replaceGeneratedCopy&&d.description) $('#f_desc').value=d.description;
  else fill('#f_desc',d.description);
  if(replaceGeneratedCopy&&d.homepageDescription) $('#f_homepage').value=d.homepageDescription;
  else fill('#f_homepage',d.homepageDescription);
  // The icon thumbnail redraws on the input's own "input" event, which a scripted assignment
  // never fires — so a perfectly good icon sat behind a red "?" until the admin typed in the box.
  if(fill('#f_icon',d.iconUrl)) $('#f_icon').dispatchEvent(new Event('input'));
  fillSelect('#f_sub',d.subscriptionModel);
  fillSelect('#f_cat',d.category);
  syncAddCore();   // a filled-in Category fires no change event, so re-suggest the core group by hand
  syncAddFolder(); // nor does a filled-in Vendor, for the folder

  // The remaining boxes describe our own posture towards the app, not the app itself, so
  // nothing out there can be scraped for them. They still get a starting value, because the
  // honest answer for an entry nobody has processed yet is a real one:
  //   Approved  -> Pending  (no ruling has been made)
  //   Okta      -> No       (it demonstrably has not been added yet)
  // Both are the safe reading: an admin who ignores them publishes an unapproved, un-provisioned
  // app, which is exactly what it is. The inverse defaults would quietly assert a review.
  fillSelect('#f_appr','Pending');
  fillSelect('#f_okta','No');

  // Entity is a genuine business decision, so it is only defaulted to the catch-all when the
  // directory actually offers one — inventing a narrower entity would be a guess about licensing.
  const everyone=activeEntityNames().find(e=>/^all entities$/i.test(e));
  if(everyone && !checkedValues('f_entity').length){
    const box=[...document.querySelectorAll('input[name="f_entity"]')].find(i=>i.value===everyone);
    if(box){ box.checked=true; box.dispatchEvent(new Event('change')); }
  }

  // Last, because it reads the category filled in above. Counts as choosing the category, so a
  // generated AI app lands with approval locked, the same as one filed by hand — and the admin
  // can still untick it before saving.
  syncAddSeatRequirements({applyAiDefaults:true});

  // Admin Notes are intentionally manual. The linked Jira ticket is the source of request context,
  // and generated boilerplate made this private field harder to scan.
}

