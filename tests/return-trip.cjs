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
  // Interact with actual form controls. In-page evaluation only reads diagnostics.
  const cases=[
   ['KBPT','KDTO',834,'20 min · unchanged'],
   ['KDTO','KROG',390,'20 min · alternate dewpoint only'],
   ['KHII','KAIZ',834,'20 min · new destination notice'],
   ['KBPT','KDAL',390,'20 min · destination wind changed'],
   ['KDAL','KIAH',834,'20 min · 900B unchanged'],
   ['KIAH','KNEW',390,'20 min · 900B destination dewpoint only']
  ];
  const results=[];
  async function run([dep,dest,width,title],i){
   const f9=i>=5,ac=f9?'f9':'f50',mission=f9?'#f900bmissionView':'#opsView',overall=f9?'#f9ToldOverall':'#toldOverall';
   const result={i,dep,dest,width,title,problems:[]};results.push(result);
   let step='launch',requests=0,posts=[],refresh=false,failSave=false,changed=false;
   const contexts=[],obstacle=!f9;
   const issue=msg=>{if(!result.problems.includes(msg))result.problems.push(msg);};
   let later=false;const start=new Date();start.setUTCHours(14,0,0,0);const obsTime=new Date(start.getTime()-120000).toISOString();
   const airport=icao=>({icao,airport:{ident:icao,name:'Synthetic '+icao,elevation_ft:0},pressure_altitude_ft:0,density_altitude_ft:0,temperature_c:15,oat_c:15,altimeter_inhg:29.92,
    metar:{icao,raw:icao+' SYNTHETIC',obs_time:later?new Date(Date.parse(obsTime)+1200000).toISOString():obsTime,temp_c:15,dewpoint_c:later&&(i===2&&icao==='KACT'||i===6&&icao===dest)?11:10,altimeter_hpa:1013.25,wind_dir:120,wind_kt:later&&i===4&&icao===dest?12:0},taf:{raw:''},
    runways:[{runway_id:'12/30',length_ft:10000,width_ft:150,heading:120,le_ident:'12',he_ident:'30',le_heading_degT:120,he_heading_degT:300,surface:'ASPH',wind_components:{headwind_kt:0,tailwind_kt:0,crosswind_kt:0}}]});
   function notices(icao){
    return [{raw:'!'+icao+' RWY 12/30 RWY END ID LGT U/S'},...(obstacle&&icao===dep?[{raw:'!'+dep+' OBST TOWER LGT U/S'}]:[]),...(changed&&icao===dest?[{raw:'!'+dest+' RWY 12/30 NEW LIGHT OUTAGE'}]:[])];
   }
   async function device(w){
    const context=await browser.newContext({viewport:{width:w,height:w<500?844:1194},isMobile:true,hasTouch:true,serviceWorkers:'block'});
    contexts.push(context);
    await context.addCookies([{name:cookie[0],value:cookie[1],url:base}]);
    await context.route('**/*',async route=>{
     const req=route.request(),u=new URL(req.url());if(u.origin!==base)return route.abort();
     const json=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
     if(u.pathname==='/api/mission')return json({ok:true,departure:airport(dep),destination:airport(dest),alternate:airport("KACT")});
     if(u.pathname.startsWith('/api/airports/')){const ident=u.pathname.split('/').pop();return json({ok:true,airport:{ident,name:'Synthetic '+ident}});}
     if(u.pathname==='/api/notams'){
      requests++;if(refresh&&i===2)await delay(430);
      return json({ok:true,source:'SYNTHETIC TEST',items:notices(u.searchParams.get('icao')),checked_at:new Date(start.getTime()+(later?1200000:0)).toISOString()});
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
    await p.addInitScript(instant=>{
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
    fuel:document.querySelector(window.currentMissionMeta.aircraft==='F900B'?'#f9mFOBVerified':'#fobVerified').checked,sync:findLocalMissionRecord(window.currentMissionMeta.id)?.server_sync_state}));
   const inView=loc=>loc.evaluate(e=>{const r=e.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight+1&&r.width>0&&e.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));});
   const back=async p=>{await p.locator(mission+' .mission-told-float').tap();await p.locator(overall).waitFor();await p.waitForTimeout(480);};
   const warning=(p,re)=>p.locator(overall+' button').filter({hasText:re}).first();
   const resume=async p=>{
    await p.locator('#archiveTabBtn').tap();
    const b=p.locator('.archive-item').filter({hasText:dep+' → '+dest}).getByRole('button',{name:'Resume Draft'}).first();
    await b.waitFor();await p.waitForLoadState('networkidle',{timeout:20000});await b.click();await p.locator(mission).waitFor();await stable(p);
   };
   try{
    const p=await device(width);result.ui=p;
    step='new trip';await p.locator('#homeView button[onclick="openNewTripForm()"]').tap();
    await p.locator('#homeAircraft').selectOption(f9?'F900B':'N33AP');
    for(const [id,value] of Object.entries({homeDep:dep,homeDest:dest,homeAlt:"KACT",homeFOB:f9?'12000':'9000',homeMissionFuel:'3000'}))await p.locator('#'+id).fill(value);
    await p.locator('#newtripView button[onclick="startNewTrip()"]').tap();await stable(p);
    result.loadPulls=requests;
    if(requests>2)issue('extra lookups on start');
    step='fuel';await p.locator(f9?'#f9mFOBVerified':'#fobVerified').check();await p.waitForTimeout(1100);
    for(const which of ['dep','dest']){
     step='review '+which;
     await p.locator('[aria-controls="'+ac+'Review_'+which+'"]').first().click();
     const action=p.locator('#'+ac+'Review_'+which+' [data-notam-review="'+which+'"]');
     await p.waitForTimeout(720);await action.click();await p.waitForFunction(which=>missionNotamReviewed(which),which);
    }
    if(obstacle){
     step='obstacle';await back(p);await warning(p,/OBSTACLE NOTAM REVIEW REQUIRED/).tap();
     await p.locator('#perfObs').selectOption('true');await p.waitForFunction(()=>individualObstacleDisposition()===true);
    }
    await back(p);await p.waitForTimeout(1200);
    const snapshot=async()=>({...await state(p),...await p.evaluate(id=>({
      gates:document.querySelector(id).innerText.slice(0,300),rev:findLocalMissionRecord(window.currentMissionMeta.id)?.server_revision,
      saved:findLocalMissionRecord(window.currentMissionMeta.id)?.server_signoffs?.length,mid:window.currentMissionMeta.id
    }),overall)});
    const before=result.before=await snapshot();assert(before.dep&&before.dest&&before.fuel&&(!obstacle||before.obs));
    step='return';const savedPosts=posts.length;
    later=true;changed=i===3;
    await p.evaluate(()=>{window.elapsedTestMinutes=20;});
    await resume(p);await back(p);await p.waitForTimeout(1200);
    const after=result.after=await snapshot();
    if(after.mid!==before.mid||after.saved!==before.saved||posts.length!==savedPosts)issue('draft or signoff history changed');
    if(!after.fuel||after.sync!=='synced')issue('fuel or sync');
    if(!after.dep)issue('departure reopened');
    if(obstacle&&!after.obs)issue('obstacle reopened');
    if([3,4].includes(i)?after.dest:!after.dest)issue('wrong destination status');
    result.finished=true;
   }catch(e){result.error=step+' '+e.message.slice(0,240);}
   finally{if(result.error&&result.ui)result.screen=await result.ui.evaluate(()=>[activePlatformView,window.currentMissionMeta?.aircraft,window.currentMissionMeta?.id,$('dep').value,$('dest').value,document.activeElement?.id,document.querySelector('[data-notam-review-note="dep"]')?.textContent?.slice(0,130)]).catch(()=>[]);delete result.ui;result.posts=posts;for(const c of contexts)await c.close();console.log('TRIP '+JSON.stringify(result));}
  }
  // Isolate each pair. A hung WebKit network process must not invalidate
  // unrelated later trips. All ten results remain mandatory.
  for(let i=0;i<cases.length;i+=2){
   browser=await webkit.launch({headless:true});
   await Promise.all(cases.slice(i,i+2).map((c,k)=>run(c,i+k+1)));
   await browser.close();browser=null;
  }
  console.log('TRIP TOTALS '+JSON.stringify({finished:results.filter(r=>r.finished).length,clean:results.filter(r=>!r.problems.length&&r.finished).length}));
  assert.deepEqual(results.filter(r=>r.error||!r.finished),[]);
 }finally{
  if(browser)await browser.close();if(child.exitCode===null){const done=once(child,'exit');child.kill();await done;}
  fs.rmSync(temp,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
