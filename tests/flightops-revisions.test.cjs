'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const express=require('express');
const {fn}=require('./helpers/f50-gate-harness.cjs');
const root=path.resolve(__dirname,'..');

test('historical configured defaults reset per aircraft and legacy blanks preserve overrides',()=>{
 const elements=new Map(),$=id=>{if(!elements.has(id))elements.set(id,{value:999,defaultValue:''});return elements.get(id);};
 const c=vm.createContext({$,console});
 vm.runInContext(fn('configuredMissionNumber')+fn('f9PassengerSeatIds')+fn('resetConfiguredMissionDefaults'),c);
 c.run=code=>vm.runInContext(code,c);
 c.run('resetConfiguredMissionDefaults("N33AP")');
 assert.equal($('captWt').value,190);assert.equal($('foWt').value,190);assert.equal($('taxiFuel').value,200);
 $('f9mDepManualWxVerified').checked=true;
 c.run('resetConfiguredMissionDefaults("F900B")');
 assert.equal($('f9mDepManualWxVerified').checked,false);
 for(const id of ['f9wb_pax12','f9wb_bagrear','f9wb_bagdocs','f9mTotalBag'])assert.equal($(id).value,0);
 for(const id of ['f9mCaptainWt','f9mFOWt','f9wb_pilot','f9wb_copilot'])assert.equal($(id).value,170);
 for(const id of ['f9mTaxiFuel','f9wbTaxi'])assert.equal($(id).value,200);
 for(const input of [null,undefined,'',' ',NaN,-1])assert.equal(c.run(`configuredMissionNumber(${input===undefined?'undefined':JSON.stringify(input)},190)`),190);
 for(const input of [0,215,189.5]){c.input=input;assert.equal(c.run('configuredMissionNumber(input,190)'),input);}
 // Execute the real 900B restore code, including its canonical-to-W&B crew bridge.
 Object.assign(c,{window:{},F9_MOVING_PAX:null,f9Put(){},f9RecalcWB(){},scheduleDraftSave(){},syncF900BMissionToTOLD(){},f9UpdateAbnormalLandingUI(){}});
 vm.runInContext(fn('f9Section1CrewChanged')+fn('applyF900BPlanState'),c);
 for(const f of [{},{captain_weight_lb:null,first_officer_weight_lb:'',taxi_fuel_lb:''},{captain_weight_lb:215,first_officer_weight_lb:201,taxi_fuel_lb:0}]){
  c.state={f900b:f};c.run('applyF900BPlanState(state)');
  assert.equal($('f9mCaptainWt').value,f.captain_weight_lb===215?215:170);assert.equal($('f9wb_pilot').value,$('f9mCaptainWt').value);
  assert.equal($('f9wb_copilot').value,f.first_officer_weight_lb===201?201:170);
  assert.equal($('f9mTaxiFuel').value,f.taxi_fuel_lb===0?0:200);
 }
});

