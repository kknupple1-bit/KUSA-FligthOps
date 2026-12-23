'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const {fn}=require('./helpers/f50-gate-harness.cjs');
const reviewSource=fs.readFileSync(path.join(__dirname,'../public/mission-review.js'),'utf8');
function elements(){const values=new Map();return id=>{if(!values.has(id))values.set(id,{value:'',textContent:'',innerHTML:'',className:''});return values.get(id);};}

test('review waits for a newer queued save after the earlier in-flight upload',async()=>{
 const record={id:'trip',server_mission_id:'server-trip',server_sync_state:'queued'},queue=[{local_id:'trip',change_id:'new-save'}];let passes=0;
 const c=vm.createContext({window:{currentMissionMeta:{id:'trip'}},navigator:{onLine:true},missionSyncInFlight:Promise.resolve(),saveCurrentDraft(){},getMissionSyncQueue:()=>queue,findLocalMissionRecord:()=>record,
  flushMissionSyncQueue:async()=>{passes++;c.missionSyncInFlight=null;if(passes===2){queue.length=0;record.server_sync_state='synced';}}});
 vm.runInContext(reviewSource.slice(0,reviewSource.lastIndexOf('installMissionGateReviews();')),c);
 const result=await vm.runInContext('syncMissionBeforeReview()',c);assert.equal(result.id,'trip');assert.equal(passes,2);
});

