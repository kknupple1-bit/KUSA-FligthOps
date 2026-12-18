'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {randomUUID}=require('node:crypto');
const installMissions=require('../mission-service');
const {createMailer}=require('../scripts/invitation-mail.cjs');
const host='flightops.kusaaviation.com',origin='https://'+host;
const missionId='mis_'+'a'.repeat(24);
const env={
  FLIGHTOPS_INVITATION_MAIL_ENABLED:'true',
  FLIGHTOPS_MAIL_TENANT_ID:'11111111-1111-1111-1111-111111111111',
  FLIGHTOPS_MAIL_CLIENT_ID:'22222222-2222-2222-2222-222222222222',
  FLIGHTOPS_MAIL_CLIENT_SECRET:'invented-test-secret'
};

// Exercise the real handlers, SQLite transactions and mailer. No network or disk database.
function fixture(t,{configured=true,authStatus=200,providerStatus=202,afterAuth}={}){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec("CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT UNIQUE,display_name TEXT,status TEXT);"+
    "CREATE TABLE memberships(organization_id TEXT,user_id TEXT,role TEXT);"+
    "CREATE TABLE aircraft(id TEXT PRIMARY KEY,organization_id TEXT,status TEXT);"+
    "CREATE TABLE aircraft_access(user_id TEXT,aircraft_id TEXT,access_role TEXT);"+
    "CREATE TABLE missions(id TEXT PRIMARY KEY,organization_id TEXT,aircraft_id TEXT,owner_user_id TEXT,status TEXT,revision INTEGER,payload_json TEXT,updated_at TEXT);"+
    "CREATE TABLE admin_audit_log(id TEXT PRIMARY KEY,organization_id TEXT,actor_user_id TEXT,target_user_id TEXT,action TEXT,detail_json TEXT,created_at TEXT);"+
    "INSERT INTO aircraft VALUES('a','org','active'),('b','org','active');");
  for(const [name,role,access,aircraft='a',org='org'] of [
    ['sender','pilot','pilot'],['pilot','pilot','pilot'],['manager','aircraft_manager'],['admin','administrator'],
    ['viewer','viewer','pilot'],['read','pilot','viewer'],['other','pilot','pilot','b'],['noaccess','pilot'],
    ['foreign','administrator',null,'a','elsewhere'],['inactive','pilot','pilot'],['invalid','pilot','pilot']
  ]){
    db.prepare('INSERT INTO users VALUES (?,?,?,?)').run(name,name==='invalid'?'x@y.invalid,z@q.invalid':name+'@example.invalid',name,name==='inactive'?'disabled':'active');
    db.prepare('INSERT INTO memberships VALUES(?,?,?)').run(org,name,role);
    if(access)db.prepare('INSERT INTO aircraft_access VALUES(?,?,?)').run(name,aircraft,access);
  }
  db.prepare("INSERT INTO missions VALUES(?,'org','a','admin','draft',7,?,'')").run(missionId,JSON.stringify({notes:'private notes',passengers:['private passenger']}));
  const calls=[];
  const missionMailer=createMailer({env:configured?env:{},request:async(url,opts)=>{
    calls.push({url,opts});
    if(url.startsWith('https://login.microsoftonline.com/')){
      if(afterAuth)await afterAuth(db);
      return {ok:authStatus===200,status:authStatus,json:async()=>({access_token:'private-token'})};
    }
    if(!providerStatus)throw Error('private-provider-message');
    return {status:providerStatus};
  }});
  const routes=new Map();
  const app=Object.fromEntries(['get','post','put','delete'].map(method=>[method,(route,...handlers)=>routes.set(method+' '+route,handlers)]));
  const requireAuth=(req,res,next)=>req.flightopsSession?next():res.status(401).json({ok:false,error:'AUTH_REQUIRED'});
  const install=()=>installMissions(app,{db,requireAuth,isoNow:()=>new Date().toISOString(),missionMailer});
  install();
  const body={request_id:randomUUID(),recipient_id:'pilot',expected_revision:7};
  async function invoke(method,{actor='sender',id=missionId,headers={},change={}}={}){
    const names={host,origin,'x-flightops-action':'mission-email',...headers};
    const req={params:{id},get:key=>names[key.toLowerCase()],body:{...body,...change},
      flightopsSession:actor?{user_id:actor}:null};
    const res={code:200,headers:{},status(code){this.code=code;return this;},set(k,v){this.headers[k]=v;return this;},
      json(data){this.data=JSON.parse(JSON.stringify(data));this.headersSent=true;return this;}};
    const [auth,handler]=routes.get(method+' /api/missions/:id/email'+(method==='get'?'-options':''));
    assert.equal(auth,requireAuth);
    await auth(req,res,()=>handler(req,res));
    return res;
  }
  return {db,calls,body,install,get:args=>invoke('get',args),post:args=>invoke('post',args),
    audit:()=>db.prepare('SELECT * FROM admin_audit_log ORDER BY rowid').all()};
}