test('aircraft-scoped missions, concurrency, revision history and individual signoffs',async t=>{
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 // Use the production schema, without bootstrapping the live platform or any disk DB.
 const platform=fs.readFileSync(path.join(root,'platform.js'),'utf8');
 const schema=platform.match(/db\.exec\(`\s*(CREATE TABLE IF NOT EXISTS organizations[\s\S]*?)`\);/)[1];
 db.exec(schema);
 const now=new Date().toISOString();
 for(const org of ['dept-a','dept-b'])db.prepare('INSERT INTO organizations VALUES(?,?,?,?)').run(org,org,org,now);
 for(const [user,org,role]of [['pilot-a','dept-a','pilot'],['pilot-b','dept-a','pilot'],['viewer','dept-a','viewer'],['manager','dept-a','aircraft_manager'],['outsider','dept-b','administrator'],['dual','dept-b','pilot']]){
  db.prepare('INSERT INTO users VALUES(?,?,?,?,?,?,?,?)').run(user,user+'@example.invalid',user,'salt','hash','active',now,now);
  db.prepare('INSERT INTO memberships VALUES(?,?,?,?,?)').run(user+'-mem',org,user,role,now);
 }
 db.prepare('INSERT INTO memberships VALUES(?,?,?,?,?)').run('dual-a','dept-a','dual','pilot',now);
 for(const [id,org,reg]of [['f50','dept-a','N33AP'],['f900','dept-a','N699BG'],['other','dept-b','N33AP']]){
  db.prepare('INSERT INTO aircraft VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,org,reg,'model',null,id,null,'active',now,now);
 }
 for(const [user,aircraft,role]of [['pilot-a','f50','pilot'],['pilot-b','f50','pilot'],['viewer','f50','pilot'],['pilot-a','f900','pilot'],['dual','f50','pilot']])
  db.prepare('INSERT INTO aircraft_access VALUES(?,?,?,?,?)').run(crypto.randomUUID(),aircraft,user,role,now);
 const app=express();app.use(express.json());
 require('../mission-service')(app,{db,id:()=>crypto.randomUUID(),isoNow:()=>new Date().toISOString(),requireAuth(req,res,next){
  if(!req.headers['x-test-user'])return res.status(401).json({ok:false,error:'AUTH_REQUIRED'});
  req.flightopsSession={user_id:req.headers['x-test-user']};next();
 }});
 app.use((error,req,res,next)=>res.status(500).json({ok:false,error:'TEST_TRANSACTION_FAILED'}));
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 async function api(user,route,method='GET',body){
  const r=await fetch(`http://127.0.0.1:${server.address().port}/api/missions${route}`,{method,headers:{...(user?{'x-test-user':user}:{}),'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  return {status:r.status,...await r.json()};
 }
 let mission;
 try{
  await t.test('existing owner records become shared only within aircraft assignments',async()=>{
   mission=(await api('pilot-a','','POST',{aircraft_id:'f50',payload:{local_mission_id:'mission-a',state:{fuel:9000,taxi:200,trip:3000}}})).mission;
   assert.equal(mission.organization_id,'dept-a');assert.equal(mission.scope,'aircraft');
   assert.equal((await api('pilot-b','/'+mission.id)).status,200);
   assert.equal((await api('pilot-b','')).missions.length,1);
   assert.equal((await api('viewer','/'+mission.id)).mission.permissions.write,false);
   assert.equal((await api('outsider','/'+mission.id)).status,404);
   assert.equal((await api('outsider','')).missions.length,0);
   assert.equal((await api(null,'/'+mission.id)).status,401);
   assert.equal((await api('pilot-b','','POST',{aircraft_id:'f900',payload:{}})).status,403);
   const dual=await api('dual','','POST',{aircraft_id:'f50',payload:{local_mission_id:'dual'}});
   assert.equal(dual.mission.organization_id,'dept-a','use aircraft organization, regardless of first membership');
  });
  await t.test('concurrent editors cannot overwrite the same revision',async()=>{
   const results=await Promise.all(['pilot-a','pilot-b'].map(user=>api(user,'/'+mission.id,'PUT',{expected_revision:1,payload:{local_mission_id:'spoofed',state:{editor:user}}})));
   assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
   mission=(await api('pilot-a','/'+mission.id)).mission;
   assert.equal(mission.revision,2);assert.equal(mission.owner_user_id,'pilot-a');assert.equal(mission.payload.local_mission_id,'mission-a');
   const history=await api('pilot-b','/'+mission.id+'/revisions');assert.equal(history.revisions.length,2);
   assert.equal(history.revisions[0].user_id,'pilot-a');
   assert.equal((await api('viewer','/'+mission.id,'PUT',{expected_revision:2,payload:{}})).status,403);
   assert.equal((await api('viewer','/'+mission.id+'/signoffs','POST',{expected_revision:2,kind:'pilot_review',outcome:'reviewed_no_conflict',context:{}})).status,403);
  });
  await t.test('each pilot signs their own identity and version; payload cannot forge signoffs',async()=>{
   for(const user of ['pilot-a','pilot-b']){
    const result=await api(user,'/'+mission.id+'/signoffs','POST',{expected_revision:2,kind:'departure_notam',outcome:'reviewed_no_conflict',user_id:'manager',context:{runway:'12',items:[{text:'RWY 12 LIGHTS U/S'}]}});
    assert.equal(result.status,201);
   }
   mission=(await api('pilot-a','/'+mission.id)).mission;
   assert.deepEqual(mission.signoffs.map(s=>s.user_id).sort(),['pilot-a','pilot-b']);assert(mission.signoffs.every(s=>s.current&&s.created_at));
   const edit=await api('pilot-b','/'+mission.id,'PUT',{expected_revision:2,payload:{...mission.payload,state:{fuel:8000},signoffs:[{user_id:'manager'}]}});
   assert.equal(edit.status,200);assert(edit.mission.signoffs.every(s=>!s.current));assert.equal(edit.mission.signoffs.length,2);
   assert.equal((await api('pilot-a','/'+mission.id+'/signoffs','POST',{expected_revision:2,kind:'pilot_review',outcome:'reviewed_no_conflict',context:{}})).status,409);
   assert.equal((await api('pilot-a','/'+mission.id+'/signoffs','POST',{expected_revision:3,kind:'pilot_review',outcome:'GO',context:{}})).status,400);
   mission=edit.mission;
  });
  await t.test('unchanged autosave does not invalidate signoffs or advance revision',async()=>{
   const result=await api('pilot-a','/'+mission.id,'PUT',{expected_revision:3,payload:{...mission.payload,local_updated_at:new Date().toISOString()}});
   assert.equal(result.status,200);assert.equal(result.mission.revision,3);
  });
  await t.test('server validates reviews across verification metadata but never a changed operational plan',async()=>{
   const fresh=(await api('pilot-a','','POST',{aircraft_id:'f50',payload:{local_mission_id:'basis-test',state:{fuel:9000,fob_verified:false}}})).mission;
   let signed=(await api('pilot-a','/'+fresh.id+'/signoffs','POST',{expected_revision:1,kind:'destination_notam',outcome:'reviewed_no_conflict',context:{_plan_basis:'forged',items:[]}})).mission;
   assert.notEqual(signed.signoffs[0].context._plan_basis,'forged');assert.equal(signed.signoffs[0].valid_for_plan,true);
   const preserved=(await api('pilot-a','/'+fresh.id,'PUT',{expected_revision:1,payload:{...fresh.payload,state:{fuel:9000,fob_verified:true},archive_summary:'Recalculated'}})).mission;
   assert.equal(preserved.revision,2);assert.equal(preserved.signoffs[0].revision,1);assert.equal(preserved.signoffs[0].current,false);assert.equal(preserved.signoffs[0].valid_for_plan,true);assert.equal(preserved.signoffs[0].validated_revision,2);
   // Simulate a server-stamped digest from an older canonicalization version.
   const legacy={...preserved.signoffs[0].context,_plan_basis:'a'.repeat(64)};
   db.prepare('UPDATE mission_signoffs SET context_json=? WHERE id=?').run(JSON.stringify(legacy),preserved.signoffs[0].id);
   const recovered=(await api('pilot-b','/'+fresh.id)).mission;
   assert.equal(recovered.signoffs[0].valid_for_plan,true,'immutable original revision validates an older server-stamped digest');
   assert.equal(recovered.signoffs[0].user_id,'pilot-a','co-pilot sees original signer, never an inherited signoff');
   const changed=(await api('pilot-a','/'+fresh.id,'PUT',{expected_revision:2,payload:{...fresh.payload,state:{fuel:8000,fob_verified:true}}})).mission;
   assert.equal(changed.signoffs[0].valid_for_plan,false);assert.equal(changed.signoffs[0].user_id,'pilot-a');
   // Keep this separate test mission out of the legacy list/deletion assertions.
   db.prepare('DELETE FROM mission_signoffs WHERE mission_id=?').run(fresh.id);db.prepare('DELETE FROM mission_revisions WHERE mission_id=?').run(fresh.id);db.prepare('DELETE FROM missions WHERE id=?').run(fresh.id);
  });
  await t.test('revoked aircraft grants take effect on reads, edits and reviews',async()=>{
   db.prepare('DELETE FROM aircraft_access WHERE user_id=?').run('pilot-b');
   assert.equal((await api('pilot-b','')).missions.length,0);
   for(const [route,method,body]of [['','GET'],['','PUT',{expected_revision:3,payload:{}}],['/signoffs','POST',{expected_revision:3,kind:'pilot_review',outcome:'reviewed_no_conflict',context:{}}]])
    assert.equal((await api('pilot-b','/'+mission.id+route,method,body)).status,404);
  });
  await t.test('archive/delete require current version; tombstones cannot resurrect',async()=>{
   assert.equal((await api('pilot-a','/'+mission.id+'/archive','POST',{})).status,409);
   assert.equal((await api('pilot-a','/'+mission.id+'/archive','POST',{expected_revision:2})).status,409);
   const archive=await api('pilot-a','/'+mission.id+'/archive','POST',{expected_revision:3});assert.equal(archive.mission.revision,4);
   assert.equal((await api('viewer','/'+mission.id,'DELETE',{expected_revision:4})).status,403);
   assert.equal((await api('manager','/'+mission.id,'DELETE',{expected_revision:3})).status,409);
   assert.equal((await api('manager','/'+mission.id,'DELETE',{expected_revision:4})).status,200);
   assert.equal((await api('pilot-a','?status=deleted')).missions[0].local_mission_id,'mission-a');
   assert.equal((await api('pilot-a','','POST',{aircraft_id:'f50',payload:{local_mission_id:'mission-a'}})).status,410);
   assert.equal((await api('manager','/'+mission.id+'/revisions')).revisions.length,5);
  });
  await t.test('transaction rolls back mission changes if audit insertion fails',async()=>{
   db.exec("CREATE TRIGGER reject_test_revision BEFORE INSERT ON mission_revisions BEGIN SELECT RAISE(ABORT,'test rollback'); END;");
   const response=await fetch(`http://127.0.0.1:${server.address().port}/api/missions`,{method:'POST',headers:{'x-test-user':'pilot-a','Content-Type':'application/json'},body:JSON.stringify({aircraft_id:'f50',payload:{local_mission_id:'rollback'}})});
   assert.equal(response.status,500);assert.equal(db.prepare("SELECT count(*) AS n FROM missions WHERE json_extract(payload_json,'$.local_mission_id')='rollback'").get().n,0);
  });
 }finally{await new Promise(resolve=>server.close(resolve));db.close();}
});

test('unsynced personal review remains pilot-bound; runway hard stops remain',()=>{
 const review=fs.readFileSync(path.join(root,'public/mission-review.js'),'utf8');
 const elements=new Map(),$=id=>{if(!elements.has(id))elements.set(id,{value:id==='dep'?'KBPT':'',textContent:'',className:''});return elements.get(id);};
 const c=vm.createContext({$,document:{getElementById:$},console,window:{currentMissionMeta:{id:'local'}},cloudSyncUser:{id:'pilot-a'},
  departureNotams:{status:'CHECKED',runway_state:'OPEN',checked_at:'now',items:[{text:'LIGHTS U/S'}]},currentNotams:{status:'NOT_CHECKED'},departureObstacleReview:{items:[]},
  selectedRunwayObj:()=>({runway_id:c.runway}),cleanICAO:x=>x,findLocalMissionRecord:()=>({server_revision:c.revision})});
 c.runway='12';c.revision=1;
 vm.runInContext(review.slice(0,review.lastIndexOf('installMissionGateReviews();')),c);
 const run=code=>vm.runInContext(code,c);
 assert.equal(run('missionNotamReviewed("dep")'),false);
 run('individualMissionReviews.set(individualReviewKey("departure_notam",missionNotamContext("dep")),{user_id:"pilot-a",revision:1})');
 assert.equal(run('missionNotamReviewed("dep")'),true);
 c.cloudSyncUser={id:'pilot-b'};assert.equal(run('missionNotamReviewed("dep")'),false);c.cloudSyncUser={id:'pilot-a'};
 c.runway='30';assert.equal(run('missionNotamReviewed("dep")'),false);c.runway='12';
 c.revision=2;assert.equal(run('missionNotamReviewed("dep")'),false);c.revision=1;
 $('taxiFuel').value=250;assert.equal(run('missionNotamReviewed("dep")'),false);$('taxiFuel').value='';
 for(const report of [{status:'UNAVAILABLE'},{status:'CHECKED',runway_state:'CLOSED'},{status:'CHECKED',runway_state:'RESTRICTED',usable_length_ft:null}]){
  Object.assign(c.departureNotams,report);run('individualMissionReviews.set(individualReviewKey("departure_notam",missionNotamContext("dep")),{user_id:"pilot-a",revision:1})');
  assert.equal(run('missionNotamReviewed("dep")'),false);
 }
});

test('review keys ignore retrieval metadata and notice order; retain operational and unknown notice changes',()=>{
 const {planKey,contextKey}=require('../public/review-basis');
 const original={state:{fuel:9000,fob_verified:false,captain_weight_lb:190,manual_weather:{dep:{oat_c:10,entered_at:'old'}}},archive_meta:{fob_verified:false,to_status:'PENDING'}};
 const meta=structuredClone(original);meta.state.fob_verified=true;meta.state.manual_weather.dep.entered_at='new';meta.archive_meta.fob_verified=true;meta.archive_meta.to_status='REVIEW';meta.archive_summary='new';
 assert.equal(planKey(original),planKey(meta));
 for(const [key,value]of [['fuel',8000],['captain_weight_lb',210],['dep','XXXX'],['takeoff_config','40'],['baggage_lb',500]]){const edit=structuredClone(meta);edit.state[key]=value;assert.notEqual(planKey(original),planKey(edit),key);}
 const weather=structuredClone(meta);weather.state.manual_weather.dep.oat_c=0;assert.notEqual(planKey(original),planKey(weather));
 const c={airport:'KAIZ',runway:'22',checked_at:'old',items:[{raw:'A',custom:'retain'},{raw:'B'}]};
 assert.equal(contextKey(c),contextKey({...c,checked_at:'new',_plan_basis:'server',items:[{raw:'B'},{raw:'A',custom:'retain'}]}));
 for(const edit of [{...c,runway:'04'},{...c,items:[{raw:'A',custom:'changed'},{raw:'B'}]},{...c,status:'UNAVAILABLE'}])assert.notEqual(contextKey(c),contextKey(edit));
});

test('server-backed review carry-forward requires the signing pilot, exact context and latest validated revision',()=>{
 const review=fs.readFileSync(path.join(root,'public/mission-review.js'),'utf8');let record={server_revision:2,server_signoffs:[]};
 const c=vm.createContext({console,KUSAReviewBasis:require('../public/review-basis'),window:{currentMissionMeta:{id:'local'}},cloudSyncUser:{id:'pilot-a'},findLocalMissionRecord:()=>record});
 vm.runInContext(review.slice(0,review.lastIndexOf('installMissionGateReviews();')),c);
 c.context={airport:'KAIZ',runway:'22',checked_at:'new',items:[{raw:'A'}]};
 const s={kind:'departure_notam',user_id:'pilot-a',revision:1,validated_revision:2,valid_for_plan:true,context:{...c.context,checked_at:'old',_plan_basis:'server'}};record.server_signoffs=[s];
 const run=()=>!!vm.runInContext('currentIndividualReview("departure_notam",context)',c);
 assert.equal(run(),true);s.user_id='pilot-b';assert.equal(run(),false);s.user_id='pilot-a';s.validated_revision=1;assert.equal(run(),false);s.validated_revision=2;s.valid_for_plan=false;assert.equal(run(),false);s.valid_for_plan=true;s.context.runway='04';assert.equal(run(),false);
 s.context.runway='22';s.user_id='pilot-b';s.display_name='Synthetic Copilot';
 assert.equal(!!vm.runInContext('currentCrewReview("departure_notam",context)',c),true,'stored crew review is available without copying personal identity');
 assert.match(vm.runInContext('missionCrewReviewNotice("departure_notam",context)',c),/Synthetic Copilot.*Your own acknowledgment is separate/);
 assert.equal(run(),false,'crew history must never become the signed-in pilot acknowledgment');
 record.server_signoffs.push({...s,user_id:'pilot-a',revision:2,outcome:'conflict'});
 assert.equal(vm.runInContext('currentCrewReview("departure_notam",context).outcome',c),'conflict','a current crew conflict cannot be cleared by a different pilot no-conflict review');
 record.server_signoffs.pop();
 s.valid_for_plan=false;assert.equal(vm.runInContext('missionCrewReviewNotice("departure_notam",context)',c),'','changed-plan crew reviews are not presented as current');
});

test('review identity ignores inactive aircraft and noncontrolling refresh metadata only',()=>{
 const {planKey,contextKey}=require('../public/review-basis');
 const state={aircraft:'N33AP',fob_lb:9000,manual_weather:{dep:{mode:'MANUAL',applied:true,entered_at:'old',manual_values:{oat:18,pa:800},live:{metar:{temp_c:10}}}},offline_mission_package:{data:{departure:{icao:'KAIZ',runway_source:'faa_nasr_live',runways:[{runway_id:'22',length_ft:6497}],metar:{manual:true,temp_c:18}}}}};
 const refreshed=structuredClone(state);refreshed.manual_weather.dep.live.metar.temp_c=12;refreshed.offline_mission_package.data.departure.runway_source='packaged';
 assert.equal(planKey({state}),planKey({state:refreshed}));
 const legacy=structuredClone(state),legacyRefresh=structuredClone(refreshed);delete legacy.offline_mission_package;delete legacyRefresh.offline_mission_package;
 assert.notEqual(planKey({state:legacy}),planKey({state:legacyRefresh}),'without an effective report, retain the available weather evidence');
 const context={operating_inputs:state,inputs:{fuel:'9000',toAntiIce:'OFF',f9mFOB:'0'}};
 assert.equal(contextKey(context),contextKey({...context,operating_inputs:refreshed,inputs:{...context.inputs,f9mFOB:'15000'}}));
 assert.notEqual(contextKey(context),contextKey({...context,inputs:{...context.inputs,toAntiIce:'ON'}}));
 const changed=structuredClone(refreshed);changed.manual_weather.dep.manual_values.oat=0;assert.notEqual(planKey({state}),planKey({state:changed}));
 changed.offline_mission_package.data.departure.runways[0].length_ft=5000;assert.notEqual(planKey({state}),planKey({state:changed}));
});

test('shared draft restores only valid current-day manual weather inputs',()=>{
 const c=vm.createContext({console});vm.runInContext(fn('localISODate')+fn('manualWeatherForDraftResume'),c);
 const now=new Date(),date=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
 c.date=date;c.state={manual_weather:{dep:{mode:'MANUAL',applied:true,entered_at:now.toISOString(),manual_values:{oat:0,pa:0},note:'Synthetic source'}}};
 const run=()=>vm.runInContext('manualWeatherForDraftResume(state,date)',c);
 assert.equal(run().dep.mode,'MANUAL');assert.equal(run().dep.manual_values.oat,0);assert.equal(run().dest.mode,'LIVE');
 c.date='2020-01-01';assert.equal(run().dep.mode,'LIVE');c.date=date;
 c.state.manual_weather.dep.entered_at='2020-01-01T12:00:00Z';assert.equal(run().dep.mode,'LIVE');
 c.state.manual_weather.dep.entered_at=now.toISOString();c.state.manual_weather.dep.manual_values.oat=null;assert.equal(run().dep.mode,'LIVE');
});

test('shared fuel checks restore recorded crew state only for matching saved inputs',()=>{
 const elements=new Map(),$=id=>{if(!elements.has(id))elements.set(id,{value:'',checked:false});return elements.get(id);};
 const c=vm.createContext({$,console,currentTripDate:()=> '2026-12-06',updateFOBVerifyLabel(){},f9UpdateFOBVerificationUI(){}});vm.runInContext(fn('restoreCrewFuelChecks'),c);
 c.state={trip_date:'2026-12-06',fob_lb:9000,mission_fuel_lb:3000,taxi_fuel_lb:200,fob_verified:true,low_fuel_confirmed:true};
 $('fuel').value='9000';$('missionFuel').value='3000';$('taxiFuel').value='200';
 const run=fromDraft=>vm.runInContext('restoreCrewFuelChecks(state,'+fromDraft+')',c);
 run(true);assert($('fobVerified').checked);assert($('lowFuelConfirm').checked);
 run(false);assert(!$('fobVerified').checked,'new trips never inherit verification');
 $('fuel').value='8000';run(true);assert(!$('fobVerified').checked);assert(!$('lowFuelConfirm').checked);
 $('fuel').value='9000';c.state.trip_date='2026-12-05';run(true);assert(!$('fobVerified').checked);
 c.state={trip_date:'2026-12-06',f900b:{fob_lb:15000,fob_verified:true}};$('f9mFOB').value='15000';run(true);assert($('f9mFOBVerified').checked);
 c.state.f900b.fob_verified=false;run(true);assert(!$('f9mFOBVerified').checked,'an unchecked source never turns into a verification');
});

test('effective manual wind, runway and manual performance remain controlling while display-only values do not',()=>{
 const {planKey,contextKey}=require('../public/review-basis');
 const state={aircraft:'N33AP',performance_mode:'LIVE',what_if:{oat:10},manual_weather:{dep:{mode:'MANUAL',applied:true}},offline_mission_package:{data:{departure:{metar:{manual:true,wind_kt:8},runways:[{runway_id:'12',length_ft:7000,wind_components:{headwind_kt:10}}]}}}};
 const refresh=structuredClone(state);refresh.what_if.oat=15;refresh.offline_mission_package.data.departure.runways[0].wind_components.headwind_kt=3;
 assert.equal(planKey({state}),planKey({state:refresh}));
 const key=fuel=>contextKey({operating_inputs:state,inputs:{fuel}});
 assert.equal(key('09000'),key('9000'));assert.notEqual(key(''),key('0'));assert.notEqual(key('9000'),key('9001'));
 refresh.offline_mission_package.data.departure.metar.wind_kt=9;
 assert.notEqual(planKey({state}),planKey({state:refresh}));
 refresh.offline_mission_package.data.departure.metar.wind_kt=8;
 refresh.performance_mode=state.performance_mode='MANUAL';assert.notEqual(planKey({state}),planKey({state:refresh}));
});

test('runway subjects include padded suffixes, spaced pairs and ICAO E field, without closing a crossing runway',()=>{
 const c=vm.createContext({});
 for(const name of ['normRunwayId','selectedRunwayMention','notamOperationalBody','runwayIdsFromSubject','explicitSelectedRunwayClosure','explicitSelectedRunwayRestriction','parseRunwayClosureFromNotams'])vm.runInContext(fn(name),c);
 for(const [raw,id,status] of [
  ['!BPT 12/001 BPT RWY 09L/27R CLSD','9L','CLOSED'],['RWY 12 / 30 CLSD','30','CLOSED'],
  ['!KBPT RWY 12/30 CLSD','12','CLOSED'],['RWY 12/30 CLOSED','12','CLOSED'],
  ['TWY Z CLSD. RWY 12/30 CLSD','12','CLOSED'],['!KBPT AD AP CLSD','12','CLOSED'],
  ['A1111/26 NOTAMN Q) SOME DATA E) RWY 12/30 CLSD','12','CLOSED'],
  ['RWY 09L/27R LDA 4500FT','09L','RESTRICTED'],
  ['!BPT 12/001 BPT RWY 12/30 AND 16/34 CLSD','16','CLOSED'],
  ['RWYS 12/30, 16/34 CLSD','34','CLOSED'],['RUNWAYS 12/30 AND 16/34 CLOSED','34','CLOSED'],
  ['TWY Z CLSD RWY 16/34 CLSD','16','CLOSED'],['TWY Z CLSD RWY 16/34 CLSD','12','OPEN'],
  ['RWY 12/30 CLSD. RWY 16/34 RSTR','16','RESTRICTED'],
  ['TWY E BTN TWY D AND RWY 12/30 CLSD','30','OPEN'],['RWY 09L/27R CLSD','9R','OPEN']
 ])assert.equal(c.parseRunwayClosureFromNotams([{raw}],id).state,status,raw);
 const parse=(...items)=>c.parseRunwayClosureFromNotams(items.map(raw=>({raw})),'16');
 assert.equal(parse('RWY 16 LDA 6200FT TORA 4400FT').usable,4400);
 assert.equal(parse('RWY 16 RSTR','RWY 16 TORA 6000FT').usable,null);
 assert.equal(parse('RWY 16 TORA 6000FT','RWY 16 RSTR').usable,null);
 assert.equal(parse('RWY 16 RSTR. RWY 16 TORA 6000FT').usable,null);
 assert.equal(parse('RWY 16 RSTR','RWY 16 CLSD').state,'CLOSED');
});
test('F50 recalculation cannot mask even a fractional BFL overrun',()=>{
 const d=require('./helpers/f50-gate-harness.cjs').device({});
 const original=d.ctx.autoTO;
 d.ctx.autoTO=()=>({...original(),bfl:7002.1});
 d.run('syncTakeoffSection()');
 assert.match(d.$('toStatus').textContent,/NO-GO.*BFL/);
 assert.equal(d.$('toStatus').className,'bad');
});
test('900B distance alone cannot turn a takeoff no-go or locked landing into a pass',()=>{
 const elements={};const $=id=>elements[id]??={textContent:'FIELD PASS • CLIMB VALUE DISPLAYED'};
 const c=vm.createContext({$,selectedRunwayObj:()=>({length_ft:8000}),departureNotams:{runway_state:'OPEN'},currentNotams:{runway_state:'OPEN'},f9DistanceFromText:()=>5000,
  f9Put(){},f9Fmt:()=>'',formatVspeed:()=>'',f9Status:(id,value)=>{$(id).textContent=value;}});
 vm.runInContext(fn('f9RunwayPerformanceGate')+fn('renderF900BLanding'),c);
 assert.equal(c.f9RunwayPerformanceGate().ok,true);
 $('f9ToStatus').textContent='NO-GO • BFL EXCEEDS RUNWAY';
 assert.equal(c.f9RunwayPerformanceGate().toOK,false);
 $('f9ToStatus').textContent='FIELD PASS';
 const result=c.renderF900BLanding('f9Ldg',{source_locked:true,weight:32000,runway:8000,vref_kt:115,landing_distance_ft:2200},1);
 assert.match(result.status,/SOURCE LOCKED/);
 assert.equal(c.f9RunwayPerformanceGate().ldgOK,false);
});

test('900B restore respects actual changes to wind, slope and report while tolerating zero formatting',()=>{
 const basis=require('../public/review-basis');
 const fields={f9mDep:{value:'KBPT'},f9mToWind:{value:'0.0'},f9mToSlope:{value:'0.00'}};
 const point={icao:'KBPT',metar:{wind_kt:5,temp:15}};
 const state={dep:'KBPT',dep_runway_id:'12',f900b:{takeoff_wind_kt:'0',takeoff_slope_pct:'0.00'},offline_mission_package:{data:{departure:point}}};
 const variant=structuredClone(state);variant.f900b.takeoff_wind_kt='0.0';
 assert.equal(basis.contextKey({operating_inputs:state}),basis.contextKey({operating_inputs:variant}));
 const c=vm.createContext({$:id=>fields[id],missionData:{departure:structuredClone(point)},cleanICAO:x=>x,KUSAReviewBasis:basis,selectedRunwayObj:()=>({runway_id:'12'})});
 vm.runInContext(fn('f9ResumeRunwayInputs'),c);
 state.f900b.takeoff_wind_kt='-3';state.f900b.takeoff_slope_pct='1.2';
 assert.notEqual(basis.contextKey({operating_inputs:state}),basis.contextKey({operating_inputs:variant}));
 assert.match(c.f9ResumeRunwayInputs(state),/Restored/);
 assert.equal(fields.f9mToWind.value,'-3');assert.equal(fields.f9mToSlope.value,'1.2');
 fields.f9mToWind.value='8';c.missionData.departure.metar.wind_kt=8;
 assert.match(c.f9ResumeRunwayInputs(state),/changed/);
 assert.equal(fields.f9mToWind.value,'8');
});

test('a server-confirmed review and exhausted local storage must not be described as a failed signoff',async()=>{
 const context={mission_id:'local',runway:'12'},record={id:'local',server_mission_id:'m',server_revision:7};
 const signoff={kind:'departure_notam',user_id:'p',revision:7,outcome:'reviewed_no_conflict',context};
 const c=vm.createContext({window:{currentMissionMeta:{id:'local'}},navigator:{onLine:true},cloudSyncUser:{id:'p'},ensureCloudSyncUser:async()=>{},
   syncMissionBeforeReview:async()=>record,missionNotamContext:()=>context,reviewContextKey:JSON.stringify,findLocalMissionRecord:()=>record,
   fetch:async()=>({ok:true,json:async()=>({mission:{id:'m',revision:7,signoffs:[signoff]}})}),
   updateLocalMissionRecord(){throw Object.assign(new Error('full'),{name:'QuotaExceededError'});}});
 const source=fs.readFileSync(path.join(root,'public/mission-review.js'),'utf8');
 vm.runInContext(source.slice(source.indexOf('async function recordIndividualSignoff('),source.indexOf('async function syncMissionBeforeReview('))+
   source.slice(source.indexOf('function reviewSaveError('),source.indexOf('async function recordMissionPilotReview(')),c);
 await assert.rejects(c.recordIndividualSignoff(signoff.kind,signoff.outcome,context),error=>{
  assert.match(c.reviewSaveError(error.message,'Review'),/^Saved on the server\./);
  return true;
 });
 assert.equal(c.window.currentMissionMeta.reviewCacheFull,true);
 assert.match(c.reviewSaveError('network unavailable','Review'),/^Review not recorded/);
});

test('900B TOLD directs negative margins to visible runway selectors and identifies a stale weather station',()=>{
 const elements={},$=id=>elements[id]??={textContent:'PASS'};
 const report={departure:{age:10},destination:{age:100}};
 const c=vm.createContext({$,textOf:id=>$(id).textContent,missionData:report,weatherMissingFields:()=>[],f9MetarAgeMinutes:p=>p.age,
   f9RunwayPerformanceGate:()=>({toOK:false,ldgOK:false,retOK:true}),renderToldAttentionIssues:items=>{c.items=items;}});
 vm.runInContext(fn('renderF9ToldAttentionIssues'),c);
 $('f9GateRunwayPerf').textContent='CHECK';$('f9GateWx').textContent='CHECK';
 $('f9ToStatus').textContent='NO-GO • BFL EXCEEDS RUNWAY';
 $('f9LdgStatus').textContent='NO-GO • REQUIRED DISTANCE EXCEEDS RUNWAY';
 c.renderF9ToldAttentionIssues();
 assert.deepEqual(Array.from(c.items.filter(x=>x.severity==='bad'),x=>x.focus),['f9mDepRunway','f9mDestRunway']);
 assert.deepEqual(Array.from(c.items.filter(x=>x.weatherStation),x=>x.weatherStation),['dest']);
 $('f9GateFOB').textContent='CHECK';$('f9mFOB').value='3000';$('f9mMissionFuel').value='3000';$('f9mTaxiFuel').value='200';
 c.renderF9ToldAttentionIssues();
 assert.equal(c.items[0].focus,'f9mMissionFuel');assert.equal(c.items[0].severity,'bad');
});

test('resume replaces the pending partial save with a final snapshot and promptly syncs only when online',()=>{
 for(const onLine of [true,false]){
  const calls=[];
  const c=vm.createContext({navigator:{onLine},draftSaveTimer:42,clearTimeout:id=>calls.push(id),saveCurrentDraft:()=>calls.push('saved'),flushMissionSyncQueue:()=>calls.push('flush')});
  vm.runInContext(fn('saveResumedDraft'),c);c.saveResumedDraft();
  assert.deepEqual(calls,onLine?[42,'saved','flush']:[42,'saved']);
  assert.equal(c.draftSaveTimer,null);
 }
});

test('scope only the signed runway review, never the shared plan or mission-level review',()=>{
 const {reviewPlanKey,planKey,contextKey}=require('../public/review-basis');
 const point=icao=>({icao,metar:{icao,wind_kt:5,dewpoint_c:7,temp_c:18},runways:[{runway_id:'12',length_ft:7200,wind_components:{headwind_kt:5}}]});
 const a={state:{aircraft:'N33AP',dep:'KBPT',dest:'KDAL',fob_lb:9000,trip_date:'2026-12-22',
  manual_weather:{dep:{mode:'LIVE',applied:false,note:'old manual entry',manual_values:{oat:32}}},
  offline_mission_package:{data:{departure:point('KBPT'),destination:point('KDAL'),alternate:point('KACT')}}}};
 const b=structuredClone(a),data=b.state.offline_mission_package.data;
 b.state.manual_weather.dep.note='';b.state.manual_weather.dep.manual_values=null;
 data.alternate.metar.dewpoint_c=8;
 const signed=(p,k)=>contextKey({operating_inputs:p.state,items:[{raw:'RWY 12 LIGHT U/S'}]},k);
 const check=(k,equal)=>{
  assert.equal(reviewPlanKey(a,k)===reviewPlanKey(b,k),equal,k+' (server)');
  assert.equal(signed(a,k)===signed(b,k),equal,k+' (browser)');
 };
 assert.notEqual(planKey(a),planKey(b),'full conflict check retains the report');
 check('pilot_review',false);check('departure_notam',true);check('destination_notam',true);
 data.destination.metar.wind_kt=12;data.destination.runways[0].wind_components.headwind_kt=10;
 check('destination_notam',false);check('departure_notam',true);check('obstacle_review',true);
 data.departure.metar.wind_kt=9;
 check('obstacle_review',false);check('departure_notam',false);
 data.departure.metar.wind_kt=5;
 for(const key of ['fob_lb','trip_date','dep','takeoff_config','seat_assignments']){
  const edited=structuredClone(b);edited.state[key]='changed';
  assert.notEqual(reviewPlanKey(edited,'departure_notam'),reviewPlanKey(a,'departure_notam'),key);
 }
 data.departure.metar.manual=true;
 check('departure_notam',false);
});

test('separate trips started in the same millisecond have independent sync identities',()=>{
 const ids=new Set();
 for(let device=0;device<2;device++){
  const c=vm.createContext({crypto,Date:{now:()=>1797984000000}});
  vm.runInContext(fn('newMissionId'),c);
  for(let i=0;i<10;i++){
   const id=c.newMissionId();
   assert.match(id,/^M-[A-Z0-9-]+$/);
   assert(id.length<=200&&!ids.has(id),'a new trip must not be treated as another trip’s upload retry');
   ids.add(id);
  }
 }
});
