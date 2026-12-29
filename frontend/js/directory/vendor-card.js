// ---- Vendor card -----------------------------------------------------------
// "About Adobe", the first row in a vendor's dropdown. Facts come from two places: the imported
// vendor_information row (the server sends end users only the public company facts, admins the
// whole assessment), and the vendor's apps in the directory, which fill in a website or contact
// the vendor row lacks and say what the vendor's apps are.
const VENDOR_ADMIN_SECTIONS=[
  ['Security assessment',[['grade','Grade'],['total_score','Total score'],['risk_threshold','Risk threshold'],['soc2_status','SOC 2'],
    ['tech_score','Tech score'],['crit_vulnerabilities','Critical vulnerabilities'],['security_breach','Past security breach'],
    ['holds_sensitive_data','Holds sensitive data'],['questionnaire','Questionnaire'],['last_updated','Last updated'],
    ['jsm_key','JSM ticket'],['gcs_artifact_url','Assessment files']]],
  ['Vendor contacts',[['vendor_contact_name','Contact'],['vendor_email','Email'],['vendor_phone','Phone'],['vendor_acct_rep','Account rep'],['vendor_owner','Vendor owner']]],
  ['Procurement',[['requestor_full_name','Requested by'],['requestor_email','Requestor email'],['entity','Entity'],['department','Department'],
    ['manager_name','Manager'],['manager_email','Manager email'],['phase_of_procurement','Phase'],['business_purpose','Business purpose'],
    ['data_types_involved','Data types'],['has_integrations','Has integrations'],['integrated_systems','Integrated systems'],
    ['users_needing_access','Users needing access'],['uses_okta','Uses Okta'],['connects_to_ai','Connects to AI'],
    ['connected_ai_platforms','AI platforms'],['license_cost','License cost'],['implementation_cost','Implementation cost'],
    ['support_cost','Support cost'],['source','Source']]]
];
function vendorValHtml(k,v){
  v=String(v);
  if(k==='gcs_artifact_url') return urlLink(v);
  if(/_email$/.test(k)&&/^[^\s@]+@[^\s@]+$/.test(v)) return `<a href="mailto:${esc(v)}">${esc(v)}</a>`;
  if(/_cost$/.test(k)&&!isNaN(+v)) return esc('$'+(+v).toLocaleString());
  if(k==='grade') return `<span class="flag${/pass/i.test(v)?' ok':''}">${esc(v)}</span>`;
  return esc(v);
}
function openVendorModal(fam){
  const v=vendorInfoOf(fam)||{};
  const pov=isAdmin()&&!isAdminView()?APPS.filter(a=>approvalState(a.approved)==='yes'):APPS;
  const apps=pov.filter(a=>a.folder.toLowerCase()===fam.toLowerCase()).sort((x,y)=>(x.name||'').localeCompare(y.name||''));
  const head=apps.find(a=>(a.name||'').trim().toLowerCase()===fam.toLowerCase())||apps[0]||{name:fam};
  const site=v.vendor_website?(/^https?:\/\//i.test(v.vendor_website)?v.vendor_website:'https://'+v.vendor_website):(apps.find(a=>a.vendorUrl)||{}).vendorUrl;
  const contact=(apps.find(a=>a.vendorContact)||{}).vendorContact;
  const cats=[...new Set(apps.map(a=>a.category).filter(Boolean))];
  const inOkta=apps.filter(a=>oktaClass(a.okta)==='yes').length;
  const field=(label,val)=>val?`<div class="field"><div class="k">${label}</div><div class="val">${val}</div></div>`:'';
  const status=v.assessment_status;
  // Vendor contacts stays out of the card: Vendor contact above already covers it.
  const admin=isAdminView()?VENDOR_ADMIN_SECTIONS.filter(([title])=>title!=='Vendor contacts').map(([title,keys])=>{
    const rows=keys.filter(([k])=>v[k]!=null&&v[k]!=='').map(([k,label])=>field(label,vendorValHtml(k,v[k]))).join('');
    return rows?`<h3 class="vendor-sec">${title}</h3>${rows}`:'';
  }).join(''):'';
  const m=$('#modal'); m.className='modal';
  m.innerHTML=`<div class="detail-main"><div class="modal-head">
      <button class="close" id="x">&times;</button>
      <div class="title-line">${iconTileHtml(head)}<h2>${esc(fam)}</h2></div>
    </div>
    <div class="modal-body">
      ${field('About',esc(v.company_mission||''))}
      ${field('Headquarters',esc(v.company_hq||''))}
      ${field('Website',site?urlLink(site):'')}
      ${field('InfoSec assessment',status?`<span class="flag${/approved/i.test(status)?' ok':''}">${esc(status)}</span>`:'')}
      ${field('Single sign-on',esc(v.sso_capability||''))}
      ${field('Vendor contact',contact?vendorContactHtml(contact):'')}
      ${field('Categories',cats.map(c=>`<span class="chip">${esc(c)}</span>`).join(' '))}
      ${field('Added to Okta',apps.length?esc(`${inOkta} of ${apps.length} app${apps.length===1?'':'s'}`):'')}
      ${field(`Apps (${apps.length})`,`<div class="vendor-apps">${apps.map(a=>`<button type="button" class="vendor-app" data-i="${APPS.indexOf(a)}">${iconTileHtml(a)}<span>${esc(a.name)}</span></button>`).join('')}</div>`)}
      ${!Object.keys(v).length?`<div class="callout note" style="margin-top:14px"><p>No vendor information on file for ${esc(fam)} yet.${isAdminView()?' Its name doesn’t match a row in vendor_information.':''}</p></div>`:''}
      ${admin}
    </div>
    ${CONFIG.allowEditing&&isAdminView()&&FOLDER_LIST.some(f=>f.name.toLowerCase()===fam.toLowerCase())?`<div class="modal-foot"><span></span><button class="btn" id="vendorEdit">Edit vendor info</button></div>`:''}</div>`;
  $('#overlay').classList.add('open');document.body.style.overflow='hidden';
  $('#x').onclick=requestCloseModal;
  const ve=$('#vendorEdit'); if(ve) ve.onclick=()=>openVendorEditForm(fam,{after:()=>openVendorModal(fam)});
  m.querySelectorAll('.vendor-app').forEach(b=>b.onclick=()=>openModal(APPS[+b.dataset.i]));
}
// Admin edit form for a vendor's vendor_information row. Only changed fields are sent; the server
// updates the matched row, or adds one named after the vendor when it has none yet.
const VENDOR_EDIT_SECTIONS=[
  ['Company',[['company_mission','About'],['company_hq','Headquarters'],['vendor_website','Website'],['assessment_status','InfoSec assessment'],['sso_capability','Single sign-on']]],
  ...VENDOR_ADMIN_SECTIONS.map(([t,keys])=>[t,keys])
];
const VENDOR_LONG=new Set(['company_mission','business_purpose','crit_vulnerabilities','integrated_systems','data_types_involved']);
const vendorInputType=k=>k==='last_updated'?'date':/_cost$|^total_score$/.test(k)?'number':'text';
function openVendorEditForm(fam,{after}={}){
  const f=FOLDER_LIST.find(x=>x.name.toLowerCase()===fam.toLowerCase()); if(!f) return;
  const v=f.vendor||{};
  const val=k=>v[k]==null?'':String(v[k]);
  const input=(k,label)=>`<label for="vi_${k}">${label}</label>${VENDOR_LONG.has(k)
    ?`<textarea id="vi_${k}" data-vk="${k}">${esc(val(k))}</textarea>`
    :`<input id="vi_${k}" data-vk="${k}" type="${vendorInputType(k)}"${vendorInputType(k)==='number'?' step="any"':''} value="${esc(val(k))}">`}`;
  const m=$('#modal'); m.className='modal';
  m.innerHTML=`<div class="detail-main"><div class="modal-head"><button class="close" id="x">&times;</button><h2>Edit vendor info</h2><div class="v">${esc(fam)}${v.vendor_name&&v.vendor_name!==fam?` &middot; vendor_information row &ldquo;${esc(v.vendor_name)}&rdquo;`:''}</div></div>
    <div class="modal-body"><div class="form-grid">
      ${f.vendor?'':`<div class="callout note" style="margin:0"><p>${esc(fam)} has no vendor_information row yet. Saving adds one.</p></div>`}
      ${VENDOR_EDIT_SECTIONS.map(([title,keys])=>`<div class="form-heading">${title}</div>${keys.map(([k,l])=>input(k,l)).join('')}`).join('')}
      <div class="callout reject" id="vi_err" style="display:none;margin:0"><p></p></div>
    </div></div>
    <div class="modal-foot"><button class="btn ghost" id="vi_cancel">Cancel</button><button class="btn" id="vi_save">Save</button></div></div>`;
  $('#overlay').classList.add('open');document.body.style.overflow='hidden';
  const back=()=>after?after():closeModal();
  $('#x').onclick=()=>{ if(confirmLeave()) back(); };
  $('#vi_cancel').onclick=()=>{ if(confirmLeave()) back(); };
  $('#vi_save').onclick=async()=>{
    const changed={};
    m.querySelectorAll('[data-vk]').forEach(el=>{const k=el.dataset.vk; if(el.value.trim()!==val(k).trim()) changed[k]=el.value;});
    const btn=$('#vi_save'), err=$('#vi_err');
    if(!Object.keys(changed).length){ back(); return; }
    btn.disabled=true; btn.textContent='Saving…'; err.style.display='none';
    try{
      await folderApi('/'+encodeURIComponent(f.id),{method:'PATCH',body:JSON.stringify({vendorInfo:changed})});
      await loadFolders();
      markModalClean(); back();
    }catch(e){
      err.querySelector('p').textContent=`Couldn't save: ${e.message||e}`; err.style.display='';
      btn.disabled=false; btn.textContent='Save';
    }
  };
}
