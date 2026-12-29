// ---- Theme ----
(function(){
  const root=document.documentElement;
  const MOON='<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.8A9 9 0 1111.2 3 7 7 0 0021 12.8z"/></svg>';
  const SUN='<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4.2"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/></svg>';
  let saved=null; try{saved=localStorage.getItem('appdir-theme-choice');}catch(e){}
  const preference=window.matchMedia&&window.matchMedia('(prefers-color-scheme: light)');
  const reducedMotion=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)');
  const systemTheme=()=>preference&&preference.matches?'light':'dark';
  let intendedTheme=root.getAttribute('data-theme')||systemTheme();
  let transitionTimer=null;
  let activeTransition=null;
  function commit(t){
    root.setAttribute('data-theme',t);
    const b=document.getElementById('theme');if(b)b.innerHTML=t==='light'?SUN+' Light':MOON+' Dark';
  }
  function apply(t,animate=false){
    intendedTheme=t;
    const shouldAnimate=animate&&!(reducedMotion&&reducedMotion.matches);
    if(shouldAnimate&&typeof document.startViewTransition==='function'){
      // A second click should head immediately toward its new theme, not queue behind the first.
      if(activeTransition)activeTransition.skipTransition();
      const transition=document.startViewTransition(()=>commit(t));
      activeTransition=transition;
      transition.finished.catch(()=>{}).finally(()=>{if(activeTransition===transition)activeTransition=null;});
      return;
    }
    if(shouldAnimate){
      clearTimeout(transitionTimer);
      root.classList.remove('theme-changing');
      // Flush once so rapidly toggling twice restarts the wash instead of snapping midway through.
      void root.offsetWidth;
      root.classList.add('theme-changing');
      transitionTimer=setTimeout(()=>root.classList.remove('theme-changing'),500);
    }
    commit(t);
  }
  function choose(t){saved=t;try{localStorage.setItem('appdir-theme-choice',t);}catch(e){}apply(t,true);}
  apply(saved||systemTheme());
  if(preference){
    const followSystem=()=>{if(!saved)apply(systemTheme(),true);};
    if(preference.addEventListener)preference.addEventListener('change',followSystem);
    else if(preference.addListener)preference.addListener(followSystem);
  }
  document.addEventListener('DOMContentLoaded',()=>{const b=document.getElementById('theme');apply(root.getAttribute('data-theme'));if(b)b.onclick=()=>choose(intendedTheme==='light'?'dark':'light');});
})();

