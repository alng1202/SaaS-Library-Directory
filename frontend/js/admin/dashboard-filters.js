function clearDirectoryFilters(){
  qEl.value='';fOkta.value='';fApproved.value='';fHelpdesk.value='';fEntity.value='';fCategory.value='';
  fAlert.value='';fAlert.classList.remove('on');
}
function dashboardFilterState(){
  if(fAlert.value) return fAlert.value;   // alert values are the dashboard card ids
  if(fApproved.value==='yes') return 'approved';
  if(fApproved.value==='pending') return 'pending';
  if(fApproved.value==='no') return 'not-approved';
  if(fOkta.value==='yes') return 'in-okta';
  if(fOkta.value==='no') return 'not-in-okta';
  return 'all';
}
/**
 * A stat card sets the matching directory filter on the list below it, because the whole point of
 * clicking "Not in Okta — 42" is to see those 42 apps. The panel stays open: the card is a filter
 * over the directory, not a door to somewhere else, and an admin usually wants several of them.
 *
 * Clicking the active card again clears the filter, so a pair of clicks is a there-and-back.
 */
function applyDashboardFilter(kind){
  const wasActive=dashboardFilterState()===kind;   // read before clearing, or every card looks inactive
  clearDirectoryFilters();
  if(!wasActive){
    if(kind==='approved') fApproved.value='yes';
    else if(kind==='not-approved') fApproved.value='no';
    else if(kind==='in-okta') fOkta.value='yes';
    else if(kind==='not-in-okta') fOkta.value='no';
    else if(ALERTS.some(x=>x.id===kind)){buildAlertFilter();fAlert.value=kind;fAlert.classList.add('on');}
  }
  navigateTo('dashboard');
}

