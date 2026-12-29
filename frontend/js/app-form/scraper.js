// ---- Web scraper -------------------------------------------------------------
// Scraping runs SERVER-SIDE in your own /api/scrape endpoint (see api/scrape/ and
// server.js). The browser only ever talks to your endpoint — nothing goes through
// any third party, so it's private. Run it locally with `node server.js` (zero deps,
// Node 18+); production uses the same server on Google Cloud Run.
// Helper: POST a JSON body to an /api endpoint, rejecting with the server's error text on non-2xx.
async function postApi(path, payload){
  const r=await fetch(apiUrl(path),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  if(!r.ok){ let t=''; try{t=(await r.json()).error||'';}catch(e){} const error=new Error(t||(r.status+''));error.status=r.status;throw error; }
  return r.json();
}
async function postApiWithRetry(path,payload,{attempts=2}={}){
  let lastError;
  for(let attempt=0;attempt<attempts;attempt++){
    try{return await postApi(path,payload);}catch(error){
      lastError=error;
      if(![502,503,504].includes(error.status)||attempt===attempts-1) throw error;
      await new Promise(resolve=>setTimeout(resolve,700*(attempt+1)));
    }
  }
  throw lastError;
}
// The site a Generate reads, for "Pulling … from www.example.com": the host only.
// Older apps move: Centriq is now Homer (homer.co). Before a pull, ask the server whether the
// App URL's site has moved, and let the admin choose: read the new domain (and put it in the App
// URL box, saved only with the form), or keep the old one and take whatever errors it gives.
// Resolves to {url,name}: where to pull from, and the new product name to read it under when the
// move is a known rename (a Centriq read of homer.co finds Qualcomm's Centriq chip on Wikipedia).
// One answer per old site for the rest of the visit.
const domainMoveChoice=new Map();
async function urlAfterDomainMove(url,box,urlInput){
  if(!isAdminView()||!url||!box) return {url};
  const host=siteOf(url);
  if(domainMoveChoice.has(host)) return domainMoveChoice.get(host);
  let move;
  try{ move=await getApi('/api/scrape/domain-move?url='+encodeURIComponent(url)); }catch(e){ return {url}; }
  if(!move||!move.moved) return {url};
  const label=move.fromName&&move.toName?`${move.fromName} is now ${move.toName}`:`${move.fromHost} has moved`;
  box.style.display='block';
  box.innerHTML=`<div class="domain-move" role="alert"><div><b>${esc(label)}.</b> This app’s site has moved from <b>${esc(move.fromHost)}</b> to <b>${esc(move.toHost)}</b>.${move.note?' '+esc(move.note):''}</div>
    <div>Pull from the new domain instead? The old domain may give errors or out-of-date details.</div>
    <div class="domain-move-actions"><button type="button" class="btn mini dm-new">Pull from ${esc(move.toHost)}</button>
    <button type="button" class="btn ghost mini dm-old">Keep ${esc(move.fromHost)}</button></div></div>`;
  const pick=await new Promise(done=>{
    box.querySelector('.dm-new').onclick=()=>done('new');
    box.querySelector('.dm-old').onclick=()=>done('old');
  });
  box.style.display='none';box.innerHTML='';
  const choice=pick==='old'?{url}:{url:move.toUrl,name:move.toName};
  domainMoveChoice.set(host,choice);
  if(pick==='new'&&urlInput) urlInput.value=move.toUrl;
  return choice;
}
function siteOf(url){ try{ return new URL(/^https?:\/\//i.test(url)?url:'https://'+url).hostname; }catch(e){ return 'the vendor’s website'; } }
// Grey out and lock the Pricing box while its plans are still being read from the vendor's site,
// with a note saying so; site=null unlocks it. The note sits outside #pe, which is replaced when
// the pricing lands.
function setPricingPulling(site){
  const card=$('#modal .pricing-edit-card'); if(!card) return;
  const pe=$('#pe'); card.querySelector('.pe-pulling-note')?.remove();
  card.classList.toggle('pe-pulling',!!site);
  if(pe){ if(site) pe.setAttribute('inert',''); else pe.removeAttribute('inert'); }
  if(site) card.querySelector('.pc-head')?.insertAdjacentHTML('afterend',`<div class="pe-pulling-note" role="status"><span class="pe-spin" aria-hidden="true"></span><span>Pulling pricing from <b>${esc(site)}</b>…</span></div>`);
}
// Shared by Add and Edit. Generation is scraper-only: it reads the vendor's public site and never
// sends app/request data to an AI model or a third-party description service.
// The details and the pricing are two requests started together, so the description isn't held up
// by a pricing page that takes 5–20 seconds to read in a browser. onPricing(p,error) runs when the
// pricing lands, unless the form has closed or a newer Generate has started since. Both answers go
// into lastGenerated, whichever lands first, so a save can log corrections against them.
let generateRun=0;
async function fetchGeneratedDetails(name,url,btn,onPricing){
  const run=++generateRun,current=()=>run===generateRun&&btn.isConnected;
  let pricing=null;
  fetchScrapedPricing({appUrl:url,name}).then(
    p=>{if(!current()) return;pricing=p;lastGenerated={...lastGenerated,pricing};onPricing(p);},
    e=>{if(current()) onPricing(null,e);});
  const details=await postApiWithRetry(CONFIG.scrapeUrl,{url,name},{attempts:3});
  if(current()) lastGenerated=pricing?{...details,pricing}:details;
  return details;
}
// The Add button preserves any detail an admin already entered; it only fills blanks (except a
// confidently canonical product name and URL).
async function generateDetails(){
  const name=$('#f_name').value.trim(); let url=$('#f_url').value.trim(); const err=$('#f_err'), btn=$('#f_gen');
  if(!name){err.style.display='block';err.textContent='Enter the App Name first.';return;}
  if(!url){err.style.display='block';err.textContent='Enter the App URL first.';return;}
  err.style.display='none'; btn.disabled=true; const old=btn.innerHTML;
  const pull=await urlAfterDomainMove(url,err,$('#f_url'));url=pull.url;
  const site=siteOf(url);
  btn.innerHTML=`<span class="pe-spin" aria-hidden="true"></span>Reading ${esc(site)}…`;
  // The details fill in as soon as they arrive; the Pricing box stays greyed until its own read is done.
  setPricingPulling(site);
  try{
    // Never over the admin's own entries, including plans typed in while the pricing loaded.
    const details=await fetchGeneratedDetails(pull.name||name,url,btn,(p,e)=>{
      setPricingPulling(null);
      if(p&&pricingEditorUntouched()) loadScrapedPricing(p,{},'f');
      else $('#pe_msg').textContent=p?'Your pricing entries were kept.':'Couldn’t read pricing: '+(e.message||e);
    });
    if(!details){err.style.display='block';err.textContent='Couldn’t generate details. Fill them in manually.';return;}
    applyDetails(details,{replaceGeneratedCopy:true});
    showSheetNote(['Review the generated details before saving.']);
    markPrefillDone(2);
  }catch(e){
    err.style.display='block';
    err.textContent='Couldn’t generate details from the website: '+(e.message||e);
  }finally{ btn.disabled=false; btn.innerHTML=old; }
}
// Edit is deliberate regeneration, so the description is replaced rather than treated as a blank.
// The name and URL follow the same conservative canonical-product rule as Add; all other existing
// app metadata remains in the admin's control. Pricing follows on its own and refills the Pricing
// box when it lands — unless the admin has edited the box, or the saved pricing was entered by hand.
async function generateEditDetails(a){
  const name=$('#e_name').value.trim(),err=$('#e_err'),btn=$('#e_gen');let url=$('#e_url').value.trim();
  if(!name){err.style.display='block';err.textContent='Enter the App Name first.';return;}
  if(!url){err.style.display='block';err.textContent='Enter the App URL first.';return;}
  err.style.display='none';btn.disabled=true;const old=btn.innerHTML;
  const pull=await urlAfterDomainMove(url,err,$('#e_url'));url=pull.url;
  const site=siteOf(url);
  btn.innerHTML=`<span class="pe-spin" aria-hidden="true"></span>Reading ${esc(site)}…`;
  const manual=!!(a.pricing&&a.pricing.manual);
  if(manual) $('#pe_msg').textContent='Pricing was entered by hand, so it was kept; use Pull pricing data to replace it.';
  else setPricingPulling(site);
  try{
    // Hand-entered pricing is still read (not shown), so a save that edits it logs what the scraper got.
    const details=await fetchGeneratedDetails(pull.name||name,url,btn,(p,e)=>{
      if(manual) return;
      setPricingPulling(null);
      if(!p) $('#pe_msg').textContent='Couldn’t read pricing: '+(e.message||e);
      else if(!pricingEditorUntouched()) $('#pe_msg').textContent='Your pricing edits were kept.';
      else loadScrapedPricing(p,a,'e');
    });
    if(!details||!details.description){err.style.display='block';err.textContent='Couldn’t regenerate a description. Keep or edit the current one manually.';return;}
    if(details.appName) $('#e_name').value=details.appName;
    if(details.appUrl) $('#e_url').value=details.appUrl;
    if(details.vendorContact) setVendorContacts('e',details.vendorContact,{onlyIfEmpty:true});
    $('#e_desc').value=details.description;
    if(details.homepageDescription) $('#e_homepage').value=details.homepageDescription;
    err.style.display='block';err.textContent='Description regenerated. Review, then save changes.';
  }catch(e){err.style.display='block';err.textContent='Couldn’t regenerate description: '+(e.message||e);}
  finally{btn.disabled=false;btn.innerHTML=old;}
}
