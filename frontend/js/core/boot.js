// ---- "Requests" dropdown ---------------------------------------------------
(function(){
  const btn=$('#requestBtn'), menu=$('#requestMenu');
  const items=[...menu.querySelectorAll('[role="menuitem"]')];
  const close=(returnFocus=false)=>{menu.hidden=true;btn.setAttribute('aria-expanded','false');if(returnFocus)btn.focus();};
  const open=(focusFirst=false)=>{menu.hidden=false;btn.setAttribute('aria-expanded','true');if(focusFirst)items[0].focus();};
  btn.onclick=e=>{e.stopPropagation();menu.hidden?open():close();};
  btn.onkeydown=e=>{if(e.key==='ArrowDown'){e.preventDefault();open(true);}};
  menu.onkeydown=e=>{
    if(!['ArrowDown','ArrowUp'].includes(e.key))return;
    e.preventDefault();
    const at=Math.max(0,items.indexOf(document.activeElement));
    items[(at+(e.key==='ArrowDown'?1:-1)+items.length)%items.length].focus();
  };
  $('#menuNewApp').onclick=()=>{close();openNewAppPrecheck();};
  // Always shown: the form is in this app and needs no configuration to reach, so there is nothing
  // that could make this entry point go nowhere and nothing to hide it for.
  $('#menuLicense').onclick=()=>{close();openLicenseForm();};
  // Dismiss on an outside click or Escape, the way a menu is expected to behave.
  document.addEventListener('click',e=>{if(!menu.hidden&&!$('#requestMenuWrap').contains(e.target))close();});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!menu.hidden)close(true);});
})();
$('#myRequestsBtn').onclick=()=>navigateTo('my-requests');
$('#manageToggle').onclick=()=>{
  const open=$('#manageLinks').hidden;
  try{ localStorage.setItem('appdir-manage-open',open?'1':'0'); }catch(e){}
  syncManageGroup(routeName(),open);
};
document.querySelectorAll('[data-nav-route]').forEach(button=>{
  button.onclick=()=>{
    navigateTo(button.dataset.navRoute);
  };
});

buildFilters();
updateDirLabel();
// Boot: resolve who's logged in (and their role) first, then load data.
(async()=>{
  await refreshMe();   // resolve identity + group role, then load the directory (or show access-denied)
})();