for(const scenario of ['conflict','pending','offline','changed-mission'])test('review save fails safely for '+scenario+' without masking it as another condition',async()=>{
 const record={id:'trip',server_mission_id:'server-trip',server_sync_state:scenario==='conflict'?'conflict':'queued'};let calls=0;
 const c=vm.createContext({window:{currentMissionMeta:{id:'trip'}},navigator:{onLine:scenario!=='offline'},missionSyncInFlight:null,saveCurrentDraft(){},getMissionSyncQueue:()=>[{local_id:'trip',change_id:'one'}],findLocalMissionRecord:()=>record,
  flushMissionSyncQueue:async()=>{calls++;if(scenario==='changed-mission')c.window.currentMissionMeta.id='other';}});
 vm.runInContext(reviewSource.slice(0,reviewSource.lastIndexOf('installMissionGateReviews();')),c);
 const expected={conflict:/revision conflict/,pending:/still waiting to sync/,offline:/Reconnect/,['changed-mission']:/active mission changed/}[scenario];
 await assert.rejects(vm.runInContext('syncMissionBeforeReview()',c),expected);assert.equal(calls,1,'no repeated unchanged upload or automatic conflict override');
});
test('non-impacting notices clear automatically without creating any pilot signoff; exceptions fail closed',()=>{
 const $=elements(),button={hidden:false},note={textContent:''};
 const c=vm.createContext({$,document:{getElementById:$,querySelectorAll:s=>s.includes('-note=')?[note]:[button]},window:{currentMissionMeta:{id:'trip'}},cloudSyncUser:{id:'pilot'},findLocalMissionRecord:()=>({server_revision:1}),cleanICAO:x=>x,selectedRunwayObj:()=>c.runway?{runway_id:c.runway}:null,departureObstacleReview:{items:[]},departureNotams:{},currentNotams:{}});
 c.runway='30';
 const review=fs.readFileSync(path.join(__dirname,'../public/mission-review.js'),'utf8');vm.runInContext(fn('normRunwayId')+'\n'+fn('selectedRunwayMention')+'\n'+review.slice(0,review.lastIndexOf('installMissionGateReviews();')),c);
 const run=s=>vm.runInContext(s,c);
 const cases=[
  [[],true],
  [[{raw:'!BPT 03/114 BPT TWY E BTN RWY 12/30 AND RWY 16/34 CLSD'}],true],
  [[{raw:'!T82 11/019 T82 APRON TERMINAL APN N 200FT CLSD'}],true],
  [[{raw:'A0001/26 NOTAMN Q) SOMETHING A) KBPT E) RWY 16 RWY END ID LGT U/S'}],true],
  [[{raw:'!BPT RWY 30 RWY END ID LGT U/S'}],false],
  [[{raw:'!BPT OBST CRANE 203FT AGL'}],false],
  [[{raw:'!BPT IAP RNAV (GPS) RWY 30 AMDT'}],false],
  [[{raw:'!BPT TWY A WIP ADJ RWY 30'}],false],
  [[{raw:'!BPT TWY Z CLSD RWY 12/30 CLSD'}],false],
  [[{raw:'!BPT TWY Z CLSD. AD AP CLSD'}],false],
  [[{raw:'!BPT RWY 16 CLSD AD CLSD'}],false],
  [[{raw:'!BPT ALL RWYS CLSD'}],false],[[{raw:'!BPT RWY 16 AND 30 CLSD'}],false],
  [[{raw:'!BPT NAV DME NOT MNT'}],false],
  [[{raw:'UNRECOGNIZED NOTICE'}],false],[[{}],false]
 ];
 for(const [items,expected]of cases){c.departureNotams={status:'CHECKED',runway_state:'OPEN',items};assert.equal(run('missionNotamAutomatic("dep")'),expected,JSON.stringify(items));assert.equal(run('missionNotamAssessmentSatisfied("dep")'),expected);assert.equal(run('missionNotamReviewed("dep")'),false);}
 for(const state of ['CLOSED','RESTRICTED']){c.departureNotams={status:'CHECKED',runway_state:state,usable_length_ft:4500,items:[]};assert.equal(run('missionNotamAutomatic("dep")'),false);}
 for(const status of ['UNAVAILABLE','CHECKING','NOT_CHECKED']){c.departureNotams={status,runway_state:'OPEN',items:[]};assert.equal(run('missionNotamAutomatic("dep")'),false);}
 c.departureNotams={status:'CHECKED',runway_state:'OPEN',items:[]};run('syncMissionNotamGate("gate","dep")');assert(button.hidden);assert.match($('gate').textContent,/NO RUNWAY IMPACT/);assert.match(note.textContent,/no separate pilot disposition/);
 c.runway=null;assert.equal(run('missionNotamAutomatic("dep")'),false);run('syncMissionNotamGate("gate","dep")');assert(!button.hidden);
 assert.equal(run('individualMissionReviews.size'),0);
});
test('airport-wide and listed runway closures remain hard stops',()=>{
 const c=vm.createContext({});for(const name of ['normRunwayId','selectedRunwayMention','notamOperationalBody','runwayIdsFromSubject','explicitSelectedRunwayClosure','explicitSelectedRunwayRestriction','parseRunwayClosureFromNotams'])vm.runInContext(fn(name),c);
 for(const text of ['!BPT 11/001 BPT AD CLSD','!BPT 11/001 BPT ALL RWYS CLSD','!BPT 11/001 BPT RWY ALL CLSD','!BPT 11/001 BPT RWY 16 AND 30 CLSD']){c.items=[{text}];assert.equal(vm.runInContext('parseRunwayClosureFromNotams(items,"30").state',c),'CLOSED',text);}
 c.items=[{text:'!BPT 11/001 BPT TWY E BTN TWY D AND RWY 12/30 CLSD'}];assert.equal(vm.runInContext('parseRunwayClosureFromNotams(items,"30").state',c),'OPEN');
});
test('failed or missing-runway assessment erases previous OPEN impact text on both panels',()=>{
 const $=elements(),c=vm.createContext({$,perfIsManual:()=>false,valueOrNull:()=>4000,missionNotamAssessmentSatisfied:()=>false,runwayImpactSummary:()=> 'RWY 14: OPEN',departureNotams:{status:'CHECKED'},currentNotams:{status:'CHECKED'},effectiveDepartureRunwayAssessment:()=>c.a,effectiveLandingRunwayAssessment:()=>c.a});
 vm.runInContext(fn('updateDepartureRunwayAssessment')+'\n'+fn('updateLandingRunwayAssessment'),c);
 c.a={runway:{runway_id:'14'},published:5002,usable:5002,state:'OPEN',source:'PUBLISHED'};
 vm.runInContext('updateDepartureRunwayAssessment();updateLandingRunwayAssessment()',c);assert.match($('notamRunwayImpact').textContent,/OPEN/);
 c.departureNotams.status=c.currentNotams.status='UNAVAILABLE';c.a={runway:null,published:null,usable:null,state:'OPEN',source:'PUBLISHED'};
 vm.runInContext('updateDepartureRunwayAssessment();updateLandingRunwayAssessment()',c);
 for(const name of ['depNotamImpact','notamRunwayImpact']){assert(!$(''+name).textContent.includes('OPEN'));assert.match($(name).textContent,/select a current/);}
 assert.equal($('publishedLda').textContent,'—');assert.equal($('usableLda').textContent,'—');assert.equal($('notamRunwayState').textContent,'NOT EVALUATED');assert.equal($('landingRunwayGate').textContent,'NOT EVALUATED');
});
test('repeated unavailable NOTAM checks do not repeat messages or clear closure hard stops',()=>{
 const $=elements(),c=vm.createContext({$,textOf:id=>$(id).textContent,valueOrNull:()=>4000,currentNotams:{status:'UNAVAILABLE'},effectiveLandingRunwayAssessment:()=>c.a});c.a={state:'OPEN',usable:5002};
 vm.runInContext(fn('applyLandingRunwayGateToStatus'),c);$('landStatus').textContent='PARTIAL AUTO DATA';for(let i=0;i<5;i++)vm.runInContext('applyLandingRunwayGateToStatus()',c);
 assert.equal($('landStatus').textContent,'PARTIAL AUTO DATA • NOTAM VERIFY');c.currentNotams.status='CHECKED';vm.runInContext('applyLandingRunwayGateToStatus()',c);assert.equal($('landStatus').textContent,'PARTIAL AUTO DATA');
 c.a.state='CLOSED';vm.runInContext('applyLandingRunwayGateToStatus()',c);assert.equal($('landStatus').textContent,'NO-GO • SELECTED RUNWAY CLOSED');
});

