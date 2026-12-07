(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.KUSAReviewBasis=api;})(typeof globalThis==='object'?globalThis:this,function(){
 'use strict';
 const clone=value=>JSON.parse(JSON.stringify(value||{}));
 function canonical(value){return Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;}
 function reportInputs(point){
  if(!point)return null;const p=clone(point);delete p.taf;delete p.runway_source;
  if(p.metar)for(const key of ['raw','rawOb','raw_text','obs_time','obsTime','reportTime','time'])delete p.metar[key];
  return p;
 }
 function stateInputs(state){
  const s=clone(state);for(const key of ['fob_verified','low_fuel_confirmed','departure_notam_state','destination_notam_state'])delete s[key];
  if(s.f900b)delete s.f900b.fob_verified;
  if(s.offline_mission_package){delete s.offline_mission_package.saved_at;const data=s.offline_mission_package.data;if(data)for(const key of ['departure','destination','alternate'])if(data[key])data[key]=reportInputs(data[key]);}
  // live is the weather editor's backing copy. Effective reports already live
  // in offline_mission_package.data; filling this buffer is not a plan change.
  if(s.manual_weather)for(const [which,w] of Object.entries(s.manual_weather)){
    delete w.entered_at;
    const point=s.offline_mission_package?.data?.[which==='dep'?'departure':which==='dest'?'destination':''];
    if(point)delete w.live;
    else if(w.live?.metar)for(const key of ['raw','rawOb','raw_text','obs_time','obsTime','reportTime','time'])delete w.live.metar[key];
  }
  return canonical(s);
 }
 function planKey(payload){
  const p=clone(payload);delete p.local_updated_at;delete p.archive_summary;
  if(p.archive_meta)for(const key of ['fob_verified','to_status','ldg_status','notam_status'])delete p.archive_meta[key];
  if(p.state)p.state=stateInputs(p.state);return JSON.stringify(canonical(p));
 }
 function noticeInputs(items){return (items||[]).map(item=>{const result=clone(item);delete result.checked_at;delete result.retrieved_at;return canonical(result);}).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));}

 function contextInputs(context){
  const c=clone(context);delete c.checked_at;delete c._plan_basis;
  for(const key of ['items','obstacle_items'])if(Array.isArray(c[key]))c[key]=noticeInputs(c[key]);
  if(c.operating_inputs){
    c.operating_inputs=stateInputs(c.operating_inputs);
    // Hidden controls for the other aircraft are device-local, not this plan.
    if(c.inputs){const f9=c.operating_inputs.aircraft==='F900B';c.inputs=Object.fromEntries(Object.entries(c.inputs).filter(([key])=>key.startsWith('f9')===f9));}
  }
  if(c.departure)c.departure=contextInputs(c.departure);if(c.destination)c.destination=contextInputs(c.destination);
  return canonical(c);
 }
 return {stateInputs,planKey,contextKey:context=>JSON.stringify(contextInputs(context))};
});
