'use strict';
// An email identifies an existing mission. The link cannot grant permissions.
window.addEventListener('load',async()=>{
 const q=new URLSearchParams(location.search);
 if(!q.has('crewMission'))return;
 const mid=q.get('crewMission');
 try{
  if(!/^mis_[a-f0-9]{24}$/.test(mid)||q.getAll('crewMission').length!==1||q.has('foreflightMission')||q.has('share'))throw Error('Invalid flight plan link.');
  if(!navigator.onLine)throw Error('Reconnect to verify your access and the latest draft.');
  const user=await ensureCloudSyncUser(true);
  if(!user?.id||!await hydrateCloudDrafts({render:true}))throw Error('Sign in and refresh Flight Plans.');
  const response=await fetch('/api/missions/'+mid,{credentials:'same-origin',cache:'no-store',redirect:'error'});
  const body=response.ok?await response.json():null;
  const mission=body?.mission;
  if(!body?.ok||mission?.id!==mid||mission.status!=='draft'||mission.permissions?.write!==true)
   throw Error('This draft is no longer available to edit. Check your account and aircraft assignment.');
  const plans=getMissionDrafts(),index=plans.findIndex(r=>r.server_mission_id===mid),r=plans[index];
  if(!r||r.server_access_user_id!==user.id||r.server_permissions?.write!==true||r.server_revision!==mission.revision||
     r.server_sync_state!=='synced'||r.server_delete_pending||r.completed||getMissionSyncQueue().some(item=>item.local_id===r.id))
   throw Error('Check for unsynced changes or a newer revision in Flight Plans before reopening this link.');
  await openDraftFlightPlan(index);
  q.delete('crewMission');
  history.replaceState(null,'',location.pathname+(q.size?'?'+q:'')+location.hash);
 }catch(e){alert('Shared flight plan could not be opened. '+e.message);}
});