test('only active, approved editors can see eligible editors and submit email requests',async t=>{
  const f=fixture(t),res=await f.get();
  assert.equal(res.headers['Cache-Control'],'no-store');
  assert.deepEqual(res.data,{ok:true,configured:true,from:'kusa@kusaaviation.com',reason:null,revision:7,
    recipients:['admin','manager','pilot'].map(id=>({id,display_name:id,email:id+'@example.invalid'}))});
  for(const actor of [null,'viewer','read','other','noaccess','foreign','inactive']){
    for(const run of [f.get,f.post]){
      const rejected=await run({actor});
      assert.ok([401,403,404].includes(rejected.code));
      assert.equal(rejected.data.recipients,undefined);
    }
  }
  for(const recipient_id of ['viewer','read','inactive','noaccess','foreign','other','invalid','no-such-user','external@example.invalid']){
    assert.equal((await f.post({change:{recipient_id}})).data.error,'RECIPIENT_NOT_ELIGIBLE');
  }
  f.db.exec("UPDATE aircraft SET status='inactive' WHERE id='a'");
  assert.equal((await f.post()).code,404);
  assert.equal(f.calls.length,0);
  assert.equal(f.audit().length,0);
});

test('only Live accepts requests with a same-origin explicit action, UUID and current draft',async t=>{
  const f=fixture(t);
  for(const [host,reason] of [['app.preview.airoapp.ai','PREVIEW_EMAIL_DISABLED'],['other.example.invalid','LIVE_EMAIL_ONLY']]){
    const headers={host};
    const options=(await f.get({headers})).data;
    assert.equal(options.configured,false);
    assert.deepEqual(options.recipients,[]);
    assert.equal(options.reason,reason);
    assert.equal((await f.post({headers})).data.error,reason);
  }
  for(const headers of [{origin:'https://elsewhere.invalid'},{origin:undefined},{'x-flightops-action':'invitation'},{'x-flightops-action':undefined}])
    assert.equal((await f.post({headers})).code,403);
  for(const change of [{request_id:'bad'},{recipient_id:'sender'},{email:'external@example.invalid'},{subject:'other'},{message:'other'},{url:'https://elsewhere.invalid'}])
    assert.equal((await f.post({change})).code,400);
  for(const expected_revision of [6,'7',null])
    assert.equal((await f.post({change:{expected_revision}})).data.error,'REVISION_CONFLICT');
  for(const status of ['archived','deleted']){
    f.db.prepare('UPDATE missions SET status=?').run(status);
    for(const run of [f.get,f.post])assert.equal((await run()).data.error,'MISSION_NOT_DRAFT');
  }
  assert.equal(f.calls.length,0);
  assert.equal(f.audit().length,0);
  const disabled=fixture(t,{configured:false});
  assert.equal((await disabled.get()).data.configured,false);
  assert.equal((await disabled.post()).data.error,'MISSION_EMAIL_NOT_CONFIGURED');
  assert.equal(disabled.calls.length,0);
});

test('one fixed sign-in link, minimal audit and no permission, plan or review changes',async t=>{
  const f=fixture(t);
  const snapshot=()=>['missions','aircraft_access','memberships','mission_signoffs'].map(table=>f.db.prepare('SELECT * FROM '+table).all());
  const before=snapshot(),result=await f.post({actor:'manager'});
  assert.equal(result.code,200);
  assert.equal(result.data.status,'accepted');
  assert.match(result.data.message,/Delivery is not confirmed/);
  assert.equal(f.calls.length,2);
  const {url,opts}=f.calls[1],{message,saveToSentItems}=JSON.parse(opts.body);
  assert.equal(url,'https://graph.microsoft.com/v1.0/users/kusa%40kusaaviation.com/sendMail');
  assert.equal(opts.redirect,'error');
  assert.equal(saveToSentItems,true);
  assert.deepEqual(message.toRecipients,[{emailAddress:{address:'pilot@example.invalid'}}]);
  assert.equal(message.body.contentType,'Text');
  assert.deepEqual(message.body.content.match(/https?:\/\/\S+/g),[origin+'/?crewMission='+missionId]);
  assert.match(message.body.content,/Sign in/);
  assert.doesNotMatch(opts.body,/private|invented|manager|invite\.html|token=/i);
  assert.deepEqual(snapshot(),before);
  const entries=f.audit();
  assert.deepEqual(entries.map(x=>x.action),['MISSION_EMAIL_REQUESTED','MISSION_EMAIL_ACCEPTED']);
  for(const event of entries){
    assert.equal(event.actor_user_id,'manager');
    assert.equal(event.target_user_id,'pilot');
    assert.deepEqual(JSON.parse(event.detail_json),{mission_id:missionId,revision:7});
  }
  assert.doesNotMatch(JSON.stringify([entries,result.data]),/@|private|invented/);
});

