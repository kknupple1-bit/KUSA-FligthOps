'use strict';
const crypto=require('node:crypto');
const {createMailer,ORIGIN,validMissionEmail}=require('./scripts/invitation-mail.cjs');
const {reviewPlanKey}=require('./public/review-basis');
const reviewBasis=(payload,kind)=>crypto.createHash('sha256').update(reviewPlanKey(payload,kind)).digest('hex');

// Aircraft assignment, rather than creator identity, controls mission visibility.
module.exports = function installMissions(app, {db, requireAuth, id, isoNow, missionMailer=createMailer()}) {
  db.exec(`CREATE TABLE IF NOT EXISTS mission_signoffs (
    id TEXT PRIMARY KEY, mission_id TEXT NOT NULL REFERENCES missions(id),
    revision INTEGER NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL, outcome TEXT NOT NULL, context_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  ); CREATE INDEX IF NOT EXISTS mission_signoffs_revision_idx ON mission_signoffs(mission_id,revision);
  CREATE INDEX IF NOT EXISTS missions_aircraft_status_idx ON missions(aircraft_id,status,updated_at);`);
  function permissions(user, row) {
    const access=db.prepare(`SELECT m.role,aa.access_role FROM aircraft a
      JOIN memberships m ON m.organization_id=a.organization_id AND m.user_id=?
      LEFT JOIN aircraft_access aa ON aa.aircraft_id=a.id AND aa.user_id=m.user_id
      WHERE a.id=? AND a.organization_id=? AND a.status='active'`).get(user,row.aircraft_id,row.organization_id);
    const manager=!!access&&['administrator','aircraft_manager'].includes(access.role);
    const read=manager||!!access?.access_role;
    const write=read&&(manager||(access.role==='pilot'&&['pilot','aircraft_manager','administrator'].includes(access.access_role)));
    return {read,write,manage:manager,delete:write&&(manager||row.owner_user_id===user)};
  }
  function safe(row,user) {
    const value={...row,payload:JSON.parse(row.payload_json)};delete value.payload_json;
    value.local_mission_id=value.payload.local_mission_id||null;
    value.registration=db.prepare('SELECT registration FROM aircraft WHERE id=?').get(row.aircraft_id).registration;
    value.scope='aircraft';value.permissions=permissions(user,row);
    const currentBasis=new Map();
    const historicalBasis=new Map();
    function validReviewBasis(signoff,context){
      const kind=signoff.kind,key=signoff.revision+':'+kind;
      if(!currentBasis.has(kind))currentBasis.set(kind,reviewBasis(value.payload,kind));
      const basis=currentBasis.get(kind);
      if(context._plan_basis===basis)return true;
      // Re-evaluate authenticated, server-stamped legacy reviews against their
      // immutable revision when canonical metadata rules improve. No signoff is
      // invented, copied to a different pilot, or detached from its original plan.
      if(!/^[a-f0-9]{64}$/.test(context._plan_basis||''))return false;
      if(!historicalBasis.has(key)){
        const original=db.prepare('SELECT payload_json FROM mission_revisions WHERE mission_id=? AND revision=?').get(row.id,signoff.revision);
        historicalBasis.set(key,original?reviewBasis(JSON.parse(original.payload_json),kind):null);
      }
      return historicalBasis.get(key)===basis;
    }
    value.signoffs=db.prepare(`SELECT s.*,u.display_name FROM mission_signoffs s JOIN users u ON u.id=s.user_id WHERE mission_id=? ORDER BY created_at,id`).all(row.id).map(s=>{
      const context=JSON.parse(s.context_json);
      const result={...s,context,current:s.revision===row.revision,
        valid_for_plan:validReviewBasis(s,context),validated_revision:row.revision};delete result.context_json;return result;
    });
    return value;
  }
  function get(req,res,action='read') {
    const row=db.prepare('SELECT * FROM missions WHERE id=?').get(req.params.id);
    if(!row||!permissions(req.flightopsSession.user_id,row).read){res.status(404).json({ok:false,error:'MISSION_NOT_FOUND'});return null;}
    if(!permissions(req.flightopsSession.user_id,row)[action]){res.status(403).json({ok:false,error:'MISSION_ACCESS_DENIED'});return null;}
    return row;
  }
  function expected(req,res,row) {
    if(!Number.isInteger(req.body?.expected_revision)||req.body.expected_revision!==row.revision){
      res.status(409).json({ok:false,error:'REVISION_CONFLICT',current_revision:row.revision});return false;
    }return true;
  }
  function transaction(fn) {db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}
  function revision(row,user,payload) {
    db.prepare('INSERT INTO mission_revisions(id,mission_id,revision,user_id,payload_json,created_at) VALUES(?,?,?,?,?,?)').run(id('rev'),row.id,row.revision,user,JSON.stringify(payload),isoNow());
  }
  function reply(req,res,row,status=200){return res.status(status).json({ok:true,mission:safe(row,req.flightopsSession.user_id)});}
  app.get('/api/missions',requireAuth,(req,res)=>{
    const status=String(req.query.status||'draft');
    if(!['draft','archived','deleted'].includes(status))return res.status(400).json({ok:false,error:'INVALID_STATUS'});
    // Return every authorized plan, including deletion markers for offline clients.
    const missions=db.prepare('SELECT * FROM missions WHERE status=? ORDER BY updated_at DESC').all(status)
      .filter(row=>permissions(req.flightopsSession.user_id,row).read).map(row=>safe(row,req.flightopsSession.user_id));
    res.json({ok:true,missions});
  });
  app.post('/api/missions',requireAuth,(req,res)=>transaction(()=>{
    const aircraft=db.prepare('SELECT * FROM aircraft WHERE id=?').get(String(req.body?.aircraft_id||''));
    const user=req.flightopsSession.user_id;
    if(!aircraft||!permissions(user,{aircraft_id:aircraft.id,organization_id:aircraft.organization_id}).write)
      return res.status(403).json({ok:false,error:'AIRCRAFT_ACCESS_DENIED'});
    const payload=req.body?.payload;
    if(!payload||typeof payload!=='object'||Array.isArray(payload))return res.status(400).json({ok:false,error:'INVALID_PAYLOAD'});
    const local=String(payload.local_mission_id||'').trim();
    if(local.length>200)return res.status(400).json({ok:false,error:'INVALID_CLIENT_ID'});
    const existing=local&&db.prepare("SELECT * FROM missions WHERE owner_user_id=? AND aircraft_id=? AND json_extract(payload_json,'$.local_mission_id')=?").get(user,aircraft.id,local);
    if(existing){if(existing.status==='deleted')return res.status(410).json({ok:false,error:'MISSION_DELETED'});
      return res.json({ok:true,reused:true,mission:safe(existing,user)});}
    const mid=id('mis'),now=isoNow(),b=req.body;
    db.prepare(`INSERT INTO missions(id,organization_id,aircraft_id,owner_user_id,trip_number,status,revision,mission_date,departure,destination,alternate,payload_json,created_at,updated_at)
      VALUES(?,?,?,?,?,'draft',1,?,?,?,?,?,?,?)`).run(mid,aircraft.organization_id,aircraft.id,user,b.trip_number||null,b.mission_date||null,b.departure||null,b.destination||null,b.alternate||null,JSON.stringify(payload),now,now);
    const row=db.prepare('SELECT * FROM missions WHERE id=?').get(mid);revision(row,user,payload);return reply(req,res,row,201);
  }));
  app.get('/api/missions/:id',requireAuth,(req,res)=>{const row=get(req,res);if(row)reply(req,res,row);});
  // Email delivers a pointer to an existing draft only. Access is always checked
  // by the normal aircraft-scoped mission service, including when a link is opened.
  function mailStatus(req){
    const host=String(req.get('host')||'').toLowerCase(),{configured,from}=missionMailer.status();
    const reason=host.includes('.preview.')?'PREVIEW_EMAIL_DISABLED':
      'https://'+host.replace(/:443$/,'')!==ORIGIN?'LIVE_EMAIL_ONLY':
      !configured?'MISSION_EMAIL_NOT_CONFIGURED':null;
    return {configured:!reason,from,reason};
  }
  function activeEditor(uid,row){
    const u=db.prepare("SELECT id,display_name,email FROM users WHERE id=? AND status='active'").get(uid);
    return u&&permissions(uid,row).write?u:null;
  }
  function emailDraft(req,res){
    const row=get(req,res,'write');if(!row)return;
    if(row.status!=='draft'){res.status(409).json({ok:false,error:'MISSION_NOT_DRAFT'});return;}
    if(!activeEditor(req.flightopsSession.user_id,row)){res.status(403).json({ok:false,error:'MISSION_ACCESS_DENIED'});return;}
    return row;
  }
  app.get('/api/missions/:id/email-options',requireAuth,(req,res)=>{
    res.set('Cache-Control','no-store');
    const row=emailDraft(req,res);if(!row)return;
    const mail=mailStatus(req),actor=req.flightopsSession.user_id;
    const recipients=mail.configured?db.prepare(`SELECT u.id,u.display_name,u.email FROM users u
      JOIN memberships m ON u.id=m.user_id WHERE m.organization_id=? AND u.id<>? AND u.status='active'
      ORDER BY u.display_name COLLATE NOCASE,u.id`).all(row.organization_id,actor)
      .filter(u=>validMissionEmail(u.email)&&permissions(u.id,row).write):[];
    res.json({ok:true,...mail,revision:row.revision,recipients});
  });
  function delivery(res,status){
    const messages={
      accepted:'Microsoft 365 accepted the email for sending. Delivery is not confirmed.',
      pending:'The email request is pending. Check its status before sending again.',
      uncertain:'The send result is unknown. Check Sent Items or confirm receipt before sending again.',
      failed:'The email could not be sent. Refresh the draft and check aircraft access before retrying.'
    };
    return res.status(status==='accepted'?200:status==='pending'?202:502)
      .json({ok:status==='accepted'||status==='pending',status,message:messages[status]});
  }
  app.post('/api/missions/:id/email',requireAuth,async(req,res)=>{
    res.set('Cache-Control','no-store');
    let reserved=false;
    try{
      const row=emailDraft(req,res);if(!row)return;
      const mail=mailStatus(req);
      if(!mail.configured)return res.status(mail.reason==='MISSION_EMAIL_NOT_CONFIGURED'?503:409).json({ok:false,error:mail.reason});
      if(req.get('X-FlightOps-Action')!=='mission-email'||req.get('Origin')!==ORIGIN)
        return res.status(403).json({ok:false,error:'ACTION_REQUIRED'});
      const body=req.body||{},actor=req.flightopsSession.user_id;
      const {recipient_id:target,request_id:requestId}=body;
      if(typeof requestId!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId)||
         typeof target!=='string'||!target||target===actor||
         Object.keys(body).some(k=>!['request_id','recipient_id','expected_revision'].includes(k)))
        return res.status(400).json({ok:false,error:'INVALID_MISSION_EMAIL_REQUEST'});
      const recipient=activeEditor(target,row);
      if(!recipient||!validMissionEmail(recipient.email))return res.status(403).json({ok:false,error:'RECIPIENT_NOT_ELIGIBLE'});
      // Two append-only audit events per send. The deterministic primary key
      // reserves one actor/request pair across restarts and concurrent workers.
      const key='mission_email_'+crypto.createHash('sha256').update(JSON.stringify([actor,requestId.toLowerCase()])).digest('hex');
      const detail=JSON.stringify({mission_id:row.id,revision:body.expected_revision});
      function audit(suffix,action){
        db.prepare(`INSERT INTO admin_audit_log(id,organization_id,actor_user_id,target_user_id,action,detail_json,created_at)
          VALUES(?,?,?,?,?,?,?)`).run(key+suffix,row.organization_id,actor,target,'MISSION_EMAIL_'+action,detail,isoNow());
      }
      const proceed=transaction(()=>{
        const prior=db.prepare('SELECT * FROM admin_audit_log WHERE id=?').get(key);
        if(prior){
          if(prior.target_user_id!==target||prior.detail_json!==detail||prior.organization_id!==row.organization_id)
            return res.status(409).json({ok:false,error:'SEND_REQUEST_CHANGED'});
          const end=db.prepare('SELECT action FROM admin_audit_log WHERE id=?').get(key+'_result');
          const pending=Date.now()-Date.parse(prior.created_at)<60000?'pending':'uncertain';
          return delivery(res,end?end.action.slice('MISSION_EMAIL_'.length).toLowerCase():pending);
        }
        if(!expected(req,res,row))return;
        const recent=db.prepare("SELECT COUNT(*) n FROM admin_audit_log WHERE actor_user_id=? AND action='MISSION_EMAIL_REQUESTED' AND created_at>?")
          .get(actor,new Date(Date.now()-60000).toISOString()).n;
        if(recent>=10)return res.status(429).json({ok:false,error:'MISSION_EMAIL_LIMIT'});
        audit('','REQUESTED');return true;
      });
      if(proceed!==true)return;
      reserved=true;
      const beforeSend=()=>{
        const current=db.prepare('SELECT * FROM missions WHERE id=?').get(row.id);
        return current?.status==='draft'&&current.revision===row.revision&&current.aircraft_id===row.aircraft_id&&
          current.organization_id===row.organization_id&&!!activeEditor(actor,current)&&
          activeEditor(target,current)?.email===recipient.email;
      };
      let status;
      try{
        const receipt=await missionMailer.sendMission({email:recipient.email,missionId:row.id,beforeSend});
        status=receipt?.status==='accepted'?'accepted':'uncertain';
      }catch(e){status=e?.uncertain===false?'failed':'uncertain';}
      audit('_result',status.toUpperCase());
      return delivery(res,status);
    }catch{
      if(res.headersSent)return;
      if(reserved)return delivery(res,'uncertain');
      res.status(503).json({ok:false,error:'MISSION_EMAIL_UNAVAILABLE',message:'Email request could not be saved. No email was sent.'});
    }
  });
  app.get('/api/missions/:id/revisions',requireAuth,(req,res)=>{
    const row=get(req,res);if(!row)return;
    res.json({ok:true,revisions:db.prepare('SELECT * FROM mission_revisions WHERE mission_id=? ORDER BY revision').all(row.id).map(r=>{
      const result={...r,payload:JSON.parse(r.payload_json)};delete result.payload_json;return result;
    })});
  });
  app.put('/api/missions/:id',requireAuth,(req,res)=>transaction(()=>{
    const row=get(req,res,'write');if(!row)return;
    if(row.status==='deleted')return res.status(410).json({ok:false,error:'MISSION_DELETED'});
    if(row.status!=='draft')return res.status(409).json({ok:false,error:'MISSION_NOT_DRAFT'});
    if(!expected(req,res,row))return;
    const b=req.body,p=b.payload;
    if(!p||typeof p!=='object'||Array.isArray(p))return res.status(400).json({ok:false,error:'INVALID_PAYLOAD'});
    // Client retry identity and aircraft are immutable, even for another editor.
    const prior=JSON.parse(row.payload_json);p.local_mission_id=prior.local_mission_id;
    if(prior.foreflight_import)p.foreflight_import=prior.foreflight_import;
    const comparable=value=>{
      const copy=JSON.parse(JSON.stringify(value));delete copy.local_updated_at;
      // Cache bookkeeping is regenerated on every browser capture. The cached
      // operational data itself remains revision-controlled.
      if(copy.state?.offline_mission_package)delete copy.state.offline_mission_package.saved_at;
      const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
      return JSON.stringify(canonical(copy));
    };
    const sameMetadata=['trip_number','mission_date','departure','destination','alternate'].every(k=>(b[k]??row[k])===row[k]);
    if(sameMetadata&&comparable(p)===comparable(prior))return reply(req,res,row);
    db.prepare(`UPDATE missions SET trip_number=?,mission_date=?,departure=?,destination=?,alternate=?,payload_json=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?`)
      .run(b.trip_number??row.trip_number,b.mission_date??row.mission_date,b.departure??row.departure,b.destination??row.destination,b.alternate??row.alternate,JSON.stringify(p),isoNow(),row.id,row.revision);
    const updated=db.prepare('SELECT * FROM missions WHERE id=?').get(row.id);revision(updated,req.flightopsSession.user_id,p);return reply(req,res,updated);
  }));
  for(const action of ['archive','delete']){
    const method=action==='archive'?'post':'delete',route='/api/missions/:id'+(action==='archive'?'/archive':'');
    app[method](route,requireAuth,(req,res)=>transaction(()=>{
      const row=get(req,res,action==='delete'?'delete':'write');if(!row)return;
      const target=action==='archive'?'archived':'deleted';
      if(row.status===target)return action==='delete'?res.json({ok:true,deleted:true,mission_id:row.id}):reply(req,res,row);
      if(row.status==='deleted')return res.status(410).json({ok:false,error:'MISSION_DELETED'});
      if(!expected(req,res,row))return;
      const now=isoNow();
      db.prepare('UPDATE missions SET status=?,revision=revision+1,updated_at=?,archived_at=? WHERE id=? AND revision=?').run(target,now,action==='archive'?now:row.archived_at,row.id,row.revision);
      const updated=db.prepare('SELECT * FROM missions WHERE id=?').get(row.id);revision(updated,req.flightopsSession.user_id,JSON.parse(row.payload_json));
      return action==='delete'?res.json({ok:true,deleted:true,mission_id:row.id}):reply(req,res,updated);
    }));
  }
  app.post('/api/missions/:id/signoffs',requireAuth,(req,res)=>transaction(()=>{
    const row=get(req,res,'write');if(!row)return;
    if(row.status==='deleted')return res.status(410).json({ok:false,error:'MISSION_DELETED'});
    if(!expected(req,res,row))return;
    const {kind,outcome,context}=req.body;
    if(!['pilot_review','departure_notam','destination_notam','obstacle_review'].includes(kind)||!['reviewed_no_conflict','conflict','reviewed_restriction'].includes(outcome)||!context||typeof context!=='object'||Array.isArray(context))
      return res.status(400).json({ok:false,error:'INVALID_SIGNOFF'});
    // A full notice list and the obstacle subset can exceed 64k even on a
    // routine flight. Keep the submitted evidence intact, within the 1 MB parser limit.
    if(Buffer.byteLength(JSON.stringify(context),'utf8')>384*1024)
      return res.status(413).json({ok:false,error:'REVIEW_TOO_LARGE'});
    // Signer, timestamp and revision come from authenticated server state.
    const trustedContext={...context,_plan_basis:reviewBasis(JSON.parse(row.payload_json),kind)};
    db.prepare('INSERT INTO mission_signoffs VALUES(?,?,?,?,?,?,?,?)').run(id('sig'),row.id,row.revision,req.flightopsSession.user_id,kind,outcome,JSON.stringify(trustedContext),isoNow());
    return reply(req,res,row,201);
  }));
};
