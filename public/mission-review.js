'use strict';
// Navigation opens the review only. Existing evaluation functions control status.
function openMissionGateReview(aircraft,kind){
 const detail=document.getElementById(aircraft+'Review_'+kind);
 if(!detail)return;
 detail.open=true;
 detail.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
 detail.querySelector('summary').focus({preventScroll:true});
}
function syncMissionNotamGate(id,which){
 const el=document.getElementById(id);if(!el)return;
 const report=which==='dep'?departureNotams:currentNotams;
 const checked=report.status==='CHECKED',closed=checked&&report.runway_state==='CLOSED';
 const kind=which==='dep'?'departure_notam':'destination_notam',context=missionNotamContext(which),review=currentIndividualReview(kind,context),crewReview=currentCrewReview(kind,context),request=missionReviewRequests.get(kind),crewConflict=crewReview?.outcome==='conflict';
 const automatic=checked&&missionNotamAutomatic(which),reviewed=checked&&(automatic||missionNotamReviewed(which)),unresolved=checked&&report.runway_state==='RESTRICTED'&&!Number.isFinite(report.usable_length_ft);
 el.textContent=closed?'CHECKED • CLOSED':crewConflict?'CREW CONFLICT • BLOCKING':unresolved?'RESTRICTION UNRESOLVED':automatic?'CHECKED • NO RUNWAY IMPACT':reviewed?'REVIEWED':checked?'PILOT REVIEW REQUIRED':report.status==='UNAVAILABLE'?'NOT AVAILABLE':report.status==='CHECKING'?'CHECKING…':'NOT CHECKED';
 el.className=closed||crewConflict?'bad':reviewed&&!unresolved?'ok':'warn';
 const saving=request?.state==='saving',error=request?.key===JSON.stringify(context)&&request.state==='error'?request.error:null;
 document.querySelectorAll?.('[data-notam-review="'+which+'"]').forEach(button=>{button.hidden=automatic;button.disabled=saving||!!review;button.textContent=saving?'Saving review…':review?'Review recorded ✓':crewReview?'Add my acknowledgment':'Record my NOTAM review';});
 document.querySelectorAll?.('[data-notam-review-note="'+which+'"]').forEach(note=>{
  note.className='small '+(error||crewConflict?'bad':crewReview&&!closed&&!unresolved?'ok':'warn');
  note.textContent=saving?'Saving your draft and individual review…':error?'Review not recorded: '+error:review?'Review recorded for these mission inputs and notices. '+(closed||unresolved?'The runway closure or unresolved restriction remains blocking.':'Other weather, obstacle, fuel and performance gates still apply.'):automatic?'Current notices were automatically screened as having no selected-runway performance impact. They remain visible below; no separate pilot disposition was recorded or required.':previousReviewNotice(kind)+'Pilot review is required for a possible operational impact or an unclassified notice. Your review is tied to your name, mission revision, runway and current notices. Hard stops remain in effect.';
  if(!review&&crewReview&&!error&&!saving)note.textContent=crewConflict?'A crew conflict is recorded. The shared gate remains blocking. Your individual acknowledgment has not been recorded.':'The shared crew review is recorded for these inputs and notices. Your individual acknowledgment has not been recorded; you may add it without reopening the shared gate.';
  const crew=missionCrewReviewNotice(kind,context);if(crew)note.append(document.createTextNode(' '+crew));
  appendTripDateReviewAction(note);
 });
}
function appendTripDateReviewAction(note){
 const pending=typeof pendingTripDateChange==='function'&&pendingTripDateChange();
 let help=note.nextElementSibling?.classList.contains('trip-date-review-help')?note.nextElementSibling:null;
 if(!pending){if(help)help.hidden=true;return;}
 // Keep the action outside the frequently refreshed status text so a screen
 // update cannot replace the button between touch-down and activation.
 if(!help){
  help=document.createElement('div');help.className='trip-date-review-help small warn';
  const text=document.createElement('p');text.textContent='An unsaved trip date is blocking reviews. In Mission Setup, Apply Date saves your edit; Cancel keeps the saved date. Then return here and record your review.';
  const button=document.createElement('button');button.type='button';button.textContent='Go to trip date';
  button.addEventListener('click',()=>{const f9=window.currentMissionMeta?.aircraft==='F900B';missionAttentionNavigate(f9?'f9MissionSetupSection':'missionSetupSection',f9?'f9mTripDate':'activeTripDate',f9?'F900B':'N33AP');});
  help.append(text,button);note.after(help);
 }
 help.hidden=false;
}
// Conservative automatic screening is separate from an individual pilot signoff.
// Unknown notices, obstacles, selected-runway issues and all restrictions remain exceptions.
function missionNotamAutomatic(which){
 const report=which==='dep'?departureNotams:currentNotams,runway=selectedRunwayObj(which);
 if(report.status!=='CHECKED'||report.runway_state!=='OPEN'||!runway?.runway_id||!Array.isArray(report.items))return false;
 if(currentCrewReview(which==='dep'?'departure_notam':'destination_notam',missionNotamContext(which))?.outcome==='conflict')return false;
 return report.items.every(item=>{
  const raw=String(item?.raw||item?.text||item?.message||'').toUpperCase().replace(/\s+/g,' ').trim();
  if(!raw)return false;
  const text=raw.includes(' E) ')?raw.split(' E) ').slice(1).join(' E) '):raw;
  if(/\b(?:AD|AERODROME|AIRPORT)\s+(?:CLSD|CLOSED|RESTRICTED)\b/.test(text))return false;
  if(/\b(?:OBST|OBSTACLE|CRANE|TOWER|WIP|CONSTRUCTION|WORK|WILDLIFE|HAZARD|UNSAFE|INCursion|CONTAMINATED)\b/i.test(text))return false;
  const subject=text.match(/\b(TWY|TAXIWAY|APRON|RAMP|RWY|RUNWAY|AD|AERODROME|AIRPORT|NAV|IAP|SID|STAR|SVC|COM)\b/)?.[1];
  if(['TWY','TAXIWAY','APRON','RAMP'].includes(subject))return /\b(?:CLSD|CLOSED)\b/.test(text);
  const runwayRefs=Array.from(text.matchAll(/\b(?:RWY|RUNWAY)\s+([0-9]{1,2}[LCR]?(?:\/[0-9]{1,2}[LCR]?)?)(?=\b|\s)/g));
  return ['RWY','RUNWAY'].includes(subject)&&runwayRefs.length===1&&!/\b(?:AND|ALL|BOTH)\b|,/.test(text)&&typeof selectedRunwayMention==='function'&&!selectedRunwayMention(text,runway.runway_id);
 });
}
function missionNotamAssessmentSatisfied(which){return missionNotamAutomatic(which)||missionNotamReviewed(which);}
// Acknowledgments are never taken from another pilot's mission payload.
const individualMissionReviews=new Map();
const missionReviewRequests=new Map();
function missionNotamContext(which){
 const report=which==='dep'?departureNotams:currentNotams;
 const runway=selectedRunwayObj(which);
 return {mission_id:window.currentMissionMeta?.id,airport:cleanICAO($(which==='dep'?'dep':'dest')?.value||''),
  runway:runway?.runway_id||null,checked_at:report.checked_at,status:report.status,
  runway_state:report.runway_state,usable_length_ft:report.usable_length_ft,
  items:report.items||[],obstacle_items:which==='dep'?(departureObstacleReview?.items||[]):[],
  inputs:Object.fromEntries(['captWt','foWt','fuel','taxiFuel','missionFuel','toConfig','toAntiIce','toRunwayCondition','f9mCaptainWt','f9mFOWt','f9mFOB','f9mTaxiFuel','f9mMissionFuel','f9mToConfig','f9mToAI','f9mToSurface'].map(id=>[id,$(id)?.value])),
  ...(typeof KUSAReviewBasis!=='undefined'&&typeof captureCurrentPlanState==='function'?{operating_inputs:KUSAReviewBasis.stateInputs(window.currentMissionMeta?.aircraft==='F900B'?captureF900BPlanState({synchronize:false}):captureCurrentPlanState())}:{})};
}
function reviewContextKey(context){return typeof KUSAReviewBasis!=='undefined'?KUSAReviewBasis.contextKey(context):JSON.stringify(context);}
function individualReviewKey(kind,context){return JSON.stringify([cloudSyncUser?.id,kind,reviewContextKey(context)]);}
function currentIndividualReview(kind,context){
 const record=findLocalMissionRecord(window.currentMissionMeta?.id);
 const usable=review=>kind!=='obstacle_review'||review?.outcome==='conflict'||context.status==='CHECKED';
 const matches=review=>review&&usable(review)&&review.user_id===cloudSyncUser?.id&&review.kind===kind&&reviewContextKey(review.context||context)===reviewContextKey(context)&&
  (review.revision===record?.server_revision||(review.valid_for_plan===true&&review.validated_revision===record?.server_revision));
 const server=(record?.server_signoffs||[]).filter(matches).at(-1);if(server)return server;
 const review=individualMissionReviews.get(individualReviewKey(kind,context));
 // Legacy in-memory records remain bound strictly to their original revision.
 return review&&usable(review)&&review.user_id===cloudSyncUser?.id&&review.revision===record?.server_revision?review:null;
}
function currentCrewReview(kind,context){
 const record=findLocalMissionRecord(window.currentMissionMeta?.id),latest=new Map();
 for(const review of record?.server_signoffs||[]){
  if(review.kind!==kind||reviewContextKey(review.context||{})!==reviewContextKey(context))continue;
  if(review.revision!==record.server_revision&&!(review.valid_for_plan===true&&review.validated_revision===record.server_revision))continue;
  if(kind==='obstacle_review'&&review.outcome!=='conflict'&&context.status!=='CHECKED')continue;
  latest.set(review.user_id,review);
 }
 const own=currentIndividualReview(kind,context);if(own&&!latest.has(own.user_id))latest.set(own.user_id,own);
 const reviews=[...latest.values()];return reviews.find(s=>s.outcome==='conflict')||reviews.at(-1)||null;
}
function previousReviewNotice(kind){
 const record=findLocalMissionRecord(window.currentMissionMeta?.id);
 return (record?.server_signoffs||[]).some(s=>s.user_id===cloudSyncUser?.id&&s.kind===kind)?'Previous review remains in history. Mission inputs or notices changed. Complete fuel, weather and runway inputs, then review the current notices again. ':'';
}
function missionCrewReviewNotice(kind,context){
 const record=findLocalMissionRecord(window.currentMissionMeta?.id),latest=new Map();
 for(const s of record?.server_signoffs||[]){
  if(s.user_id===cloudSyncUser?.id||s.kind!==kind||reviewContextKey(s.context||{})!==reviewContextKey(context))continue;
  if(s.revision!==record.server_revision&&!(s.valid_for_plan===true&&s.validated_revision===record.server_revision))continue;
  latest.set(s.user_id,s);
 }
 if(!latest.size)return '';
 return 'Saved crew review: '+[...latest.values()].map(s=>(s.display_name||'Authorized pilot')+' — '+(s.outcome==='conflict'?'conflict recorded':s.outcome==='reviewed_restriction'?'restriction reviewed':'review recorded')).join('; ')+'. Your own acknowledgment is separate; another pilot’s signoff is not recorded as yours.';
}
function individualObstacleDisposition(){return !!currentIndividualReview('obstacle_review',missionNotamContext('dep'));}
function missionPilotContext(){return {departure:missionNotamContext('dep'),destination:missionNotamContext('dest')};}
function missionNotamReviewed(which){
 const report=which==='dep'?departureNotams:currentNotams;
 if(report.status!=='CHECKED'||report.runway_state==='CLOSED'||(report.runway_state==='RESTRICTED'&&!Number.isFinite(report.usable_length_ft)))return false;
 const review=currentCrewReview(which==='dep'?'departure_notam':'destination_notam',missionNotamContext(which));return !!review&&review.outcome!=='conflict';
}
async function recordIndividualSignoff(kind,outcome,context){
 if(!navigator.onLine)throw new Error('Reconnect to record your individual review.');
 await ensureCloudSyncUser(true);
 const record=await syncMissionBeforeReview();
 if(context.mission_id&&context.mission_id!==record.id)throw new Error('The active mission changed. Review the current plan again.');
 if(reviewContextKey(context)!==reviewContextKey(kind==='pilot_review'?missionPilotContext():missionNotamContext(kind==='destination_notam'?'dest':'dep')))throw new Error('Mission data or runway changed while saving. Review the current plan again.');
 const response=await fetch(`/api/missions/${encodeURIComponent(record.server_mission_id)}/signoffs`,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({expected_revision:record.server_revision,kind,outcome,context})});
 const body=await response.json();
 if(!response.ok)throw new Error(body.error||'Review could not be recorded');
 if(reviewContextKey(context)!==reviewContextKey(kind==='pilot_review'?missionPilotContext():missionNotamContext(kind==='destination_notam'?'dest':'dep')))throw new Error('Mission data or runway changed. Review the current plan again.');
 updateLocalMissionRecord(record.id,{server_signoffs:body.mission.signoffs});
 individualMissionReviews.set(individualReviewKey(kind,context),body.mission.signoffs.filter(s=>s.user_id===cloudSyncUser.id&&s.kind===kind&&s.revision===record.server_revision).at(-1));
 return body.mission;
}
async function syncMissionBeforeReview(){
 if(typeof pendingTripDateChange==='function'&&pendingTripDateChange())throw new Error('Your trip date has an unsaved edit. In Mission Setup, Apply Date saves the edit; Cancel keeps the saved date. Then record your review again.');
 const missionId=window.currentMissionMeta?.id;if(!missionId)throw new Error('Open a saved mission before recording review.');
 saveCurrentDraft();
 for(let pass=0;pass<3;pass++){
  const busy=typeof missionSyncInFlight!=='undefined'&&!!missionSyncInFlight;
  const before=JSON.stringify(getMissionSyncQueue().filter(item=>item.local_id===missionId));
  await flushMissionSyncQueue();
  if(window.currentMissionMeta?.id!==missionId)throw new Error('The active mission changed. Review the current plan again.');
  const record=findLocalMissionRecord(missionId);
  if(record?.server_sync_state==='conflict')throw new Error('This mission has a revision conflict. Open Flight Plans to resolve it; your local copy is preserved.');
  if(record?.server_sync_state==='auth_required'||record?.server_sync_state==='wrong_account')throw new Error('Sign in with an authorized account and sync this draft before recording review.');
  const after=JSON.stringify(getMissionSyncQueue().filter(item=>item.local_id===missionId));
  if(record?.server_mission_id&&record.server_sync_state==='synced'&&after==='[]')return record;
  // An earlier upload can finish while this save remains queued. Drain that new
  // pass, but never repeatedly retry an unchanged failed upload or a conflict.
  if(!navigator.onLine)throw new Error('Reconnect and sync your draft before recording review.');
  if(!busy&&before===after)break;
 }
 throw new Error('Your draft is still waiting to sync. No review was recorded. Wait for CLOUD SYNCED, then try again.');
}
function refreshMissionReviewDisplays(){
 renderDepartureObstacleReview();
 updateDepartureRunwayAssessment();updateLandingRunwayAssessment();applyLandingRunwayGateToStatus();syncTakeoffSection();updateToldCard();
 if(window.currentMissionMeta?.aircraft==='F900B'){f9UpdateOperationalGate();f9RenderCanonicalParityFields();}
 for(const aircraft of ['f50','f9'])for(const which of ['dep','dest'])syncMissionNotamGate(aircraft+'Canon'+(which==='dep'?'Dep':'Dest')+'Notam',which);
 classifyOperationalGates();
}
async function recordMissionPilotReview(){
 const restricted=[departureNotams,currentNotams].some(r=>r.status!=='CHECKED'||r.runway_state==='CLOSED'||r.runway_state==='RESTRICTED');
 try{await recordIndividualSignoff('pilot_review',restricted?'reviewed_restriction':'reviewed_no_conflict',missionPilotContext());alert('Your mission review was recorded for this revision. All operational gates remain in effect.');}
 catch(e){alert('Mission review was not recorded: '+e.message);}
}
function showMissionReviewHistory(){
 const record=findLocalMissionRecord(window.currentMissionMeta?.id);
 const reviews=record?.server_signoffs||[];
 alert(reviews.length?reviews.map(s=>`${s.display_name} • ${new Date(s.created_at).toLocaleString()} • revision ${s.revision}${s.revision===record.server_revision?' (current)':' (earlier)'} • ${s.kind} • ${s.outcome}`).join('\n'):'No individual pilot reviews recorded for this plan.');
}
async function acknowledgeMissionNotams(which){
 const report=which==='dep'?departureNotams:currentNotams;
 const context=missionNotamContext(which);
 const kind=which==='dep'?'departure_notam':'destination_notam';
 if(missionReviewRequests.get(kind)?.state==='saving'||currentIndividualReview(kind,context))return;
 if(report.status!=='CHECKED'||!context.runway){missionReviewRequests.set(kind,{key:JSON.stringify(context),state:'error',error:'Retrieve current NOTAMs and select a runway before review.'});refreshMissionReviewDisplays();return;}
 const hardStop=report.runway_state==='CLOSED'||(report.runway_state==='RESTRICTED'&&!Number.isFinite(report.usable_length_ft));
 const request={key:JSON.stringify(context),state:'saving'};missionReviewRequests.set(kind,request);refreshMissionReviewDisplays();
 try{
  await recordIndividualSignoff(kind,hardStop?'reviewed_restriction':'reviewed_no_conflict',context);request.state='complete';
 }catch(e){request.state='error';request.error=e.message;}
 finally{refreshMissionReviewDisplays();}
}
function syncObstacleReviewFeedback(){
 const control=$('perfObs');if(!control)return;
 let note=$('obstacleReviewFeedback');if(!note){note=document.createElement('p');note.id='obstacleReviewFeedback';note.setAttribute('role','status');note.setAttribute('aria-live','polite');control.after(note);}
 let retry=$('retryDepartureNotamReview');if(!retry){retry=document.createElement('button');retry.id='retryDepartureNotamReview';retry.type='button';retry.textContent='Retry departure NOTAMs';retry.addEventListener('click',retryDepartureNotamReview);note.after(retry);}
 retry.hidden=departureNotams.status==='CHECKED'&&['FLAGGED','REVIEWED'].includes(departureObstacleReview?.status);
 const context=missionNotamContext('dep'),review=currentIndividualReview('obstacle_review',context),crewReview=currentCrewReview('obstacle_review',context),request=missionReviewRequests.get('obstacle_review');
 const saving=request?.state==='saving',error=request?.key===JSON.stringify(context)&&request.state==='error'?request.error:null;
 if(!saving)control.value=review?(review.outcome==='conflict'?'false':'true'):(control.value==='false'?'false':'');
 control.disabled=saving;note.className='small '+(error||crewReview?.outcome==='conflict'?'bad':crewReview?'ok':'warn');
 note.textContent=saving?'Saving your draft and obstacle review…':error?'Obstacle review not recorded: '+error:review?'Obstacle review recorded: '+(review.outcome==='conflict'?'pilot conflict / do not use runway.':'pilot reviewed / no conflict identified. Other operational gates still apply.') :previousReviewNotice('obstacle_review');
 if(!review&&crewReview&&!saving&&!error)note.textContent=crewReview.outcome==='conflict'?'Crew obstacle conflict is recorded. The shared gate remains blocking.':'The shared crew obstacle review is complete. Your individual acknowledgment has not been recorded.';
 const crew=missionCrewReviewNotice('obstacle_review',context);if(crew)note.append(document.createTextNode(' '+crew));
 appendTripDateReviewAction(note);
}
async function retryDepartureNotamReview(){
 const button=$('retryDepartureNotamReview');if(button){button.disabled=true;button.textContent='Checking departure NOTAMs…';}
 try{await refreshDepartureNotams(true);}finally{if(button){button.disabled=false;button.textContent='Retry departure NOTAMs';}renderDepartureObstacleReview();refreshMissionReviewDisplays();}
}
async function recordObstacleReviewSelection(){
 const control=$('perfObs'),value=control?.value;if(!control||!value||missionReviewRequests.get('obstacle_review')?.state==='saving')return;
 if(value==='true'&&(departureNotams.status!=='CHECKED'||!['FLAGGED','REVIEWED'].includes(departureObstacleReview?.status))){
  control.value='';
  missionReviewRequests.set('obstacle_review',{key:JSON.stringify(missionNotamContext('dep')),state:'error',error:'Departure NOTAM data is unavailable. Select Retry departure NOTAMs, review the retrieved notices, then record your assessment. No review was recorded.'});
  renderDepartureObstacleReview();return;
 }
 const context=missionNotamContext('dep'),request={key:JSON.stringify(context),state:'saving'};
 missionReviewRequests.set('obstacle_review',request);control.value=value==='false'?'false':'';syncObstacleReviewFeedback();
 try{await recordIndividualSignoff('obstacle_review',value==='false'?'conflict':'reviewed_no_conflict',context);control.value=value;request.state='complete';}
 catch(e){request.state='error';request.error=e.message;}
 finally{renderDepartureObstacleReview();recalculate();updateToldCard();syncObstacleReviewFeedback();}
}
async function evaluateMissionNotams(aircraft,which){
 const detail=document.getElementById(aircraft+'Review_'+which),button=detail?.querySelector('button');
 if(button){button.disabled=true;button.textContent='Checking…';}
 try{
  if(aircraft==='f9')syncF900BMissionToTOLD();
  if(which==='dep')await refreshDepartureNotams(true);else await refreshNotams();
  if(aircraft==='f9'){await refreshF900BMission();f9RenderMissionParity();f9RenderCanonicalParityFields();}
 }finally{if(button){button.disabled=false;button.textContent='Refresh / Evaluate NOTAMs';}classifyOperationalGates();}
}
function installMissionGateReviews(){
 document.querySelectorAll('.source-verification-card .source-gate').forEach(gate=>gate.dataset.reviewKind='source');
 for(const aircraft of ['f50','f9']){
  const card=document.getElementById(aircraft==='f50'?'f50CanonicalPerformanceCard':'f9CanonicalPerformanceCard');if(!card||card.dataset.reviewsInstalled)return;
  card.dataset.reviewsInstalled='true';
  const gates=[...card.querySelector('.canonical-perf-source').children];
  const group=document.createElement('div');group.className='mission-gate-reviews';
  card.querySelector('.canonical-perf-source').after(group);
  const sign=document.createElement('button');sign.type='button';sign.textContent='Record my mission review';sign.addEventListener('click',recordMissionPilotReview);group.append(sign);
  const history=document.createElement('button');history.type='button';history.textContent='View pilot review history';history.addEventListener('click',showMissionReviewHistory);group.append(history);
  const sources=aircraft==='f50'?['Falcon 50-4 AFMS / DTM813 takeoff source package','Falcon 50 DTM813 landing source package']:['Falcon 900B QRH1 Rev02 + DTM9823 takeoff source package','Falcon 900B QRH1 landing source package'];
  ['takeoff','landing','dep','dest'].forEach((kind,index)=>{
   const gate=gates[index],title=gate.querySelector('.small').textContent;
   gate.dataset.reviewKind=index<2?'source':'notam';gate.classList.add('mission-review-link');gate.tabIndex=0;gate.setAttribute('role','button');
   gate.setAttribute('aria-controls',aircraft+'Review_'+kind);gate.setAttribute('aria-label',title+' — open review');
   gate.addEventListener('click',()=>openMissionGateReview(aircraft,kind));
   gate.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();openMissionGateReview(aircraft,kind);}});
   const action=document.createElement('span');action.className='small gate-action';action.textContent=index<2?'View source →':'Review / Evaluate →';gate.append(action);
   const detail=document.createElement('details');detail.className='mission-gate-review';detail.id=aircraft+'Review_'+kind;
   const summary=document.createElement('summary');summary.textContent=title+' — review details';summary.tabIndex=0;detail.append(summary);
   const body=document.createElement('div');body.className='mission-gate-review-body';detail.append(body);group.append(detail);
   if(index<2){
    const reference=document.createElement('p');reference.textContent=sources[index]+'.';body.append(reference);
    const note=document.createElement('p');note.textContent='SOURCE VERIFIED confirms the reference package is loaded. It does not clear runway availability, NOTAMs, weather, loading, or the mission. Review the selected configuration and calculated results in section 7 and TOLD. Missing or source-bounded results remain unavailable.';body.append(note);
   }else{
    const panel=document.getElementById(aircraft==='f50'?(kind==='dep'?'missionDepartureRunwayReview':'missionDestinationRunwayReview'):(kind==='dep'?'f9MissionDepartureRunwayReview':'f9MissionDestinationRunwayReview'));
    if(panel){body.append(panel);const refresh=panel.querySelector('button');if(refresh){refresh.removeAttribute('onclick');refresh.textContent='Refresh / Evaluate NOTAMs';refresh.addEventListener('click',()=>evaluateMissionNotams(aircraft,kind));}}
    const acknowledge=document.createElement('button');acknowledge.type='button';acknowledge.textContent='Record my NOTAM review';acknowledge.dataset.notamReview=kind;acknowledge.addEventListener('click',()=>acknowledgeMissionNotams(kind));body.append(acknowledge);
    const personal=document.createElement('p');personal.className='small';personal.dataset.notamReviewNote=kind;personal.setAttribute('role','status');personal.setAttribute('aria-live','polite');personal.textContent='Pilot disposition is required only for a possible operational impact or an unclassified notice. Closures, unresolved restrictions and performance limits remain in effect.';body.append(personal);
    const note=document.createElement('p');note.className='small';note.textContent='This check applies to the selected airport and runway. CHECKED means data was retrieved; review all notices and runway restrictions below. Opening this panel does not complete the check.';body.prepend(note);
   }
  });
 }
}
installMissionGateReviews();
