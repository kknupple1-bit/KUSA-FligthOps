'use strict';
// Run the complete shipped browser scripts against a disposable authenticated server.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),net=require('node:net');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{setTimeout:delay}=require('node:timers/promises');
const assert=require('node:assert/strict'),{webkit}=require('playwright');
const root=path.resolve(__dirname,'..');
(async()=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'flightops-browser-'));
 const reservation=net.createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');const port=reservation.address().port;await new Promise(resolve=>reservation.close(resolve));
 const base=`http://127.0.0.1:${port}`,email='browser@flightops.invalid',password=crypto.randomBytes(24).toString('hex');
 const child=spawn(process.execPath,['server.js'],{cwd:root,env:{PATH:process.env.PATH,NODE_ENV:'test',PORT:String(port),FLIGHTOPS_AUTH_REQUIRED:'true',FLIGHTOPS_DB_PATH:path.join(temp,'test.sqlite'),FLIGHTOPS_ADMIN_EMAIL:email,FLIGHTOPS_ADMIN_PASSWORD:password},stdio:'ignore'});
 let browser;
 try{
  let ready=false;for(let i=0;i<100;i++){try{ready=(await fetch(base+'/api/health')).ok;}catch{}if(ready)break;await delay(100);}assert(ready);
  const login=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0].split('=');
  browser=await webkit.launch({headless:true});
  const context=await browser.newContext({viewport:{width:834,height:1194},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  await context.addCookies([{name:cookie[0],value:cookie[1],url:base}]);
  let failDepartureNotams=false,notices=[],noticeTime=new Date().toISOString(),missingKaizTemperature=false,holdUpload=false,releaseUpload,uploadStarted,signoffPosts=0,holdSignoff=false,releaseSignoff,signoffStarted;
  let heldUpload=new Promise(resolve=>{releaseUpload=resolve;});
  const heldSignoff=new Promise(resolve=>{releaseSignoff=resolve;});
  const airport=icao=>({icao,airport:{ident:icao,name:'Synthetic test airport',elevation_ft:0},pressure_altitude_ft:0,density_altitude_ft:0,temperature_c:15,oat_c:15,altimeter_inhg:29.92,
    metar:{raw:`${icao} 151200Z 00000KT 10SM CLR 15/10 A2992`,temp:15,altim:1013.25,wdir:0,wspd:0},taf:{raw:''},
    runways:[{runway_id:'12/30',length_ft:10000,width_ft:150,heading:120,le_ident:'12',he_ident:'30',le_heading_degT:120,he_heading_degT:300,surface:'ASPH',wind_components:{headwind_kt:0,tailwind_kt:0,crosswind_kt:0}}]});
  const mockOperations=async route=>{
   const u=new URL(route.request().url());if(u.origin!==base)return route.abort();
   const json=body=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
   if(u.pathname.endsWith('/signoffs')&&route.request().method()==='POST'){signoffPosts++;if(holdSignoff){holdSignoff=false;signoffStarted?.();await heldSignoff;}}
   if(holdUpload&&u.pathname.startsWith('/api/missions/')&&route.request().method()==='PUT'){holdUpload=false;uploadStarted?.();await heldUpload;return route.continue();}
   if(u.pathname.startsWith('/api/airports/')){const ident=u.pathname.split('/').at(-1);return json({ok:true,airport:{ident,name:ident==='KAIZ'?'Lee C Fine Memorial':ident==='KHII'?'Lake Havasu City Airport':'Synthetic '+ident}});}
   if(u.pathname==='/api/mission'){
    const point=code=>{const p=airport(code);if(code==='T82'){p.airport.elevation_ft=1695;p.pressure_altitude_ft=1695;p.runways=[{...p.runways[0],runway_id:'14/32',length_ft:5002,heading:140,le_ident:'14',he_ident:'32',le_heading_degT:140,he_heading_degT:320}];}if(code==='KAIZ'){p.airport.name='Lee C Fine Memorial';p.airport.elevation_ft=869;p.pressure_altitude_ft=816;p.runways=[{...p.runways[0],runway_id:'04/22',length_ft:6497,heading:40,le_ident:'04',he_ident:'22',le_heading_degT:40,he_heading_degT:220}];if(missingKaizTemperature){delete p.metar.temp;delete p.temperature_c;delete p.oat_c;p.density_altitude_ft=null;p.metar.raw='METAR KAIZ 030556Z AUTO 17008KT 10SM CLR A2997 RMK AO2';}}if(code==='KHII'){p.airport.name='Lake Havasu City Airport';p.runways=[{...p.runways[0],runway_id:'14/32',length_ft:8000,heading:140,le_ident:'14',he_ident:'32',le_heading_degT:140,he_heading_degT:320}];}return p;};
    return json({ok:true,departure:point(u.searchParams.get('dep')),destination:point(u.searchParams.get('dest')),alternate:null});
   }
   if(u.pathname==='/api/notams'&&u.searchParams.get('icao')==='KAIZ'&&failDepartureNotams)return route.fulfill({status:502,contentType:'text/html',body:'Temporary gateway failure'});
   if(u.pathname==='/api/notams')return json({ok:true,source:'SYNTHETIC TEST',items:notices,checked_at:noticeTime});
   if(u.pathname.startsWith('/api/notams/'))return json({ok:true,connected:true,configured:true,authenticated:true,status:'ONLINE',source:'SYNTHETIC TEST'});
   return route.continue();
  };
  await context.route('**/*',mockOperations);
  const page=await context.newPage(),errors=[],dialogs=[];page.on('pageerror',e=>{errors.push(e.message);console.error('BROWSER ERROR',page.url(),e.stack);});page.on('dialog',async d=>{dialogs.push(d.message());await d.accept();});
  await page.goto(base);await page.waitForFunction(()=>typeof startNewTrip==='function'&&typeof missionNotamReviewed==='function');
  await page.waitForFunction(()=>typeof cloudSyncUser!=='undefined'&&cloudSyncUser?.id);
  assert.deepEqual(errors,[],'complete application startup');
  async function dateEntryChecks(id){
   const original=await page.evaluate(()=>({date:currentTripDate(),number:currentTripNumber()}));
   const proposed=new Date(original.date+'T12:00:00Z');proposed.setUTCDate(proposed.getUTCDate()+1);const next=proposed.toISOString().slice(0,10);
   await page.locator('#'+id).fill('');await page.locator('#'+id).press('Tab');
   assert.equal(dialogs.length,0,'partial date never opens an alert');
   assert.equal(await page.evaluate(()=>currentTripDate()),original.date,'editing does not change applied trip date');
   assert.match(await page.evaluate(async()=>{try{await syncMissionBeforeReview();return '';}catch(e){return e.message;}}),/Your trip date has an unsaved edit/);
   await page.evaluate(()=>refreshMissionReviewDisplays());
   const prefix=id==='activeTripDate'?'f50':'f9';
   await page.evaluate(prefix=>openMissionGateReview(prefix,'dep'),prefix);
   const guide=page.locator('#'+prefix+'Review_dep .trip-date-review-help button');
   await guide.click();await page.waitForFunction(id=>document.activeElement?.id===id,id);
   assert.match(await page.locator('#'+id+'Note').innerText(),/pilot reviews are paused/);
   await page.locator('#'+id+'Apply').click();
   assert.match(await page.locator('#'+id+'Note').innerText(),/complete, valid trip date/);
   assert.equal(await page.evaluate(()=>currentTripDate()),original.date,'invalid apply preserves the saved date');
   await page.locator('#'+id).fill(next);await page.locator('#'+id).press('Tab');
   assert.equal(await page.evaluate(()=>currentTripDate()),original.date,'valid editing waits for Apply Date');
   if(id==='activeTripDate'){
    await page.waitForLoadState('networkidle');await page.reload();
    await page.waitForFunction(()=>cloudSyncUser?.id&&window.currentMissionMeta?.id);
    assert.equal(await page.evaluate(()=>currentTripDate()),original.date,'reload retains the applied date');
    assert.equal(await page.locator('#'+id).inputValue(),original.date,'reload discards unapplied date input instead of mislabeling the trip');
    await page.locator('#'+id).fill(next);
   }
   await page.locator('#'+id+'Cancel').click();assert.equal(await page.locator('#'+id).inputValue(),original.date);assert.equal(await page.evaluate(()=>currentTripNumber()),original.number,'Cancel never renumbers');
   await page.locator('#'+id).fill(next);await page.locator('#'+id+'Apply').click();
   assert.equal(await page.evaluate(()=>currentTripDate()),next);const applied=await page.evaluate(()=>currentTripNumber());assert.notEqual(applied,original.number);
   await page.locator('#'+id+'Apply').click();assert.equal(await page.evaluate(()=>currentTripNumber()),applied,'repeated Apply does not allocate another trip number');
   await page.locator('#'+id).fill(original.date);await page.locator('#'+id+'Apply').click();
   assert.equal(await page.evaluate(()=>pendingTripDateChange()),false);assert.equal(dialogs.length,0);
   await page.evaluate(id=>{tripDateEditPending(id);},id);
   assert.equal(await page.evaluate(()=>pendingTripDateChange()),false,'unchanged native date events do not block reviews');
  }
  // Merely visiting passenger count must not move manually assigned seats.
  await page.evaluate(()=>{$('paxRequested').value=2;setPassengerCount();seatAssignments=[null,2,null,null,null,null,1,null,null];$('paxRequested').dispatchEvent(new Event('blur'));});
  assert.deepEqual(await page.evaluate(()=>seatAssignments),[null,2,null,null,null,null,1,null,null]);
  // A previous mission's overrides must never seed a new mission.
  await page.evaluate(()=>{
   $('perfInputMode').value='MANUAL';$('toRunwayCondition').value='WET';$('toConfig').value='SLATS';$('emerReturnBurn').value=2250;
   $('f9mLdgMode').value='HYD1';$('f9mToAI').value='ON';$('f9mReturnBurn').value=1550;
   resetMissionForNewTrip();
  });
  assert.deepEqual(await page.evaluate(()=>['perfInputMode','toRunwayCondition','toConfig','emerReturnBurn','f9mLdgMode','f9mToAI','f9mReturnBurn'].map(id=>$(id).value)),
   ['LIVE','DRY','S20','500','NORMAL','OFF','500']);
  await page.evaluate(()=>{$('homeAircraft').value='F900B';$('homeAircraft').dispatchEvent(new Event('change'));});
  assert.deepEqual(await page.evaluate(()=>[$('homeFOB').max,$('homeMissionFuel').max]),['19165','19165']);
  await page.evaluate(()=>{$('homeAircraft').value='N33AP';$('homeAircraft').dispatchEvent(new Event('change'));});
  assert.deepEqual(await page.evaluate(()=>[$('homeFOB').max,$('homeMissionFuel').max]),['15514','15514']);
  await page.evaluate(()=>{$('captWt').value=230;$('foWt').value=220;$('taxiFuel').value=500;resetMissionForNewTrip();});
  assert.deepEqual(await page.evaluate(()=>['captWt','foWt','taxiFuel'].map(id=>Number($(id).value))),[190,190,200]);
  await page.evaluate(()=>{$('homeAircraft').value='N33AP';$('homeDep').value='KBPT';$('homeDest').value='KDTO';$('homeFOB').value=9000;$('homeMissionFuel').value=3000;startNewTrip();});
  await page.waitForFunction(()=>departureNotams.status==='CHECKED'&&!!selectedRunwayObj('dep'));
  await dateEntryChecks('activeTripDate');
  await page.evaluate(async()=>{saveCurrentDraft();await flushMissionSyncQueue();});
  assert.equal(await page.evaluate(()=>missionNotamReviewed('dep')),false);
  await page.evaluate(()=>acknowledgeMissionNotams('dep'));
  assert.equal(await page.evaluate(()=>missionNotamReviewed('dep')),true,'own authenticated NOTAM acknowledgment clears review');
  assert.equal(dialogs.length,0,dialogs.join('\n'));
  assert.deepEqual(await page.evaluate(()=>({tow:latestCalc.tow,landing:latestCalc.landing,fuel:latestCalc.landingFuel,taxi:Number($('taxiFuel').value)})),{tow:30659.3,landing:27659.3,fuel:5800,taxi:200});
  const signoff=await page.evaluate(()=>findLocalMissionRecord(window.currentMissionMeta.id).server_signoffs.at(-1));
  assert.equal(signoff.kind,'departure_notam');assert.equal(signoff.context.airport,'KBPT');assert(signoff.created_at&&signoff.user_id);
  const signedRevision=await page.evaluate(()=>findLocalMissionRecord(window.currentMissionMeta.id).server_revision);
  await page.evaluate(async()=>{saveCurrentDraft();await flushMissionSyncQueue();});
  assert.equal(await page.evaluate(()=>findLocalMissionRecord(window.currentMissionMeta.id).server_revision),signedRevision,'cache timestamp alone must not advance revision');
  assert.equal(await page.evaluate(()=>missionNotamReviewed('dep')),true,'routine autosave retains acknowledgment');
  notices=[{raw:'!DTO RWY 12 RWY END ID LGT U/S'}];
  await page.evaluate(()=>refreshNotams());
  await page.evaluate(()=>openMissionGateReview('f50','dest'));
  const signoffWaiting=new Promise(resolve=>{signoffStarted=resolve;});holdSignoff=true;
  await page.locator('#f50Review_dest [data-notam-review="dest"]').click();
  await page.locator('#f50Review_dest').getByText('Saving your draft and individual review…',{exact:true}).waitFor();
  assert(await page.locator('#f50Review_dest [data-notam-review="dest"]').isDisabled());
  await signoffWaiting;const pendingPosts=signoffPosts;
  await page.evaluate(()=>acknowledgeMissionNotams('dest'));assert.equal(signoffPosts,pendingPosts,'duplicate activation during save submits no duplicate signoff');
  releaseSignoff();await page.locator('#f50Review_dest').getByText('Review recorded for these mission inputs and notices.',{exact:false}).waitFor();
  assert.equal(await page.evaluate(()=>missionNotamReviewed('dep')&&missionNotamReviewed('dest')),true,'departure and destination reviews coexist on one revision');
  await page.evaluate(()=>openMissionGateReview('f50','dest'));
  assert.equal(await page.locator('#landingRunwayGate').innerText(),'PASS','same panel immediately updates without navigating to TOLD');
  assert.equal(await page.locator('#f50Review_dest [data-notam-review="dest"]').innerText(),'Review recorded ✓');
  assert(await page.locator('#f50Review_dest [data-notam-review="dest"]').isDisabled());
  assert.match(await page.locator('#f50Review_dest [data-notam-review-note="dest"]').innerText(),/Review recorded for these mission inputs and notices/);
  fs.mkdirSync(path.join(root,'../../artifacts/v52640-review'),{recursive:true});await page.locator('#f50Review_dest').screenshot({path:path.join(root,'../../artifacts/v52640-review/same-panel-recorded.jpg')});
  assert.equal(dialogs.length,0,dialogs.join('\n'));
  // Reproduce obstacle review while an earlier upload is in flight and a newer
  // edit is queued. The review must wait for BOTH uploads, not report a conflict.
  notices=[{raw:'!BPT OBST TOWER LGT U/S'}];await page.evaluate(()=>refreshDepartureNotams(true));await page.waitForLoadState('networkidle');
  const startedUpload=new Promise(resolve=>{uploadStarted=resolve;});holdUpload=true;
  await page.evaluate(()=>{$('taxiFuel').value=210;recalculate();saveCurrentDraft();void flushMissionSyncQueue();});
  await startedUpload;
  await page.evaluate(()=>{$('taxiFuel').value=220;recalculate();saveCurrentDraft();});
  const postsBefore=signoffPosts;
  await page.locator('#perfObs').selectOption('true');
  await page.getByText('Saving your draft and obstacle review…',{exact:true}).waitFor();
  assert(await page.locator('#perfObs').isDisabled());assert.equal(signoffPosts,postsBefore,'no review submitted against an unsaved revision');
  releaseUpload();await page.getByText('Obstacle review recorded:',{exact:false}).waitFor();
  assert.equal(await page.locator('#perfObs').inputValue(),'true');
  assert.equal(await page.evaluate(()=>individualObstacleDisposition()),true);
  assert.equal(await page.evaluate(()=>findLocalMissionRecord(window.currentMissionMeta.id).server_sync_state),'synced');
  assert.equal(signoffPosts,postsBefore+1,'one review submitted after the queue drains');
  assert.equal(dialogs.length,0,dialogs.join('\n'));
  await page.evaluate(()=>{$('taxiFuel').value=250;recalculate();});assert.equal(await page.evaluate(()=>missionNotamReviewed('dep')),false,'new fuel plan invalidates review');
  notices=[{text:'!BPT 11/001 BPT RWY 12/30 CLSD'}];noticeTime=new Date().toISOString();
  await page.evaluate(()=>refreshDepartureNotams(true));await page.evaluate(()=>acknowledgeMissionNotams('dep'));
  assert.equal(await page.evaluate(()=>missionNotamReviewed('dep')),false,'acknowledgment cannot clear runway closure');
  assert.equal(await page.evaluate(()=>effectiveDepartureRunwayAssessment().state),'CLOSED');
  await page.evaluate(()=>{recalculate();updateToldCard();});
  for(const id of ['opTakeoffStatus','opEmerStatus']){
   assert.match(await page.locator('#'+id).textContent(),/NO-GO.*CLOSED/);
   assert.equal(await page.locator('#'+id).evaluate(e=>e.classList.contains('bad')),true);
  }
  await page.evaluate(()=>openMissionGateReview('f50','dep'));
  assert.equal(await page.locator('#takeoffRunwayGate').innerText(),'NO-GO');
  assert.match(await page.locator('#f50Review_dep [data-notam-review-note="dep"]').innerText(),/Review recorded.*remains blocking/);
  assert.equal(await page.locator('#f50Review_dep [data-notam-review="dep"]').innerText(),'Review recorded ✓');
  assert.equal(dialogs.length,0,dialogs.join('\n'));
  await page.evaluate(()=>refreshNotams());await page.evaluate(()=>acknowledgeMissionNotams('dest'));await page.evaluate(()=>openMissionGateReview('f50','dest'));
  assert.equal(await page.locator('#landingRunwayGate').innerText(),'NO-GO','a recorded destination review never clears the actual runway closure');
  assert.match(await page.locator('#f50Review_dest [data-notam-review-note="dest"]').innerText(),/Review recorded.*remains blocking/);
  console.log('PASS immediate NOTAM feedback and sync race: Saving, duplicate prevention, recorded status and landing gate in same panel, queued upload drain before obstacle signoff, closure hard stops retained.');
  await page.evaluate(async()=>{
   const record={...draftRecord(),id:newMissionId(),state:{...captureCurrentPlanState(),captain_weight_lb:212,fo_weight_lb:205,taxi_fuel_lb:0}};
   await restoreArchivedFlightPlan(record,0,{fromDraft:true});
  });
  assert.deepEqual(await page.evaluate(()=>['captWt','foWt','taxiFuel'].map(id=>Number($(id).value))),[212,205,0]);
  assert.equal(await page.evaluate(()=>latestCalc.landingFuel),6000);
  await page.evaluate(async()=>{
   const record={...draftRecord(),id:newMissionId(),state:{...captureCurrentPlanState(),captain_weight_lb:null,fo_weight_lb:'',taxi_fuel_lb:null}};
   await restoreArchivedFlightPlan(record,0,{fromDraft:true});
  });
  assert.deepEqual(await page.evaluate(()=>['captWt','foWt','taxiFuel'].map(id=>Number($(id).value))),[190,190,200]);
  await page.evaluate(async()=>{await startF900BTrip('KBPT','KDTO','');});
  await dateEntryChecks('f9mTripDate');
  console.log('PASS date entry on both aircraft: partial/invalid edits stay inline, saved date remains until Apply, Cancel preserves identity, one renumber per applied date, unfinished edit blocks pilot review.');
  assert.deepEqual(await page.evaluate(()=>['f9mCaptainWt','f9mFOWt','f9wb_pilot','f9wb_copilot','f9mTaxiFuel','f9wbTaxi'].map(id=>Number($(id).value))),[170,170,170,170,200,200]);
  await page.evaluate(()=>{applyF900BPlanState({dep:'KBPT',dest:'KDTO',f900b:{fob_lb:9000,mission_fuel_lb:3000,captain_weight_lb:215,first_officer_weight_lb:201,taxi_fuel_lb:0}});});
  assert.deepEqual(await page.evaluate(()=>['f9wb_pilot','f9wb_copilot','f9wbTaxi'].map(id=>Number($(id).value))),[215,201,0]);
  assert.equal(await page.evaluate(()=>window.f900bWBLatest.ldgFuel),6000);
  await page.evaluate(()=>updateToldAirportHeadings());
  assert.match(await page.locator('#f9TakeoffHeading').innerText(),/TAKEOFF \/ KBPT/);
  assert.match(await page.locator('#f9LandingHeading').innerText(),/LANDING \/ KDTO/);
  assert.match(await page.locator('#f9TakeoffHeadingAirportName').innerText(),/Synthetic/);
  assert.match(await page.locator('#f9LandingHeadingAirportName').innerText(),/Synthetic/);
  assert.deepEqual(errors,[],'no uncaught runtime errors in either aircraft');
  await page.evaluate(async()=>{$('f9ManualWxTarget').value='dep';$('f9ManualWxMode').value='MANUAL';f9ManualWeatherModeChanged();$('f9ManualWxOAT').value='0';$('f9ManualWxPA').value='0';await f9ApplyManualWeather();await f9LoadOperationalData(true);});
  assert.equal(await page.evaluate(()=>weatherSourceState('dep').mode),'MANUAL','900B operational refresh retains controlling manual weather');
  assert.equal(await page.evaluate(()=>captureF900BPlanState().manual_weather.dep.manual_values.oat),0,'900B draft captures actual manual values');
  await page.evaluate(()=>restoreF900BFlightPlan(f900bDraftRecord(),{fromDraft:true}));await page.waitForLoadState('networkidle');
  assert.equal(await page.evaluate(()=>weatherSourceState('dep').mode),'MANUAL','900B draft resume restores current-day manual inputs');
  await page.waitForFunction(()=>departureNotams.status!=='CHECKING'&&currentNotams.status!=='CHECKING');await page.waitForLoadState('networkidle');
  // Draft restore schedules fresh NOTAM requests after the first idle event.
  // Let both mock lookups settle across the route debounce before unloading.
  await page.waitForFunction(async()=>{
   const versions=()=>[refreshDepartureNotams.requestVersion,refreshNotams.requestVersion].join('/');
   const checked=()=>departureNotams.status==='CHECKED'&&currentNotams.status==='CHECKED';
   if(!checked())return false;
   const before=versions();await new Promise(resolve=>setTimeout(resolve,600));
   return checked()&&versions()===before;
  },null,{timeout:10000});
  assert.deepEqual(errors,[],'no uncaught errors before F900B reload');
  await page.reload();await page.waitForFunction(()=>cloudSyncUser?.id&&window.currentMissionMeta?.aircraft==='F900B'&&!restoringRefreshContext);await page.waitForLoadState('networkidle');
  assert.equal(await page.evaluate(()=>weatherSourceState('dep').mode),'MANUAL','900B browser reload restores controlling manual weather');
  // Exercise both route directions with representative loading and synthetic weather/notices.
  notices=[];
  for(const trip of [{dep:'KBPT',dest:'T82',fuel:9200,burn:2560,pax:0,bag:150},{dep:'T82',dest:'KBPT',fuel:7000,burn:2500,pax:7,bag:450}]){
   await page.evaluate(trip=>{$('homeAircraft').value='N33AP';$('homeDep').value=trip.dep;$('homeDest').value=trip.dest;$('homeFOB').value=trip.fuel;$('homeMissionFuel').value=trip.burn;$('homeTripDate').value=localISODate(new Date());startNewTrip();},trip);
   await page.waitForFunction(trip=>missionData?.departure?.icao===trip.dep&&missionData?.destination?.icao===trip.dest&&departureNotams.status==='CHECKED'&&currentNotams.status==='CHECKED',trip);
   await page.evaluate(trip=>{$('paxRequested').value=trip.pax;setPassengerCount();setBaggageFromTotal(trip.bag);recalculate();},trip);
   await page.waitForLoadState('networkidle');
   // Wait and capture in the same browser turn. A scheduled refresh may start
   // between two separate protocol calls, even after the previous check passed.
   const ready=await page.waitForFunction(()=>departureNotams.status==='CHECKED'&&currentNotams.status==='CHECKED'&&JSON.stringify({dep:$('dep').value,dest:$('dest').value,bfl:valueOrNull('perfBFL'),lfl:valueOrNull('landFieldLen'),to:$('toStatus').textContent,fuel:latestCalc.landingFuel,autoDep:missionNotamAutomatic('dep'),autoDest:missionNotamAutomatic('dest'),depReport:departureNotams,destReport:currentNotams,signedDep:missionNotamReviewed('dep'),signedDest:missionNotamReviewed('dest'),fob:$('fobVerified').checked}));
   const results=JSON.parse(await ready.jsonValue());await ready.dispose();
   assert.equal(results.dep,trip.dep);assert.equal(results.dest,trip.dest);assert(results.bfl>0&&results.lfl>0,JSON.stringify(results));assert(!/OUT OF RANGE|WEATHER REQUIRED/.test(results.to));assert.equal(results.fuel,trip.fuel-200-trip.burn);
   assert(results.autoDep&&results.autoDest,JSON.stringify(results));assert(!results.signedDep&&!results.signedDest&&!results.fob,'automatic assessment must never fabricate pilot or fuel verification');
  }
  for(const liveClosed of [false,true]){
   notices=liveClosed?[{text:'!T82 11/001 T82 RWY 14/32 CLSD'}]:[];
   await page.evaluate(async liveClosed=>{const record={...draftRecord(),id:newMissionId(),state:{...captureCurrentPlanState(),departure_notam_state:{status:'CHECKED',runway_state:liveClosed?'OPEN':'CLOSED',items:[]}}};await restoreArchivedFlightPlan(record,0,{fromDraft:true});},liveClosed);
   await page.waitForFunction(()=>departureNotams.status==='CHECKED');await delay(450);
   assert.equal(await page.evaluate(()=>departureNotams.runway_state),liveClosed?'CLOSED':'OPEN','a delayed saved summary must never replace the fresh notice assessment');
  }
  notices=[];
  await page.evaluate(async()=>{$('manualUsableLda').value=5002;$('manualRunwayStatusOverride').value='OPEN';$('manualNotamNote').value='Previous destination';$('dest').value='T82';await loadMission();});
  assert.deepEqual(await page.evaluate(()=>['manualUsableLda','manualRunwayStatusOverride','manualNotamNote'].map(id=>$(id).value)),['','',''],'changing destination clears the previous destination override');
  // Reproduce the KAIZ -> KHII draft with its loading and missing KAIZ temperature.
  missingKaizTemperature=true;notices=[{raw:'!AIZ OBST TOWER LGT U/S'},{raw:'!HII RWY 14 RWY END ID LGT U/S'}];
  await page.evaluate(()=>{$('homeAircraft').value='N33AP';$('homeDep').value='KAIZ';$('homeDest').value='KHII';$('homeFOB').value=12000;$('homeMissionFuel').value=6200;$('homeTripDate').value=localISODate(new Date());startNewTrip();});
  await page.waitForFunction(()=>missionData?.departure?.icao==='KAIZ'&&departureNotams.status==='CHECKED'&&currentNotams.status==='CHECKED');
  await page.evaluate(()=>{$('paxRequested').value=8;setPassengerCount();setBaggageFromTotal(500);recalculate();});
  await page.waitForLoadState('networkidle');
  assert.match(await page.locator('#depMetar').innerText(),/Temperature NOT REPORTED/);
  assert(!(await page.locator('#depMetar').innerText()).includes('Temperature 0°C'));
  assert.match(await page.locator('#toStatus').innerText(),/WEATHER REQUIRED/);
  assert.equal(await page.locator('#depWxSourceBadge').innerText(),'LIVE');
  assert.equal(await page.locator('#manualWxMode').inputValue(),'LIVE');
  assert.match(await page.locator('#depAirportName').innerText(),/Lee C Fine/);
  assert.match(await page.locator('#destAirportName').innerText(),/Lake Havasu/);
  await page.waitForFunction(()=>currentNotams.status==='CHECKED'&&/notices loaded/.test($('landingRunwayGateNote').textContent));
  assert(!(await page.locator('#landingRunwayGateNote').textContent()).includes('unavailable'));
  // The reported sequence: review destination, review obstacle, evaluate, then verify FOB.
  await page.evaluate(()=>updateToldCard());
  assert.match(await page.locator('#toldTakeoffHeading').innerText(),/TAKEOFF \/ KAIZ/);
  assert.match(await page.locator('#toldLandingHeading').innerText(),/LANDING \/ KHII/);
  assert.match(await page.locator('#toldTakeoffHeadingAirportName').innerText(),/Lee C Fine/);
  assert.match(await page.locator('#toldLandingHeadingAirportName').innerText(),/Lake Havasu/);
  await page.evaluate(()=>showPlatformView('told'));
  for(const width of [320,390,834,1194]){
   await page.setViewportSize({width,height:1194});
   for(const id of ['toldTakeoffHeading','toldLandingHeading'])assert.equal(await page.locator('#'+id).evaluate(el=>el.scrollWidth>el.clientWidth),false,'airport heading wraps at '+width);
  }
  fs.mkdirSync(path.join(root,'../../artifacts/v52641-review'),{recursive:true});await page.setViewportSize({width:834,height:1194});
  await page.locator('#toldTakeoffHeading').screenshot({path:path.join(root,'../../artifacts/v52641-review/takeoff-airport.jpg')});
  await page.locator('#toldLandingHeading').screenshot({path:path.join(root,'../../artifacts/v52641-review/landing-airport.jpg')});
  await page.evaluate(()=>showPlatformView('ops'));
  assert.match(await page.locator('#toldOverall button').first().innerText(),/FOB/);
  assert.match(await page.locator('#toldOverall button').nth(1).innerText(),/DEPARTURE WEATHER REQUIRED/,'missing weather precedes NOTAM reviews');
  assert.equal(await page.locator('#toldOverall').getByText('TAKEOFF N1 DEPARTURE WEATHER REQUIRED',{exact:false}).count(),0,'one weather prerequisite also covers missing N1 weather');
  // The actual incident began with a failed departure request, unlike v41's happy path.
  failDepartureNotams=true;await page.evaluate(()=>refreshDepartureNotams(true));
  const beforeUnavailable=signoffPosts;await page.locator('#perfObs').selectOption('true');
  await page.getByText('No review was recorded.',{exact:false}).waitFor();
  assert.equal(signoffPosts,beforeUnavailable,'cannot record no-conflict against missing departure data');
  assert.equal(await page.evaluate(()=>effectiveObstacleReview().cleared),false);
  assert.equal(await page.locator('#obstacleNotamDetails').isVisible(),false,'failed retrieval cannot display a previous notice list');
  failDepartureNotams=false;await page.getByRole('button',{name:'Retry departure NOTAMs',exact:true}).click();
  await page.waitForFunction(()=>departureNotams.status==='CHECKED'&&departureObstacleReview.status==='FLAGGED');
  assert.equal(await page.evaluate(()=>departureNotams.checked_at===departureObstacleReview.checked_at),true,'runway and obstacle checks share one retrieval');
  assert.equal(await page.locator('#obstacleNotamDetails').isVisible(),true,'obstacle text is visible directly above the pilot assessment');
  assert.match(await page.locator('#obstacleNotamHeading').innerText(),/KAIZ \/ Lee C Fine/);
  assert.match(await page.locator('#obstacleNotamItems').innerText(),/AIZ OBST TOWER LGT U\/S/);
  assert(!(await page.locator('#obstacleNotamItems').innerText()).includes('RWY 14'),'only obstacle notices appear in the exception list');
  assert.match(await page.locator('#obstacleNotamSource').innerText(),/retrieved/);
  await page.evaluate(()=>{$('dep').value='XXXX';renderObstacleNotamDetails();});
  assert.equal(await page.locator('#obstacleNotamDetails').isVisible(),false,'never relabel a previous airport notice as a new departure');
  await page.evaluate(()=>{$('dep').value='KAIZ';renderObstacleNotamDetails();});
  for(const width of [320,390,834]){await page.setViewportSize({width,height:1194});assert.equal(await page.locator('#obstacleNotamDetails').evaluate(el=>el.scrollWidth>el.clientWidth),false,'full notice wraps at '+width);}
  await page.setViewportSize({width:834,height:1194});
  assert.match(await page.locator('#f50Review_dep').textContent(),/FAA NMS/);
  await page.evaluate(()=>acknowledgeMissionNotams('dest'));
  assert.equal(await page.evaluate(()=>missionNotamReviewed('dest')),true);
  await page.locator('#perfObs').selectOption('true');
  await page.getByText('Obstacle review recorded:',{exact:false}).waitFor();
  noticeTime=new Date(Date.now()+1000).toISOString();notices.reverse();
  await page.evaluate(async()=>{departureObstacleReview.checked_at='2000-01-01';await evaluateTakeoff();});
  assert.equal(await page.evaluate(()=>individualObstacleDisposition()),true,'evaluation and identical refreshed notices retain obstacle signoff');
  assert.equal(await page.locator('#obstacleNotamDetails').isVisible(),true,'reviewed notice stays readable after signoff and evaluation');
  assert.equal(await page.evaluate(()=>missionNotamReviewed('dest')),true,'evaluation retains destination signoff');
  assert.match(await page.locator('#toStatus').innerText(),/WEATHER REQUIRED/,'missing temperature remains a real gate');
  await page.evaluate(async()=>{$('fobVerified').checked=true;recalculate();saveCurrentDraft();await flushMissionSyncQueue();});
  assert.equal(await page.evaluate(()=>missionNotamReviewed('dest')),true,'FOB verification retains destination review');
  assert.equal(await page.evaluate(()=>individualObstacleDisposition()),true,'FOB verification retains obstacle review');
  await page.evaluate(async()=>{await refreshNotams();await refreshDepartureNotams(true);updateToldCard();});
  assert.equal(await page.evaluate(()=>missionNotamReviewed('dest')&&individualObstacleDisposition()),true,'unchanged refreshed notices retain both reviews');
  assert.equal(await page.locator('#perfObs').inputValue(),'true');
  notices.push({raw:'!HII RWY 14 NEW LIGHT OUTAGE'});await page.evaluate(()=>refreshNotams());
  assert.equal(await page.evaluate(()=>missionNotamReviewed('dest')),false,'new notices require a fresh review');
  console.log('PASS complete KAIZ gate sequence: FOB first, destination and obstacle reviews survive evaluation, FOB verification and unchanged notice refresh; new notices and missing weather remain gated.');
  await page.locator('#WeatherCorrection').getByRole('button',{name:'Enter departure weather',exact:true}).click();
  assert.equal(await page.locator('#manualWxMode').inputValue(),'MANUAL');
  assert.equal(await page.locator('#depWxSourceBadge').innerText(),'LIVE','selecting manual is not applying it');
  assert.match(await page.locator('#manualWxStatus').innerText(),/not applied/);
  assert.equal(await page.locator('#manualWxPA').inputValue(),'816');
  assert.equal(await page.locator('#manualWxOAT').inputValue(),'');
  fs.mkdirSync(path.join(root,'../../artifacts/v52639-review'),{recursive:true});await page.locator('#manualWeatherCard').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(root,'../../artifacts/v52639-review/kaiz-weather-correction.jpg')});
  // Synthetic temperature only in the disposable test, never the user's actual trip.
  await page.locator('#manualWxOAT').fill('10');await page.locator('#manualWxActionBtn').click();
  assert.equal(await page.locator('#depWxSourceBadge').innerText(),'MANUAL');
  assert.equal(await page.locator('#manualWxMode').inputValue(),'MANUAL');
  assert.match(await page.locator('#depMetar').innerText(),/MANUAL \/ PILOT ENTRY/);
  assert(await page.evaluate(()=>valueOrNull('perfBFL')>0));
  assert.equal(await page.evaluate(()=>latestCalc.landingFuel),5600);
  assert.equal(await page.evaluate(()=>missionNotamReviewed('dep')||missionNotamReviewed('dest')),false,'changed weather invalidates reviews');
  assert.equal(await page.locator('#fobVerified').isChecked(),true,'weather correction does not unverify an unchanged fuel quantity');
  assert.equal(await page.evaluate(()=>departureObstacleReview.status),'FLAGGED');
  assert.match(await page.locator('#f50Review_dest [data-notam-review-note="dest"]').textContent(),/Previous review remains in history/);
  // Complete weather first, then retrieve the current notice set before review.
  await page.waitForLoadState('networkidle');
  await page.evaluate(async()=>{await refreshDepartureNotams(true);await refreshNotams();});
  const beforeNext=signoffPosts;
  await page.evaluate(()=>showPlatformView('told'));
  await page.locator('#toldOverall button').filter({hasText:'DEPARTURE RUNWAY NOTAM REVIEW REQUIRED'}).tap({timeout:7000});
  await page.waitForFunction(()=>document.activeElement?.id==='f50Decision_dep',null,{timeout:5000});
  await page.locator('#opsView .mission-review-next').tap({timeout:5000});
  await page.waitForFunction(()=>document.activeElement?.id==='f50Decision_dest',null,{timeout:5000});
  assert.equal(signoffPosts,beforeNext,'moving between pending reviews cannot sign for the pilot');
  await page.locator('#opsView .mission-told-float').tap({timeout:5000});
  for(const which of ['dest','dep']){
   const before=signoffPosts;
   await page.evaluate(()=>showPlatformView('told'));
   await page.locator('#toldOverall button').filter({hasText:which==='dep'?'DEPARTURE RUNWAY NOTAM REVIEW REQUIRED':'DESTINATION RUNWAY NOTAM REVIEW REQUIRED'}).click({timeout:7000});
   await page.waitForFunction(which=>document.activeElement?.id==='f50Decision_'+which,which,{timeout:5000});
   assert.equal(signoffPosts,before,'opening the NOTAM prompt never signs');
   const recordReview=page.locator('#f50Decision_'+which+' [data-notam-review]');
   await recordReview.click();
   await page.waitForFunction(which=>missionNotamReviewed(which),which,{timeout:8000});
   assert.equal(signoffPosts,before+1);
  }
  await page.evaluate(()=>showPlatformView('told'));
  await page.locator('#toldOverall button').filter({hasText:'OBSTACLE NOTAM REVIEW REQUIRED'}).first().click({timeout:7000});
  await page.waitForFunction(()=>document.activeElement?.id==='perfObs',null,{timeout:5000});
  assert.equal(await page.locator('#perfObs').inputValue(),'','navigation cannot choose an obstacle disposition');
  await page.locator('#perfObs').selectOption('true');await page.getByText('Obstacle review recorded:',{exact:false}).waitFor();
  await page.evaluate(async()=>{departureObstacleReview.checked_at='2000-01-01';await evaluateTakeoff();saveCurrentDraft();await flushMissionSyncQueue();});
  assert.equal(await page.evaluate(()=>missionNotamReviewed('dep')&&missionNotamReviewed('dest')&&individualObstacleDisposition()),true,'all three reviews survive evaluation after weather is complete');
  assert.equal(await page.evaluate(()=>departureNotams.status==='CHECKED'&&departureObstacleReview.status==='FLAGGED'),true,'both assessments recovered together');
  assert.equal(await page.locator('#fobVerified').isChecked(),true);
  assert.equal(await page.locator('#toldOverall .told-attention-link').count(),0,'same-day synthetic trip has no remaining review gates');
  // A real saved draft reaches the account-specific mail status without launching another app.
  await page.evaluate(async()=>{await syncMissionBeforeReview();await shareEditableCurrentTrip();});
  await page.locator('#missionEmailDialog').waitFor({timeout:5000});
  await page.waitForFunction(()=>document.getElementById('missionEmailStatus')?.textContent.includes('disabled in Preview'),null,{timeout:6000});
  assert(await page.locator('#missionEmailSend').isDisabled());
  await page.locator('#missionEmailClose').click();
  // Routine refresh and a full browser reload must retain current reviews.
  await page.evaluate(async()=>{await refreshToldOperationalData();saveCurrentDraft();await flushMissionSyncQueue();});await page.waitForLoadState('networkidle');
  assert.equal(await page.locator('#depWxSourceBadge').innerText(),'MANUAL','routine refresh preserves controlling pilot-entered weather');
  assert.equal(await page.evaluate(()=>missionNotamReviewed('dep')&&missionNotamReviewed('dest')&&individualObstacleDisposition()),true,'unchanged refresh retains all three reviews');
  await page.evaluate(()=>{departureNotams={status:'CHECKING',items:[],runway_state:null,checked_at:null};currentNotams={status:'CHECKING',items:[],runway_state:null,checked_at:null};persistRefreshContext();});
  await page.reload();await page.waitForFunction(()=>cloudSyncUser?.id&&window.currentMissionMeta?.id&&!restoringRefreshContext);await page.waitForLoadState('networkidle');
  assert.equal(await page.evaluate(()=>missionNotamReviewed('dep')&&missionNotamReviewed('dest')&&individualObstacleDisposition()),true,'full reload recovers saved current reviews');
  assert.equal(await page.locator('#perfObs').inputValue(),'true','saved obstacle disposition is restored from the server review');
  assert.equal(await page.locator('#fobVerified').isChecked(),true,'unchanged same-session reload retains actual fuel verification');
  // A second authorized pilot sees the crew record, then records only their own reviews.
  {
   const mid=await page.evaluate(()=>window.currentMissionMeta.server_mission_id),{DatabaseSync:ReviewDb}=require('node:sqlite');
   const seed=new ReviewDb(path.join(temp,'test.sqlite')),assignment=seed.prepare('SELECT organization_id,aircraft_id FROM missions WHERE id=?').get(mid);
   const now=new Date().toISOString(),pilotPassword=crypto.randomBytes(24).toString('hex'),salt=crypto.randomBytes(16).toString('hex');
   seed.prepare('INSERT INTO users VALUES(?,?,?,?,?,?,?,?)').run('usr_synthetic_copilot','copilot@flightops.invalid','Synthetic Copilot',salt,crypto.pbkdf2Sync(pilotPassword,salt,210000,32,'sha256').toString('hex'),'active',now,now);
   seed.prepare('INSERT INTO memberships VALUES(?,?,?,?,?)').run('test-copilot-membership',assignment.organization_id,'usr_synthetic_copilot','pilot',now);
   seed.prepare('INSERT INTO aircraft_access VALUES(?,?,?,?,?)').run('test-copilot-access',assignment.aircraft_id,'usr_synthetic_copilot','pilot',now);seed.close();
   const copilotContext=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
   await copilotContext.route('**/*',mockOperations);
   assert.equal((await copilotContext.request.post(base+'/api/auth/login',{data:{email:'copilot@flightops.invalid',password:pilotPassword}})).status(),200);
   const copilot=await copilotContext.newPage();await copilot.goto(base+'/?crewMission='+encodeURIComponent(mid));
   await copilot.waitForFunction(mid=>window.currentMissionMeta?.server_mission_id===mid,mid);await copilot.waitForLoadState('networkidle');
   assert.equal(await copilot.locator('#depWxSourceBadge').innerText(),'MANUAL','co-pilot gets current-day saved manual inputs, not just a label');
   assert.equal(await copilot.evaluate(()=>missionNotamReviewed('dep')),true,'shared gate remains closed for the authorized co-pilot');
   assert.equal(await copilot.evaluate(()=>!!currentIndividualReview('departure_notam',missionNotamContext('dep'))),false,'shared gate completion does not fabricate a co-pilot signoff');
   assert.equal(await copilot.locator('#fobVerified').isChecked(),true,'recorded crew fuel verification stays closed on the second device');
   assert.equal(await copilot.locator('#toldOverall .told-attention-link').count(),0,'all completed shared gates remain closed before an optional personal acknowledgment');
   await copilot.evaluate(()=>openMissionGateReview('f50','dep'));
   assert.match(await copilot.locator('#f50Review_dep [data-notam-review-note="dep"]').innerText(),/Saved crew review:.*Your own acknowledgment is separate/);
   await page.evaluate(()=>saveCurrentDraft());
   await copilot.evaluate(async()=>{departureNotams.checked_at=new Date().toISOString();saveCurrentDraft();await flushMissionSyncQueue();});
   await page.evaluate(()=>reconcileCloudDrafts());
   assert.notEqual(await page.evaluate(()=>findLocalMissionRecord(window.currentMissionMeta.id).server_sync_state),'conflict','queued routine saves reconcile another pilot metadata-only refresh');
   await copilot.locator('#fobVerified').uncheck();await copilot.evaluate(async()=>{saveCurrentDraft();await flushMissionSyncQueue();});
   await page.evaluate(()=>reconcileCloudDrafts());assert.equal(await page.locator('#fobVerified').isChecked(),false,'explicit crew fuel reset syncs to the open first device');
   await copilot.locator('#fobVerified').check();await copilot.evaluate(async()=>{saveCurrentDraft();await flushMissionSyncQueue();});
   await page.evaluate(()=>reconcileCloudDrafts());assert.equal(await page.locator('#fobVerified').isChecked(),true,'new deliberate crew verification syncs back without changing quantities');
   await copilot.evaluate(()=>acknowledgeMissionNotams('dep'));await copilot.evaluate(()=>acknowledgeMissionNotams('dest'));
   await copilot.locator('#perfObs').selectOption('true');await copilot.getByText('Obstacle review recorded:',{exact:false}).waitFor();
   await copilot.reload();await copilot.waitForFunction(()=>cloudSyncUser?.id&&window.currentMissionMeta?.id&&!restoringRefreshContext);await copilot.waitForLoadState('networkidle');
   assert.equal(await copilot.evaluate(()=>missionNotamReviewed('dep')&&missionNotamReviewed('dest')&&individualObstacleDisposition()),true,'co-pilot reviews survive their own reload');
   await copilotContext.close();
   await page.evaluate(()=>reconcileCloudDrafts());await page.waitForLoadState('networkidle');
   assert.notEqual(await page.evaluate(()=>findLocalMissionRecord(window.currentMissionMeta.id).server_sync_state),'conflict','co-pilot verification metadata does not conflict with an unchanged open plan');
   assert.equal(await page.evaluate(()=>missionNotamReviewed('dep')&&missionNotamReviewed('dest')&&individualObstacleDisposition()),true,'original pilot reviews survive co-pilot reopen and review');
   console.log('PASS two pilots on separate device stores: current-day manual data, named crew history, independent acknowledgments, reload recovery and original pilot reviews retained.');
  }
  // A historical date still withholds operational N1 and links to the date explanation.
  await page.evaluate(()=>{$('activeTripDate').value=localISODate(new Date(Date.now()-86400000));activeTripDateChanged('activeTripDate');});
  assert.match(await page.locator('#activeTripDateNote').textContent(),/N1 remains PLANNING ONLY/);
  await page.evaluate(()=>evaluateTakeoff());
  assert.match(await page.locator('#takeoffEvaluationFeedback').innerText(),/Evaluated.*N1 remains PLANNING ONLY for trip/,'the button visibly reports the historical-date result');
  assert.equal(await page.evaluate(()=>f50N1Attention(currentF50TakeoffN1()).focus),'activeTripDate');
  await page.evaluate(()=>{$('activeTripDateNote').textContent='Changing the date will renumber the active trip.';showPlatformView('told');});
  await page.locator('#toldOverall').getByRole('button',{name:'⚠ N1 DAY-OF-FLIGHT VERIFICATION PENDING →',exact:true}).click();
  assert.match(await page.locator('#activeTripDateNote').innerText(),/N1 remains PLANNING ONLY/,'opening the date gate refreshes its explanation after in-place restoration');
  assert.equal(await page.locator('#toldOverall').getByText(/TAKEOFF EVALUATION: PENDING/).count(),0,'individually listed gates are not repeated in a combined warning');
  console.log('PASS failed departure retrieval recovery, no false green, shared NOTAM snapshot, weather-first sequence, all three reviews retained through evaluation, and historical N1 date explanation.');
  const saved=await page.evaluate(()=>{saveCurrentDraft();return getMissionDrafts().findIndex(m=>m.id===window.currentMissionMeta.id);});
  await page.evaluate(i=>openDraftFlightPlan(i),saved);await page.waitForLoadState('networkidle');
  assert.equal(await page.locator('#depWxSourceBadge').innerText(),'LIVE','reopen cannot restore an old manual badge over the fresh live report');
  assert.equal(await page.locator('#manualWxMode').inputValue(),'LIVE');
  assert.match(await page.locator('#toStatus').innerText(),/WEATHER REQUIRED/);
  assert.equal(await page.locator('#manualWxOAT').inputValue(),'');
  // A real zero is valid; it must remain available to both the decoder and calculation.
  await page.locator('#WeatherCorrection').getByRole('button',{name:'Enter departure weather',exact:true}).click();await page.locator('#manualWxOAT').fill('0');await page.locator('#manualWxActionBtn').click();
  assert.match(await page.locator('#depMetar').innerText(),/Temperature 0°C/);assert(await page.evaluate(()=>valueOrNull('perfBFL')>0));
  await page.locator('#manualWxMode').selectOption('LIVE');await page.locator('#manualWxActionBtn').click();await page.waitForLoadState('networkidle');
  await page.waitForFunction(()=>$("depWxSourceBadge").textContent==="LIVE");assert.equal(await page.locator('#depWxSourceBadge').innerText(),'LIVE');assert.match(await page.locator('#toStatus').innerText(),/WEATHER REQUIRED/);
  // A changed code removes its old airport confirmation immediately.
  await page.locator('#dest').fill('XXXX');assert(!(await page.locator('#destAirportName').innerText()).includes('Lake Havasu'));
  await page.locator('#dest').fill('KHII');await page.locator('#destAirportName').getByText('Lake Havasu City Airport',{exact:false}).waitFor();
  console.log('PASS KAIZ -> KHII: missing weather, real zero, guided manual correction, source labels, saved draft reopen, airport names, accurate NOTAM messages and unchanged pilot hard stops.');
  // Finish the synthetic background NOTAM requests before unloading this
  // document; Linux WebKit reports cancelled routed requests as access errors.
  await page.waitForLoadState('networkidle');
  await page.goto(base+'/foreflight.html');
  await page.getByText('PDF importing is available.',{exact:true}).waitFor();
  assert.equal(await page.locator('#connect').isEnabled(),true);
  assert.equal(await page.locator('#previewGateway').isVisible(),false,'Live/local help must not show private Preview gateway instructions');
  assert(!(await page.locator('body').innerText()).includes('Keep the Preview URL'));
  const {pdf,plan,mobilePlan}=require('./foreflight-fixtures.cjs');
  await page.waitForLoadState('networkidle');
  const connection=await context.request.post(base+'/api/foreflight/connections',{headers:{'X-FlightOps-Action':'foreflight'},data:{label:'Synthetic browser test'}});
  assert.equal(connection.status(),201);const pairing=await connection.json();
  const {DatabaseSync}=require('node:sqlite'),connectionDb=new DatabaseSync(path.join(temp,'test.sqlite'));
  const originalHash=connectionDb.prepare('SELECT token_hash FROM foreflight_connections WHERE id=?').get(pairing.connection.id).token_hash;
  connectionDb.prepare("UPDATE foreflight_connections SET expires_at='2000-01-01' WHERE id=?").run(pairing.connection.id);
  const expired=await context.request.post(base+'/api/foreflight/upload',{headers:{'Content-Type':'application/pdf','X-FlightOps-Upload-Key':pairing.upload_key},data:pdf(plan('N33AP'))});
  assert.equal(expired.status(),401);const renewLink=await expired.json();assert.equal(renewLink.open_url,renewLink.reconnect_url);
  // Validate the exact outbound Shortcut URL, then follow the same path and
  // query against the isolated server. Never send test data to the live site.
  function localReview(href,field,expected){
   const link=new URL(href),value=link.searchParams.get(field);
   if(expected)assert.equal(value,expected);
   else assert.match(value,/^ffi_[a-f0-9]{24}$/);
   assert.equal(href,'https://flightops.kusaaviation.com/foreflight.html?'+field+'='+value);
   return base+link.pathname+link.search;
  }
  await page.goto(localReview(renewLink.open_url,'reconnect',pairing.connection.id));await page.getByRole('button',{name:'Reconnect Synthetic browser test',exact:true}).waitFor({state:'visible'});
  assert.equal(await page.locator('.reconnect-target').count(),1);
  const renewing=page.waitForResponse(r=>r.url().endsWith('/reconnect')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Reconnect Synthetic browser test',exact:true}).click();assert.equal((await renewing).status(),200);
  await page.getByText('Reconnected. Keep the same Shortcut and key.',{exact:false}).waitFor();
  assert.equal(connectionDb.prepare('SELECT token_hash FROM foreflight_connections WHERE id=?').get(pairing.connection.id).token_hash,originalHash);connectionDb.close();
  for(const [tail,fob]of [['N33AP',8000],['N699BG',15000]]){
   const mobile=tail==='N33AP';
   const incoming=await context.request.post(base+'/api/foreflight/upload',{headers:{'Content-Type':'application/pdf','X-FlightOps-Upload-Key':pairing.upload_key},data:pdf((mobile?mobilePlan(tail):plan(tail).replace('9,000 lbs',fob+' lbs'))+'\nICAO FLIGHT PLAN\nSUPPLEMENTARY INFORMATION\n19 ENDURANCE\nPERSONS ON BOARD\nP / 007 R / U V E\nSURVIVAL EQUIPMENT')});
   assert.equal(incoming.status(),201);const link=await incoming.json();
   const review=localReview(link.open_url,'ffReview');
   if(mobile){
    // A signed-out phone must resume this exact pending review after login.
    const phone=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
    try{
     await phone.route('**/*',mockOperations);
     const tab=await phone.newPage();tab.on('pageerror',e=>errors.push(e.message));
     await tab.goto(review);
     const loginPage=new URL(tab.url());
     assert.equal(loginPage.pathname,'/account.html');
     assert.equal(loginPage.searchParams.get('next'),review.slice(base.length));
     await tab.locator('#email').fill(email);await tab.locator('#password').fill(password);
     await tab.locator('#login').click();await tab.waitForURL(review);
     await tab.locator('#fob_lb').waitFor({state:'visible'});
     assert.equal(await tab.locator('#departure').inputValue(),'KDTO');
     assert.equal(await tab.locator('#reviewed').isChecked(),false);
     console.log('PASS signed-out phone: review ID preserved through sign-in, pilot review still required.');
    }finally{await phone.close();}
   }
   await page.goto(review);
   await page.getByRole('button',{name:'Create trip and open FlightOps',exact:true}).waitFor({state:'visible'});
   assert.equal(await page.locator('#fob_lb').inputValue(),String(fob));
   if(mobile){assert.equal(await page.locator('#trip_lb').inputValue(),'2500');assert.equal(await page.locator('#taxi_lb').inputValue(),'200');assert.equal(await page.locator('#reviewed').isChecked(),false);}
   assert.equal(await page.locator('#departure').inputValue(),'KDTO');
   for(const width of [390,834,1194]){
    await page.setViewportSize({width,height:1000});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'incoming review has no horizontal overflow');
   }
   await page.setViewportSize({width:834,height:1194});
   assert.equal(await page.locator('#passenger_count').inputValue(),'5');await page.locator('#passengers_reviewed').check();await page.locator('#reviewed').check();
   const creating=page.waitForResponse(r=>r.url().includes('/api/foreflight/imports/')&&r.url().endsWith('/create')&&r.request().method()==='POST');
   await page.getByRole('button',{name:'Create trip and open FlightOps',exact:true}).click();
   const created=await (await creating).json();
   await page.waitForFunction(mid=>window.currentMissionMeta?.server_mission_id===mid,created.mission_id);
   await page.waitForFunction(()=>!new URLSearchParams(location.search).has('foreflightMission')&&departureNotams.status!=='CHECKING'&&currentNotams.status!=='CHECKING');
   assert.equal(await page.evaluate(()=>window.currentMissionMeta.aircraft),tail==='N699BG'?'F900B':'N33AP');
   if(tail==='N33AP')assert.deepEqual(await page.evaluate(()=>['captWt','foWt','taxiFuel'].map(id=>Number($(id).value))),[190,190,200]);
   else assert.deepEqual(await page.evaluate(()=>['f9mCaptainWt','f9mFOWt','f9mTaxiFuel'].map(id=>Number($(id).value))),[170,170,200]);
   assert.equal(await page.evaluate(()=>Number($(window.currentMissionMeta.aircraft==='F900B'?'f9mPaxCount':'paxRequested').value)),5,'confirmed count transfers to full trip');
   assert.equal(await page.evaluate(()=>missionNotamReviewed('dep')),false,'import never inherits pilot acknowledgment');
   if(mobile){assert.equal(await page.evaluate(()=>Number($('missionFuel').value)),2500,'airborne trip burn excludes the separate taxi burn');assert.equal(await page.evaluate(()=>Number($('fuel').value)),8000,'planned ramp FOB migrates into the full trip');assert.equal(await page.evaluate(()=>captureCurrentPlanState().fob_verified),false,'importing planned fuel is not actual FOB verification');}
   await page.waitForLoadState('networkidle');
   await page.goto(review);await page.getByText('This PDF already has a trip.',{exact:false}).waitFor();
   assert.equal(await page.locator('#tripForm').isVisible(),false,'re-sharing cannot create duplicate');
  }
  assert.deepEqual(errors,[],'no uncaught ForeFlight review or trip-opening errors');
  console.log('PASS ForeFlight direct handoff: actual PDF extraction, review, both aircraft, responsive review form, trip opens in full app, configured defaults, no signoff inheritance, duplicate protection. iPad Shortcut and GoDaddy gateway remain physical acceptance checks.');
  console.log('PASS complete WebKit app: defaults, saved crew/taxi overrides, W&B/fuel flow, authenticated NOTAM acknowledgment, closure hard stop, individual audit record, both aircraft, no uncaught runtime errors. Synthetic NOTAM/weather only.');
 }finally{
  if(browser)await browser.close();if(child.exitCode===null){const done=once(child,'exit');child.kill();await done;}
  fs.rmSync(temp,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