test('same action is reserved across concurrent calls, restarts and subsequent revision changes',async t=>{
  let release;
  const wait=new Promise(resolve=>{release=resolve;});
  const f=fixture(t,{afterAuth:()=>wait});
  const first=f.post();
  const pending=await f.post({change:{request_id:f.body.request_id.toUpperCase()}});
  assert.equal(pending.code,202);
  assert.equal(pending.data.status,'pending');
  assert.equal(f.calls.length,1);
  release();
  assert.equal((await first).data.status,'accepted');
  f.install();
  f.db.exec('UPDATE missions SET revision=8');
  assert.equal((await f.post()).data.status,'accepted');
  for(const change of [{recipient_id:'admin'},{expected_revision:8}])
    assert.equal((await f.post({change})).data.error,'SEND_REQUEST_CHANGED');
  assert.equal(f.calls.length,2);
  assert.equal(f.audit().length,2);
});

test('provider rejection and uncertain responses are distinct and retry never resends',async t=>{
  for(const [authStatus,providerStatus,status] of [[401,202,'failed'],[200,403,'failed'],[200,408,'uncertain'],[200,500,'uncertain'],[200,0,'uncertain'],[200,200,'uncertain']]){
    const f=fixture(t,{authStatus,providerStatus});
    for(let attempt=0;attempt<2;attempt++){
      const reply=await f.post();
      assert.equal(reply.code,502);
      assert.equal(reply.data.status,status);
      assert.doesNotMatch(JSON.stringify(reply.data),/private|invented/);
    }
    assert.equal(f.calls.length,authStatus===401?1:2);
    assert.equal(f.audit()[1].action,'MISSION_EMAIL_'+status.toUpperCase());
  }
});

test('access, address and draft are checked again after authentication, before dispatch',async t=>{
  for(const change of ["UPDATE users SET status='disabled' WHERE id='sender'","DELETE FROM aircraft_access WHERE user_id='pilot'",
    "UPDATE users SET email='different@example.invalid' WHERE id='pilot'","UPDATE missions SET status='archived'","UPDATE missions SET revision=8"]){
    const f=fixture(t,{afterAuth:db=>db.exec(change)});
    assert.equal((await f.post()).data.status,'failed');
    assert.equal(f.calls.length,1);
    assert.equal(f.audit()[1].action,'MISSION_EMAIL_FAILED');
  }
});

test('audit reservation is mandatory, and a lost completion stays uncertain without a second dispatch',async t=>{
  const f=fixture(t);
  f.db.exec("CREATE TRIGGER block BEFORE INSERT ON admin_audit_log BEGIN SELECT RAISE(ABORT,'no storage'); END;");
  assert.equal((await f.post()).data.error,'MISSION_EMAIL_UNAVAILABLE');
  assert.equal(f.calls.length,0);
  f.db.exec("DROP TRIGGER block; CREATE TRIGGER block BEFORE INSERT ON admin_audit_log WHEN NEW.action='MISSION_EMAIL_ACCEPTED' BEGIN SELECT RAISE(ABORT,'no storage'); END;");
  assert.equal((await f.post()).data.status,'uncertain');
  assert.equal((await f.post()).data.status,'pending');
  f.db.exec("UPDATE admin_audit_log SET created_at='2000-01-01T00:00:00.000Z'");
  assert.equal((await f.post()).data.status,'uncertain');
  assert.equal(f.calls.length,2);
});

test('new requests are rate limited per sender while checking a prior result remains possible',async t=>{
  const f=fixture(t);
  for(let i=0;i<10;i++)assert.equal((await f.post({change:i?{request_id:randomUUID()}:{}})).data.status,'accepted');
  assert.equal((await f.post({change:{request_id:randomUUID()}})).code,429);
  assert.equal((await f.post()).data.status,'accepted');
  assert.equal(f.calls.length,20);
  assert.equal(f.audit().length,20);
});
