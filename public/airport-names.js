'use strict';
// Names confirm the current input only. Late responses can never label a new code.
(()=>{
 const names=new Map(),pending=new Map(),fields=['homeDep','homeDest','homeAlt','dep','dest','alt','f9mDep','f9mDest','f9mAlt','departure','destination','alternate'];
 const code=value=>String(value||'').trim().toUpperCase();
 function output(input){
  let el=document.getElementById(input.id+'AirportName');
  if(!el){el=document.createElement('small');el.id=input.id+'AirportName';el.className='small airport-confirmation';el.style.cssText='display:block;line-height:1.4;overflow-wrap:anywhere;margin-top:5px';el.setAttribute('aria-live','polite');input.after(el);input.setAttribute('aria-describedby',el.id);}
  return el;
 }
 async function lookup(id){
  if(names.has(id))return names.get(id);
  if(!pending.has(id))pending.set(id,(async()=>{
   try{const r=await fetch('/api/airports/'+encodeURIComponent(id),{credentials:'same-origin',cache:'no-store'});const j=await r.json();if(!r.ok||!j.ok||code(j.airport?.ident)!==id)return null;names.set(id,j.airport);return j.airport;}catch{return null;}finally{pending.delete(id);}
  })());
  return pending.get(id);
 }
 async function show(input){
  const id=code(input.value),el=output(input);if(!id){el.textContent='';return;}
  if(!/^[A-Z0-9]{3,4}$/.test(id)){el.textContent='Enter an airport identifier to check its name.';return;}
  el.textContent=names.has(id)?names.get(id).name:'Checking airport name…';
  const airport=await lookup(id);if(code(input.value)!==id)return;
  el.textContent=airport?[airport.name,airport.city,airport.state].filter(Boolean).join(' • '):'Airport name not confirmed. Check the identifier against your flight plan.';
 }
 function refresh(){for(const id of fields){const el=document.getElementById(id);if(el&&el.getClientRects().length)show(el);}}
 function remember(point){const id=code(point?.icao||point?.airport?.ident),a=point?.airport;if(id&&a?.name)names.set(id,{...a,ident:id});refresh();}
 for(const id of fields){const el=document.getElementById(id);if(!el)continue;let timer;output(el);el.addEventListener('input',()=>{clearTimeout(timer);output(el).textContent=el.value?'Airport name not confirmed — checking…':'';timer=setTimeout(()=>show(el),350);});el.addEventListener('change',()=>show(el));}
 window.KUSAAirportNames={refresh,remember};refresh();
})();
