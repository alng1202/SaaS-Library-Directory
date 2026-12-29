// Pending apps get their own admin page: they are requests, not catalog apps, so they are listed on
// their own rather than above or beside the directory.
function renderPendingAdmin(){
  const v=$('#pendingView'); if(!v||!isAdminView()) return;
  countEl.textContent='';
  const pending=pendingVsaqImports();
  v.innerHTML=`
    <div class="view-head"><div>
      <button class="btn ghost back-link" id="pendBack">&larr; Back to dashboard</button>
      <h2>Pending apps</h2>
      <div class="sub">${pending.length} pending</div>
    </div></div>
    ${pending.length
      ? `<div class="req-list">${pending.map(r=>requestRowHtml(r,{decision:true})).join('')}</div>`
      : `<div class="empty" style="padding:20px">Nothing pending.</div>`}`;
  $('#pendBack').onclick=()=>navigateTo('dashboard');
  v.querySelectorAll('[data-req-id]').forEach(row=>{
    const r=findRequest(row.dataset.reqKind,row.dataset.reqId);
    // Decided but not yet added: back into Add app, where "Change decision" is the way out.
    row.onclick=()=>r&&r.status!=='Pending'?openAddForm({fromRequest:r}):openRequestDetail(r);
  });
}

