'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../public/mission-email-open.js'),'utf8');
const mid='mis_'+'1a'.repeat(12),other='mis_'+'2b'.repeat(12);
const userId='pilot-one',localId='local-target';

async function follow({search='?crewMission='+mid,online=true,user={id:userId},hydrated=true,
  httpStatus=200,remote={},cached={},queue=[],networkError=false}={}){
  const calls={auth:[],hydrate:[],fetch:[],opens:[],alerts:[],replaced:[]};
  const mission={id:mid,status:'draft',revision:7,permissions:{write:true},...remote};
  const draft={id:localId,server_mission_id:mid,server_revision:7,server_permissions:{write:true},
    server_access_user_id:userId,server_sync_state:'synced',...cached};
  const unrelated={...draft,id:'local-other',server_mission_id:other};
  const handlers=[];
  const browser={
    URLSearchParams,URL,AbortController,AbortSignal,setTimeout,clearTimeout,
    location:{search,pathname:'/',hash:''},navigator:{onLine:online},
    history:{replaceState:(_state,_title,url)=>calls.replaced.push(String(url))},
    addEventListener:(type,handler)=>{if(type==='load')handlers.push(handler);},
    alert:text=>calls.alerts.push(String(text)),
    ensureCloudSyncUser:async force=>{calls.auth.push(force);return user;},
    hydrateCloudDrafts:async options=>{calls.hydrate.push(options?.render);return hydrated;},
    fetch:async(url,options)=>{
      calls.fetch.push({url,method:options?.method||'GET',cache:options?.cache,credentials:options?.credentials,redirect:options?.redirect});
      if(networkError)throw new TypeError('Simulated network failure');
      const ok=httpStatus===200;
      return {ok,status:httpStatus,json:async()=>ok?{ok:true,mission}:{ok:false,error:'MISSION_NOT_FOUND'}};
    },
    getMissionDrafts:()=>[unrelated,draft],
    getMissionSyncQueue:()=>queue,
    openDraftFlightPlan:index=>calls.opens.push(index)
  };
  browser.window=browser;
  vm.runInNewContext(source,browser,{filename:'mission-email-open.js'});
  assert.equal(handlers.length,1,'crew link handler must register once');
  await handlers[0]();
  return calls;
}

async function blocked(options){
  const calls=await follow(options);
  assert.deepEqual(calls.opens,[],'must not open a cached or unrelated plan');
  assert.ok(calls.alerts.some(message=>message.trim().length>0),'explain why the link did not open');
  return calls;
}

test('crew link opens only the current matching editable draft after refreshing access',async()=>{
  const calls=await follow({queue:[{local_id:'local-other'}],search:'?crewMission='+mid+'&tab=flights'});
  assert.deepEqual(calls.alerts,[]);
  assert.deepEqual(calls.auth,[true]);
  assert.deepEqual(calls.hydrate,[true]);
  assert.deepEqual(calls.fetch,[{url:'/api/missions/'+mid,method:'GET',cache:'no-store',credentials:'same-origin',redirect:'error'}]);
  assert.deepEqual(calls.opens,[1]);
  assert.deepEqual(calls.replaced,['/?tab=flights']);
});

test('revoked access cannot fall back to the cached draft',async()=>{
  for(const httpStatus of [401,403,404]){
    const calls=await blocked({httpStatus});
    assert.equal(calls.fetch.length,1);
  }
  await blocked({user:null});
  await blocked({cached:{server_access_user_id:'previous-user'}});
});

test('offline, failed refresh and lost connection all keep the draft closed',async()=>{
  const offline=await blocked({online:false});
  assert.deepEqual(offline.fetch,[]);
  await blocked({hydrated:false});
  await blocked({networkError:true});
});

test('read-only access on either server or device prevents opening an editable draft',async()=>{
  await blocked({remote:{permissions:{write:false}}});
  await blocked({cached:{server_permissions:{write:false}}});
});

test('stale, mismatched and archived records do not open',async()=>{
  await blocked({cached:{server_revision:6}});
  await blocked({remote:{id:other}});
  await blocked({remote:{status:'archived'}});
  await blocked({cached:{server_mission_id:other}});
  await blocked({cached:{server_delete_pending:true}});
  await blocked({cached:{completed:true}});
});

test('local changes awaiting sync must not be overwritten',async()=>{
  await blocked({queue:[{local_id:localId}]});
  await blocked({cached:{server_sync_state:'pending'}});
  await blocked({cached:{server_sync_state:'conflict'}});
});

test('invalid crew links are rejected without fetching any mission',async()=>{
  for(const search of ['?crewMission=','?crewMission=bad','?crewMission='+mid+'%2Fother',
    '?crewMission='+mid+'&crewMission='+other,'?crewMission='+mid+'&foreflightMission='+other,'?crewMission='+mid+'&share=data']){
    const calls=await blocked({search});
    assert.deepEqual(calls.fetch,[]);
  }
});

test('normal launch and ForeFlight handoffs are left untouched',async()=>{
  for(const search of ['','?foreflightMission='+mid,'?other=1']){
    const calls=await follow({search});
    for(const [operation,values] of Object.entries(calls))assert.deepEqual(values,[],operation);
  }
});
