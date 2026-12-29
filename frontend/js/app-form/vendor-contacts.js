// Vendor contacts stay in the app's existing long-text field as one labelled method per line.
// The editor below gives that portable representation a structured UI, while the parser keeps
// legacy bare emails, URLs, phone numbers and custom labels useful without a data migration.
const CONTACT_TYPES=[
  'Email','Phone','Chat','Support website','Service status','Other'
];
function inferContactType(label,value){
  const l=String(label||'').toLowerCase(),v=String(value||'').trim().toLowerCase();
  const emails=v.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/ig)||[];
  if(emails.length) return 'Email';
  if(/chat/.test(l)) return 'Chat';
  if(/status/.test(l)||/^https?:\/\/status\./.test(v)) return 'Service status';
  if(/phone|telephone|\btel\b/.test(l)||/^\+?[\d(][\d\s().+-]{5,}$/.test(v)) return 'Phone';
  if(/^https?:\/\//.test(v)&&/support|help|contact|docs\.|\/hc\//.test(v)) return 'Support website';
  if(/contact|support|help/.test(l)) return 'Support website';
  return 'Other';
}
function parseVendorContacts(raw){
  return String(raw||'').split(/\r?\n/).map(line=>line.trim()).filter(Boolean).map(line=>{
    // Do not mistake the colon in a bare https:// URL for a label separator.
    const labelled=!/^[a-z][a-z0-9+.-]*:\/\//i.test(line)&&!/^mailto:|^tel:/i.test(line)
      ?line.match(/^([^:]+):\s*(.+)$/):null;
    const label=labelled?labelled[1].trim():'';
    const value=(labelled?labelled[2]:line).trim();
    return {type:inferContactType(label,value),value,label};
  });
}
function contactTypeOptions(selected){
  return '<option value="">Choose contact type…</option>'+CONTACT_TYPES.map(type=>
    `<option value="${esc(type)}"${type===selected?' selected':''}>${esc(type)}</option>`).join('');
}
function vendorContactsEditorHtml(prefix){
  return `<div class="vendor-contacts-editor" id="${prefix}_vendorcontacts"></div>
    <button type="button" class="btn ghost mini vendor-contact-add" id="${prefix}_contact_add">&#43; Add another contact</button>
    <div class="field-note">Choose one contact type and enter one value per row.</div>`;
}
function addVendorContactRow(prefix,contact={}){
  const list=$(`#${prefix}_vendorcontacts`); if(!list) return;
  const row=document.createElement('div');row.className='vendor-contact-row';
  row.innerHTML=`<select class="vendor-contact-type" aria-label="Vendor contact type">${contactTypeOptions(contact.type||'')}</select>
    <input class="vendor-contact-value" type="text" aria-label="Vendor contact information" value="${esc(contact.value||'')}" placeholder="Email, phone number, or URL">
    <button type="button" class="vendor-contact-remove" aria-label="Remove vendor contact" title="Remove contact">&times;</button>`;
  row.querySelector('.vendor-contact-remove').onclick=()=>{
    row.remove();
    if(!list.children.length) addVendorContactRow(prefix);
  };
  list.appendChild(row);
}
function setVendorContacts(prefix,raw,{onlyIfEmpty=false}={}){
  const list=$(`#${prefix}_vendorcontacts`);if(!list) return false;
  if(onlyIfEmpty&&[...list.querySelectorAll('.vendor-contact-value')].some(input=>input.value.trim())) return false;
  const contacts=parseVendorContacts(raw);
  list.innerHTML='';(contacts.length?contacts:[{}]).forEach(contact=>addVendorContactRow(prefix,contact));
  return !!contacts.length;
}
function wireVendorContacts(prefix,raw=''){
  setVendorContacts(prefix,raw);
  const add=$(`#${prefix}_contact_add`);if(add) add.onclick=()=>addVendorContactRow(prefix);
}
function vendorContactsValue(prefix){
  const rows=[...document.querySelectorAll(`#${prefix}_vendorcontacts .vendor-contact-row`)];
  return rows.map((row,index)=>{
    const type=row.querySelector('.vendor-contact-type').value;
    const value=row.querySelector('.vendor-contact-value').value.trim();
    if(!value) return '';
    if(!type) throw new Error(`Choose a contact type for vendor contact ${index+1}.`);
    return `${type}: ${value}`;
  }).filter(Boolean).join('\n');
}
function contactValueHtml(value){
  const clean=String(value||'').trim();
  const emailMatches=[...clean.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/ig)];
  if(emailMatches.length){
    let html='',offset=0;
    emailMatches.forEach(match=>{html+=esc(clean.slice(offset,match.index))+`<a href="mailto:${esc(match[0])}">${esc(match[0])}</a>`;offset=match.index+match[0].length;});
    return html+esc(clean.slice(offset));
  }
  if(/^https?:\/\/\S+$/i.test(clean)) return urlLink(clean);
  if(/^\+?[\d(][\d\s().+-]{5,}$/.test(clean)){
    const tel=clean.replace(/[^\d+]/g,'');
    return `<a href="tel:${esc(tel)}">${esc(clean)}</a>`;
  }
  return esc(clean);
}
// Auto-link each stored contact value and always give it its own labelled card.
function vendorContactHtml(v){
  if(!v) return '';
  const contacts=parseVendorContacts(v);
  if(contacts.length) return `<div class="contact-list">${contacts.map(contact=>
    `<div class="contact-method"><span class="contact-method-label">${esc(contact.type)}</span><span class="contact-method-value">${contactValueHtml(contact.value)}</span></div>`
  ).join('')}</div>`;
  return '';
}
// Request managers and account reps are people, not vendor support methods. Keep their compact
// legacy formatter separate so the typed vendor-contact UI cannot turn "Name (email)" into a card.
function contactHtml(v){
  if(!v) return '';
  const nameEmail=v.match(/^(.*)\s\(([^()@\s]+@[^()\s]+)\)\s*$/);
  if(nameEmail) return `${esc(nameEmail[1])} (<a href="mailto:${esc(nameEmail[2])}">${esc(nameEmail[2])}</a>)`;
  if(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())) return `<a href="mailto:${esc(v.trim())}">${esc(v.trim())}</a>`;
  if(/^https?:\/\/\S+$/i.test(v.trim())) return urlLink(v.trim());
  return esc(v);
}

/**
 * Turn the plain-text policy stored in the record into a short timeline. Each section is a heading
 * followed by its explanation, separated from the next section by a blank line. Older free-form
 * values still render safely as prose instead of disappearing or being misinterpreted as HTML.
 */
function reclamationPolicyHtml(value){
  const sections=String(value||'').trim().split(/\n\s*\n/).filter(Boolean);
  if(sections.length<2) return `<p>${esc(String(value||''))}</p>`;
  return `<div class="policy-steps">${sections.map(section=>{
    const lines=section.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
    if(lines.length<2) return `<div class="policy-step"><p>${esc(lines[0]||'')}</p></div>`;
    const title=lines.shift();
    return `<div class="policy-step"><div class="policy-step-title">${esc(title)}</div><p>${esc(lines.join(' '))}</p></div>`;
  }).join('')}</div>`;
}

