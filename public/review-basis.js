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
  if(s.performance_mode==='LIVE')delete s.what_if;
  if(s.f900b){
   delete s.f900b.fob_verified;
   for(const key of ['takeoff_wind_kt','takeoff_slope_pct','takeoff_runway_ft','landing_runway_ft']){
    const v=s.f900b[key];if(typeof v==='string'&&v.trim()!==''&&Number.isFinite(Number(v)))s.f900b[key]=Number(v);
   }
  }
  if(s.offline_mission_package){delete s.offline_mission_package.saved_at;const data=s.offline_mission_package.data;if(data)for(const key of ['departure','destination','alternate'])if(data[key])data[key]=reportInputs(data[key]);}
  // live is the weather editor's backing copy. Effective reports already live
  // in offline_mission_package.data; filling this buffer is not a plan change.
  if(s.manual_weather)for(const [which,w] of Object.entries(s.manual_weather)){
    delete w.entered_at;
    const point=s.offline_mission_package?.data?.[which==='dep'?'departure':which==='dest'?'destination':''];
    // These cached projections use the backing live wind. The active wind,
    // runway geometry, slope and manual entries remain part of the comparison.
    if(point?.metar?.manual===true&&w.mode==='MANUAL'&&w.applied===true&&Array.isArray(point.runways))
      for(const r of point.runways)if(r)delete r.wind_components;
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

 // Preserve the complete draft, conflict comparison, and the original signed
 // evidence. Limit only runway and departure obstacle review comparisons.
 function reviewStateInputs(state,kind){
  const s=stateInputs(state);
  const station=kind==='destination_notam'?'destination':
    (kind==='departure_notam'||kind==='obstacle_review')?'departure':null;
  if(!station)return s;
  const data=s.offline_mission_package?.data;
  for(const [which,side] of [['dep','departure'],['dest','destination'],['alt','alternate']]){
   const point=data?.[side],w=s.manual_weather?.[which];
   if(!point?.metar||point.metar.manual||w?.applied||w?.mode==='MANUAL')continue;
   if(w?.mode==='LIVE'&&w.applied===false){delete w.manual_values;delete w.note;}
   // Dewpoint by itself is not an input to these runway or obstacle checks.
   // The full observation stays available in weather and the draft.
   delete point.metar.dewpoint_c;
   if(side===station)continue;
   // Keep station identity, runway geometry and every unknown field. Do not
   // carry a review across manual source changes or missing observations.
   for(const k of ['temp_c','wind_dir','wind_kt','wind_gust_kt','visibility_sm','altimeter_hpa','flight_category','wx','clouds']){
     if(point.metar[k]!=null)point.metar[k]='reported';
   }
   for(const k of ['pressure_altitude_ft','density_altitude_ft','altimeter_inhg'])if(Number.isFinite(point[k]))point[k]='reported';
   if(Array.isArray(point.runways))for(const r of point.runways)if(r?.wind_components)delete r.wind_components;
  }
  return canonical(s);
 }
 function reviewPlanKey(payload,kind){
  const p=clone(payload);
  if(p.state)p.state=reviewStateInputs(p.state,kind);
  return planKey(p);
 }
 function contextInputs(context,kind){
  const c=clone(context);delete c.checked_at;delete c._plan_basis;
  for(const key of ['items','obstacle_items'])if(Array.isArray(c[key]))c[key]=noticeInputs(c[key]);
  if(c.operating_inputs){
    c.operating_inputs=reviewStateInputs(c.operating_inputs,kind);
    // Hidden controls for the other aircraft are device-local, not this plan.
    if(c.inputs){
     const f9=c.operating_inputs.aircraft==='F900B';
     const numeric=['fuel','missionFuel','taxiFuel','captWt','foWt','f9mCaptainWt','f9mFOWt','f9mFOB','f9mTaxiFuel','f9mMissionFuel'];
     c.inputs=Object.fromEntries(Object.entries(c.inputs).filter(([key])=>key.startsWith('f9')===f9)
       .map(([key,v])=>[key,numeric.includes(key)&&typeof v==='string'&&v.trim()!==''&&Number.isFinite(Number(v))?Number(v):v]));
    }
  }
  if(c.departure)c.departure=contextInputs(c.departure);if(c.destination)c.destination=contextInputs(c.destination);
  return canonical(c);
 }
 return {stateInputs,planKey,reviewPlanKey,contextKey:(context,kind)=>JSON.stringify(contextInputs(context,kind))};
});
