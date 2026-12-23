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
  // All destinations, weather, runways, notices and accounts below are test fixtures.
  // Use actual form controls. A test clock advances the six return scenarios by twenty minutes.
  const cases=[
   ['KBPT','KDTO',834,'three reviews and reload'],
   ['KDTO','KROG',390,'slow unchanged refresh'],
   ['KROG','KHII',834,'alternate runway and resume'],
   ['KHII','KAIZ',390,'new destination notice'],
   ['KAIZ','KBPT',834,'destination closed'],
   ['KBPT','KDAL',390,'failed save and retry'],
   ['KDAL','KIAH',834,'second device already open'],
   ['KIAH','KNEW',834,'900B reviews and reload'],
   ['KNEW','KBPT',390,'900B alternate runway and resume'],
   ['KBPT','KMSY',390,'62 long obstacle notices'],
   ['KBPT','KFTW',834,'20 min · unchanged'],
   ['KFTW','KGLS',390,'20 min · alternate dewpoint only'],
   ['KIAH','KAIZ',834,'20 min · new destination notice'],
   ['KBPT','KHOU',390,'20 min · destination wind changed'],
   ['KHOU','KIAH',834,'20 min · 900B unchanged'],
   ['KIAH','KLFT',390,'20 min · 900B destination dewpoint only']
  ];
  const results=[];
  async function run([dep,dest,width,title],i){
   const delayed=i>=11,f9=i===8||i===9||i>=15,ac=f9?'f9':'f50',mission=f9?'#f900bmissionView':'#opsView',overall=f9?'#f9ToldOverall':'#toldOverall';
   const result={i,dep,dest,width,title,problems:[]};results.push(result);
   let step='launch',requests=0,posts=[],refresh=false,failSave=i===6,changed=false;
   const contexts=[],obstacle=[1,2,10].includes(i)||delayed&&!f9;
   const issue=msg=>{if(!result.problems.includes(msg))result.problems.push(msg);};
   let later=false;const start=new Date();if(delayed)start.setUTCHours(14,0,0,0);
   const obsTime=new Date(start.getTime()-120000).toISOString();
   const airport=icao=>({icao,airport:{ident:icao,name:'Synthetic '+icao,elevation_ft:0},pressure_altitude_ft:0,density_altitude_ft:0,temperature_c:15,oat_c:15,altimeter_inhg:29.92,
    metar:delayed?{icao,raw:icao+' SYNTHETIC',obs_time:later?new Date(Date.parse(obsTime)+1200000).toISOString():obsTime,temp_c:15,dewpoint_c:later&&(i===12&&icao==='KACT'||i===16&&icao===dest)?11:10,altimeter_hpa:1013.25,wind_dir:120,wind_kt:later&&i===14&&icao===dest?12:0}:{raw:icao+' 151200Z 00000KT 10SM CLR 15/10 A2992',obs_time:obsTime,temp:15,altim:1013.25,wdir:0,wspd:0},taf:{raw:''},
    runways:[{runway_id:'12/30',length_ft:10000,width_ft:150,heading:120,le_ident:'12',he_ident:'30',le_heading_degT:120,he_heading_degT:300,surface:'ASPH',wind_components:{headwind_kt:0,tailwind_kt:0,crosswind_kt:0}}]});
   function notices(icao){
    if(i===5&&icao===dest)return [{raw:'!BPT 12/001 BPT RWY 12/30 CLSD 2612200000-2612242359'}];
    if(i===10&&icao===dep)return Array.from({length:62},(_,k)=>{
      const raw='!BPT OBST TOWER LGT U/S SYNTHETIC '+k+' '+('TEST '.repeat(25));
      return {raw,text:raw,nmsId:'test-'+k,notamNumber:String(k),series:null,classification:null,accountId:null,location:dep,icaoLocation:dep,effectiveStartDate:null,effectiveEndDate:null,issued:null,lastUpdated:null,schedule:null,featureType:null};
    });
    return [{raw:'!'+icao+' RWY 12/30 RWY END ID LGT U/S'},...(obstacle&&icao===dep?[{raw:'!'+dep+' OBST TOWER LGT U/S'}]:[]),...(changed&&icao===dest?[{raw:'!'+dest+' RWY 12/30 NEW LIGHT OUTAGE'}]:[])];
   }
   async function device(w){
    const context=await browser.newContext({viewport:{width:w,height:w<500?844:1194},isMobile:true,hasTouch:true,serviceWorkers:'block'});
    contexts.push(context);
    await context.addCookies([{name:cookie[0],value:cookie[1],url:base}]);
    await context.route('**/*',async route=>{
     const req=route.request(),u=new URL(req.url());if(u.origin!==base)return route.abort();
     const json=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
     if(u.pathname==='/api/mission')return json({ok:true,departure:airport(dep),destination:airport(dest),alternate:delayed?airport("KACT"):null});
     if(u.pathname.startsWith('/api/airports/')){const ident=u.pathname.split('/').pop();return json({ok:true,airport:{ident,name:'Synthetic '+ident}});}
     if(u.pathname==='/api/notams'){
      requests++;if(refresh&&i===2)await delay(430);
      return json({ok:true,source:'SYNTHETIC TEST',items:notices(u.searchParams.get('icao')),checked_at:(delayed?new Date(start.getTime()+(later?1200000:0)):new Date()).toISOString()});
     }
     if(u.pathname.startsWith('/api/notams/'))return json({ok:true,connected:true,configured:true,authenticated:true,status:'ONLINE',source:'SYNTHETIC TEST'});
     if(u.pathname.endsWith('/signoffs')&&req.method()==='POST'){
      if(failSave){failSave=false;return json({ok:false,error:'SIMULATED_INTERRUPTION'},503);}
     }
     return route.continue();
    });
    const p=await context.newPage();p.setDefaultTimeout(6000);p.setDefaultNavigationTimeout(20000);
    p.on('dialog',async d=>{issue('dialog '+d.message().slice(0,100));await d.dismiss();});
    p.on('pageerror',e=>issue('runtime '+e.message.slice(0,100)));
    p.on('response',r=>{if(r.url().endsWith('/signoffs'))posts.push(r.status());});
    if(delayed)await p.addInitScript(instant=>{
     const NativeDate=Date,baseOffset=instant-NativeDate.now();
     window.elapsedTestMinutes=0;
     window.Date=class extends NativeDate{
      constructor(...a){super(...(a.length?a:[NativeDate.now()+baseOffset+60000*window.elapsedTestMinutes]));}
      static now(){return NativeDate.now()+baseOffset+60000*window.elapsedTestMinutes;}
     };
    },start.getTime());await p.goto(base);await p.waitForFunction(()=>typeof cloudSyncUser!=='undefined'&&cloudSyncUser?.id);
    return p;
   }
   const stable=async p=>{await p.waitForFunction(()=>departureNotams.status==='CHECKED'&&currentNotams.status==='CHECKED'&&!!selectedRunwayObj('dep'));await p.waitForTimeout(950);await p.waitForLoadState('networkidle',{timeout:20000});};
   const state=p=>p.evaluate(()=>({dep:missionNotamReviewed('dep'),dest:missionNotamReviewed('dest'),obs:individualObstacleDisposition(),rwy:selectedRunwayObj('dep')?.runway_id,
    fuel:document.querySelector(window.currentMissionMeta.aircraft==='F900B'?'#f9mFOBVerified':'#fobVerified').checked,sync:findLocalMissionRecord(window.currentMissionMeta.id)?.server_sync_state,
    mid:window.currentMissionMeta.id,syncError:findLocalMissionRecord(window.currentMissionMeta.id)?.server_sync_error}));
   const inView=loc=>loc.evaluate(e=>{const r=e.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight+1&&r.width>0&&e.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));});
   const back=async p=>{await p.locator(mission+' .mission-told-float').tap();await p.locator(overall).waitFor();await p.waitForTimeout(480);};
   const warning=(p,re)=>p.locator(overall+' button').filter({hasText:re}).first();
   const resume=async p=>{
    await p.locator('#archiveTabBtn').tap();
    const b=p.locator('.archive-item').filter({hasText:dep+' → '+dest}).getByRole('button',{name:'Resume Draft'}).first();
    await b.waitFor();await p.waitForLoadState('networkidle',{timeout:20000});await b.tap();await p.locator(mission).waitFor();await stable(p);
   };
   try{
    const p=await device(width);
    step='new trip';await p.locator('#homeView button[onclick="openNewTripForm()"]').tap();
    await p.locator('#homeAircraft').selectOption(f9?'F900B':'N33AP');
    for(const [id,value] of Object.entries({homeDep:dep,homeDest:dest,...(delayed?{homeAlt:'KACT'}:{}),homeFOB:f9?'12000':'9000',homeMissionFuel:'3000'}))await p.locator('#'+id).fill(value);
    await p.locator('#newtripView button[onclick="startNewTrip()"]').tap();await stable(p);
    result.draftId=await p.evaluate(()=>window.currentMissionMeta.id);
    if(results.some(r=>r!==result&&r.draftId===result.draftId))issue('two new trips share a draft ID');
    result.loadPulls=requests;
    if(requests>2)issue('extra lookups on start');
    if(delayed){
     // No direct calls to signoff or evaluation code. Use the same visible
     // review sequence and resume control as the pilot on the next visit.
     const next=p.locator(mission+' .mission-review-next');
     async function advance(id){
      step='guided '+id;
      const previous=posts.length;
      await next.tap();
      await p.waitForFunction(id=>document.activeElement?.id===id,id);
      assert.equal(previous,posts.length,'navigation must never submit a review');
     }
     const fuelId=f9?'f9mFOBVerified':'fobVerified';
     await advance(fuelId);
     await p.locator('#'+fuelId).check();await p.waitForTimeout(900);
     for(const which of ['dep','dest']){
      await advance(ac+'Decision_'+which);
      const button=p.locator('#'+ac+'Review_'+which+' [data-notam-review="'+which+'"]');
      if(!await inView(button))issue('offscreen decision '+which);
      await button.tap();
      await p.waitForFunction(which=>missionNotamReviewed(which),which);
      await p.waitForTimeout(420);
     }
     if(obstacle){
      await advance('perfObs');
      await p.locator('#perfObs').selectOption('true');
      await p.waitForFunction(()=>individualObstacleDisposition()===true);
     }
     await back(p);await p.waitForTimeout(1000);
     const snapshot=async()=>({...await state(p),...await p.evaluate(id=>({
      gates:document.querySelector(id).innerText.slice(0,300),rev:findLocalMissionRecord(window.currentMissionMeta.id)?.server_revision,
      saved:findLocalMissionRecord(window.currentMissionMeta.id)?.server_signoffs?.length,mid:window.currentMissionMeta.id
     }),overall)});
     const before=result.before=await snapshot();
     assert(before.dep&&before.dest&&before.fuel&&(!obstacle||before.obs));
     const count=posts.length;
     step='save and close';
     const view=f9?'#f900bView':'#toldView';
     if(i===12||i===16){
      await p.locator('#opsTabBtn').tap();
      const footer=p.locator(f9?'#f9MissionBottomActions':'#missionBottomActions');
      await footer.getByRole('button',{name:'Save & close',exact:true}).tap();
     }else await p.locator(view+' .trip-primary').tap();
     const resumeButton=p.locator('#resumeLastDraft');
     await resumeButton.waitFor();
     assert((await resumeButton.innerText()).includes(dep+' → '+dest));
     later=true;changed=i===13;
     await p.evaluate(()=>{window.elapsedTestMinutes=20;});
     step='resume after 20 minutes';
     await resumeButton.tap();await p.locator(mission).waitFor();await stable(p);
     await back(p);await p.waitForTimeout(1000);
     const after=result.after=await snapshot();
     if(after.mid!==before.mid||after.saved!==before.saved||posts.length!==count)issue('draft or signoff history changed');
     if(!after.fuel||after.sync!=='synced')issue('fuel or sync lost');
     if(!after.dep||obstacle&&!after.obs)issue('unchanged departure review reopened');
     if([13,14].includes(i)?after.dest:!after.dest)issue('wrong destination status');
     if(![13,14].includes(i)&&/NOTAM REVIEW REQUIRED|FOB VERIFICATION REQUIRED/.test(after.gates))issue('stale TOLD warning');
     if([13,14].includes(i)){
      await warning(p,/DESTINATION .*NOTAM/).tap();
      await p.waitForFunction(()=>document.activeElement?.id==='f50Decision_dest');
      const note=await p.locator('#f50Review_dest [data-notam-review-note="dest"]').textContent();
      assert.match(note,i===13?/notice list changed/i:/wind/i);
      assert.equal(posts.length,count);
     }
     result.finished=true;
     return;
    }
    if(i===3||i===9){
     step='runway change';const sel=p.locator(f9?'#f9mDepRunway':'#depRunway');
     const index=await sel.evaluate(s=>[...s.options].findIndex(o=>o.value&&o.value!==s.value));
     assert(index>=0);await sel.selectOption({index});await p.waitForTimeout(900);
     if(!f9&&await p.evaluate(()=>departureNotams.status!=='CHECKED')){
      issue('runway change left notices unchecked');await back(p);await p.locator('#toldView button[onclick="refreshToldOperationalData()"]').tap();
      await p.waitForTimeout(1000);await p.locator('#opsTabBtn').tap();
     }
     await stable(p);
    }
    step='open TOLD';await back(p);
    if(!await inView(warning(p,/FOB/)))issue('fuel action outside initial viewport');
    await warning(p,/FOB/).tap();await p.waitForTimeout(650);
    const fuel=p.locator(f9?'#f9mFOBVerified':'#fobVerified');
    if(!await inView(fuel))issue('fuel control offscreen');
    await fuel.check();await p.waitForTimeout(1000);await back(p);
    if(await warning(p,/FOB/).count())issue('FOB warning remains');
    let other;
    if(i===8){
     step='next review';
     const prior=posts.length;
     await warning(p,/DEPARTURE .*NOTAM/).tap();
     await p.waitForFunction(()=>document.activeElement?.id==='f9Decision_dep');
     await p.locator(mission+' .mission-review-next').tap();
     await p.waitForFunction(()=>document.activeElement?.id==='f9Decision_dest');
     if(prior!==posts.length)issue('Next recorded a review');
     await back(p);
    }
    if(i===7){step='second device';other=await device(390);await resume(other);await back(other);await p.waitForTimeout(1000);}
    async function review(which){
     step=which+' prompt';
     const re=which==='dep'?/DEPARTURE .*NOTAM/:/DESTINATION .*NOTAM/;
     let b=warning(p,re);const panel=p.locator('#'+ac+'Review_'+which);
     if(!await b.count()&&f9)b=warning(p,/NOTAM \/ RUNWAY/);
     if(await b.count()){await b.tap();await p.waitForTimeout(680);}
     else{issue(which+' alert missing');await p.locator('#opsTabBtn').tap();}
     const record=panel.locator('[data-notam-review="'+which+'"]');
     if(!await record.isVisible()){
      issue(which+' alert misses review');await p.locator('[aria-controls="'+ac+'Review_'+which+'"]').tap();await p.waitForTimeout(550);
     }
     if(!await inView(record))issue(which+' record offscreen');
     step=which+' record';const before=posts.length;
     await record.tap();await p.waitForFunction(kind=>missionReviewRequests.get(kind)?.state!=='saving',which==='dep'?'departure_notam':'destination_notam');await p.waitForTimeout(360);
     if(i===6&&which==='dep'){
      if((await state(p)).dep)issue('failed save appeared recorded');
      await record.tap();await p.waitForFunction(()=>missionReviewRequests.get('departure_notam')?.state!=='saving');await p.waitForTimeout(360);
     }
     if(!(await state(p))[which])issue(which+' did not persist '+String(posts.slice(before)));
     await back(p);if((await state(p))[which]&&await warning(p,re).count())issue(which+' stale TOLD prompt');
    }
    await review('dep');
    if(i===5){
     step='closure';result.landing=await p.locator('#opLandingStatus').innerText();
     result.parse=await p.evaluate(()=>currentNotams.runway_state);if(result.parse!=='CLOSED'||!result.landing.includes('NO-GO'))issue('closure not shown as NO-GO');
     if(!await p.locator('#opLandingStatus').evaluate(e=>e.classList.contains('bad')))issue('closed runway missing red status');
     const stop=p.locator(overall+' button.bad').filter({hasText:'DESTINATION RUNWAY CLOSED'});
     if(!await stop.count())issue('closure absent from stop list');
     else{
      const saved=posts.length;
      await stop.first().tap();
      await p.waitForFunction(()=>document.activeElement?.id==='f50Decision_dest');
      if(posts.length!==saved||(await state(p)).dest)issue('viewing closure changed status');
      await back(p);
     }
    }else if(i!==10)await review('dest');
    if(obstacle&&i!==10){
     step='obstacle';await warning(p,/OBSTACLE NOTAM REVIEW REQUIRED/).tap();await p.waitForTimeout(680);
     if(!await inView(p.locator('#perfObs')))issue('obstacle action offscreen');
     await p.locator('#perfObs').selectOption('true');await p.waitForFunction(()=>missionReviewRequests.get('obstacle_review')?.state!=='saving');await p.waitForTimeout(400);await back(p);
    }
    const before=result.before=await state(p);
    step='recheck';
    if(i===2||i===4){
     const start=requests;refresh=true;changed=i===4;await p.locator('#toldView button[onclick="refreshToldOperationalData()"]').tap();await p.waitForTimeout(1200);await stable(p);
     result.refreshPulls=requests-start;if(result.refreshPulls!==2)issue('refresh pulls '+result.refreshPulls);
    }
    if(i===1||i===6||i===8){await p.reload();await stable(p);}
    if(i===3||i===9){
     result.reopens=[];
     for(let attempt=1;attempt<=2;attempt++){
      step='resume '+attempt;await resume(p);
      const snapshot=await state(p);
      const pending=await p.evaluate(()=>getMissionSyncQueue().filter(x=>x.local_id===window.currentMissionMeta.id).length);
      result.reopens.push({...snapshot,pending});
      if(pending||snapshot.sync!=='synced')issue('upload still pending on resume '+attempt);
      if(snapshot.rwy!==before.rwy||!snapshot.fuel||!snapshot.dep||!snapshot.dest)issue('review or input changed on resume '+attempt);
     }
    }
    if(i===7){await other.locator('#opsTabBtn').tap();await other.waitForTimeout(500);await back(other);await other.waitForTimeout(2400);result.other=await state(other);if(!result.other.dep||!result.other.dest)issue('second device stale');}
    const after=result.after=await state(p);
    if(i===4){
     if(after.dest)issue('new NOTAM did not reopen destination');
     await warning(p,/DESTINATION .*NOTAM/).tap();
     await p.waitForFunction(()=>document.activeElement?.id==='f50Decision_dest');
     if(!/notice list changed/i.test(await p.locator('#f50Review_dest [data-notam-review-note="dest"]').textContent()))issue('missing reason for new review');
    }
    if(before.rwy!==after.rwy)issue('runway changed on resume');
    if(!after.fuel)issue('fuel verification lost');
    if(!after.dep)issue('departure review open');
    if(![4,5,10].includes(i)&&!after.dest)issue('destination review open');
    if([1,2].includes(i)&&!after.obs)issue('obstacle review open');
    if(after.sync!=='synced')issue('sync '+after.sync);
    result.finished=true;
   }catch(e){result.error=step+' '+e.message.slice(0,240);}
   finally{result.posts=posts;for(const c of contexts)await c.close();console.log('TRIP '+JSON.stringify(result));}
  }
  // Isolate each pair. A hung WebKit network process must not invalidate
  // unrelated later trips. Every case must finish with no issues.
  for(let i=0;i<cases.length;i+=2){
   browser=await webkit.launch({headless:true});
   await Promise.all(cases.slice(i,i+2).map((c,k)=>run(c,i+k+1)));
   await browser.close();browser=null;
  }
  console.log('TRIP TOTALS '+JSON.stringify({finished:results.filter(r=>r.finished).length,clean:results.filter(r=>!r.problems.length&&r.finished).length}));
  if(process.env.FLIGHTOPS_TRIP_DIAGNOSTIC!=='1')assert.deepEqual(results.filter(r=>r.error||r.problems.length),[]);
 }finally{
  if(browser)await browser.close();if(child.exitCode===null){const done=once(child,'exit');child.kill();await done;}
  fs.rmSync(temp,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