test('NOTAM gate messages distinguish loaded pilot review from missing retrieval',()=>{
 const $=elements(),c=vm.createContext({$,perfIsManual:()=>false,valueOrNull:()=>4000,missionNotamAssessmentSatisfied:()=>false,runwayImpactSummary:()=>'',departureNotams:{status:'CHECKED'},currentNotams:{status:'CHECKED'},effectiveDepartureRunwayAssessment:()=>c.a,effectiveLandingRunwayAssessment:()=>c.a});
 c.a={runway:{runway_id:'14'},published:8000,usable:8000,state:'OPEN',source:'PUBLISHED'};
 vm.runInContext(fn('updateDepartureRunwayAssessment')+'\n'+fn('updateLandingRunwayAssessment'),c);
 for(const status of ['CHECKED','CHECKING','UNAVAILABLE','NOT_CHECKED']){
  c.departureNotams.status=c.currentNotams.status=status;vm.runInContext('updateDepartureRunwayAssessment();updateLandingRunwayAssessment()',c);
  for(const id of ['takeoffRunwayGateNote','landingRunwayGateNote']){
   const message=$(id).textContent;
   if(status==='CHECKED'){assert.match(message,/notices loaded/);assert.match(message,/I[’']ve reviewed the NOTAMs.*Record my review/);assert(!/unavailable|incomplete|failed/.test(message));}
   if(status==='CHECKING')assert.match(message,/Retrieving/);
   if(status==='UNAVAILABLE')assert.match(message,/retrieval failed/);
   if(status==='NOT_CHECKED')assert.match(message,/not been retrieved/);
  }
 }
 c.a.state='CLOSED';vm.runInContext('updateDepartureRunwayAssessment();updateLandingRunwayAssessment()',c);assert.equal($('takeoffRunwayGate').textContent,'NO-GO');assert.equal($('landingRunwayGate').textContent,'NO-GO');
});
for(const which of ['dep','dest'])test('late '+which+' NOTAM response cannot replace the new airport assessment',async()=>{
 const $=elements(),name=which==='dep'?'refreshDepartureNotams':'refreshNotams';$('dep').value=$('dest').value='T82';let finishOld,started;
 const oldStarted=new Promise(resolve=>{started=resolve;});
 const c=vm.createContext({$,Date,cleanICAO:x=>x,checkNotamConnection:async()=>{},selectedDepartureRunway:()=>({runway_id:'30'}),selectedLandingRunway:()=>({runway_id:'30'}),departureNotams:{},currentNotams:{},departureObstacleReview:{},
  requestAirportNotams:async airport=>airport==='T82'?new Promise(resolve=>{finishOld=resolve;started();}):{items:[],source:'NEW AIRPORT'},parseRunwayClosureFromNotams:()=>({state:'OPEN',usable:null}),runwayImpactSummary:()=>'',escapeNotamText:x=>x,classifyObstacleNotams:()=>[],renderDepartureObstacleReview(){},updateDepartureRunwayAssessment(){},updateLandingRunwayAssessment(){},syncTakeoffSection(){},applyLandingRunwayGateToStatus(){},updateToldCard(){},scheduleDraftSave(){}});
 vm.runInContext(fn(name),c);const old=vm.runInContext(name+'()',c);await oldStarted;$(''+which).value='KBPT';await vm.runInContext(name+'()',c);finishOld({items:[{text:'OLD AIRPORT NOTICE'}],source:'OLD AIRPORT'});await old;
 const report=which==='dep'?c.departureNotams:c.currentNotams;assert.equal(report.source,'NEW AIRPORT');assert.equal(report.items.length,0);
 c.requestAirportNotams=async()=>({ok:true});await vm.runInContext(name+'()',c);assert.equal((which==='dep'?c.departureNotams:c.currentNotams).status,'UNAVAILABLE','a missing notice list must not become an automatic empty-list pass');
});
