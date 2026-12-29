const FIELDS=[
  ['vendor','Vendor'],['description','Description'],
  ['subscription','Subscription Model'],['category','Category'],['entity','Entity'],
  ['appUrl','App URL'],['vendorUrl','Vendor URL'],['vendorContact','Vendor Contact'],
  ['infosec','Last Reviewed by InfoSec'],['okta','Added to Okta'],['approved','Approved'],
  ['ticket','Jira / Service Desk Ticket'],
  ['requiresManagerApproval','Manager Approval'],
  ['helpdesk','License from Helpdesk'],
  ['reclamationPolicy','License Reclamation Policy'],
  ['iconUrl','Icon URL'],['_id','Record ID'],['adminNotes','Admin Notes']
];

/**
 * Fields the detail view shows only in admin view. Everything here is editable in the admin form, so
 * an admin checking an app now sees the same set they can change — the point of the list is that an
 * END USER doesn't. Card copy, an icon's URL and a record id are plumbing to them, and burying the
 * facts they came for under four rows of it makes the page worse for the people it is built for.
 *
 * `approved` and `adminNotes` were already gated this way; the rest joined them when the detail view
 * stopped omitting them outright.
 */
// `helpdesk` is admin-only until the "Ask Helpdesk" label is released to end users.
const ADMIN_ONLY_FIELDS=new Set(['approved','adminNotes','iconUrl','_id','helpdesk']);

function sel(v){ return v && typeof v==='object' ? (v.name||'') : (v||''); }  // single-select can be string or {name}
const multi=v=>Array.isArray(v)?v.map(x=>sel(x)).filter(Boolean):[];          // multi-select arrives as an array
function oktaClass(v){return (sel(v)||'').toLowerCase().startsWith('yes')?'yes':'no';}
function esc(s){return (s||'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));}
/**
 * A link to an externally-supplied URL. esc() stops an attacker breaking out of the href
 * attribute but says nothing about the *scheme*, so `javascript:…` in a stored field would
 * otherwise become a working script link for every viewer. Allowlist http/https here rather than
 * at each call site — two of the four call sites already tested for it and two had been missed.
 * Anything else renders as plain text, so a bad value is visible instead of clickable.
 */
function safeHref(u){ return /^https?:\/\//i.test(String(u||'').trim()) ? String(u).trim() : null; }
function urlLink(u){
  const href=safeHref(u);
  return href ? `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(href)}</a>` : esc(u);
}

