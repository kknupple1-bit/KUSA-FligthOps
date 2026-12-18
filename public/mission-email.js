// Share a link to the saved, collaborative mission. No file or mail-app fallback.
(function () {
  'use strict';

  // Keep the request ID across dismiss/reopen and page refresh, even after a
  // lost response. No pilot addresses or flight details go into this ledger.
  const attempts = new Map();
  function attempt(key) {
    try { return JSON.parse(sessionStorage.getItem(key)) || attempts.get(key); }
    catch { return attempts.get(key); }
  }
  function remember(key, value) {
    attempts.set(key, value);
    try { sessionStorage.setItem(key, JSON.stringify(value)); } catch {}
  }

  function plan(record) {
    if (!record) return null;
    const s = record.state || {};
    return JSON.stringify([record.id, record.aircraft, record.dep, record.dest, record.alt || '',
      record.trip_number, record.trip_date, record.leg_number || 1, record.note || '',
      KUSAReviewBasis.stateInputs(s), s.fob_verified, s.f900b?.fob_verified, s.low_fuel_confirmed]);
  }

  async function request(url, payload) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), payload ? 30000 : 12000);
    try {
      const options = { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal };
      if (payload) Object.assign(options, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-FlightOps-Action': 'mission-email' },
        body: JSON.stringify(payload)
      });
      const response = await fetch(url, options);
      const data = await response.json().catch(() => null);
      return { code: response.status, ok: response.ok && data?.ok === true, data };
    } finally { clearTimeout(timer); }
  }

  window.openMissionEmail = function ({ record, current = false, onShareCopy }) {
    if (document.getElementById('missionEmailDialog')) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'missionEmailDialog';
    dialog.setAttribute('aria-labelledby', 'missionEmailTitle');
    dialog.setAttribute('aria-describedby', 'missionEmailRoute missionEmailFacts');
    dialog.innerHTML = [
      '<header><div><strong>KUSA FlightOps</strong><h2 id="missionEmailTitle">Email flight plan</h2></div>',
      '<button type="button" id="missionEmailClose" autofocus>Close</button></header>',
      '<div class="me-trip"><b id="missionEmailRoute"></b><div id="missionEmailFacts"></div></div>',
      '<p>The pilot signs in to open this same draft. Both pilots can edit it.</p>',
      '<div id="missionEmailForm" hidden>',
      '<label for="missionEmailPilot">Authorized pilot</label>',
      '<select id="missionEmailPilot" aria-describedby="missionEmailHelp"><option value="">Choose a pilot</option></select>',
      '<div id="missionEmailAddress" dir="ltr"></div><div id="missionEmailFrom"></div></div>',
      '<p id="missionEmailHelp">A contract pilot needs FlightOps access to this aircraft first. Emailing a link grants no access.</p>',
      '<p id="missionEmailStatus" role="status" aria-live="polite" aria-atomic="true"></p>',
      '<button type="button" id="missionEmailSync" hidden>Sync draft to continue</button>',
      '<button type="button" id="missionEmailSend" hidden disabled>Send via FlightOps</button>',
      '<footer><button type="button" id="missionEmailCopy">Share separate editable copy</button>',
      '<p>Use device sharing or copy a link. Changes to that copy stay separate.</p></footer>'
    ].join('');
    const el = suffix => dialog.querySelector('#missionEmail' + suffix);
    const pilot = el('Pilot'), send = el('Send'), sync = el('Sync'), close = el('Close'), copy = el('Copy');
    const id = record?.id, snapshot = plan(record);
    const actor = () => typeof cloudSyncUser !== 'undefined' && cloudSyncUser?.id;
    const user = actor();
    let saved, recipients, from, sending = false, syncing = false;
    const originalFocus = document.activeElement;
    document.body.append(dialog);
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (originalFocus?.closest('#toldMoreMenu') && !originalFocus.getClientRects().length)
        document.querySelector('#toldMoreMenu summary')?.focus();
    });
    dialog.addEventListener('cancel', event => { if (sending) event.preventDefault(); });
    close.onclick = () => { if (!sending) dialog.close(); };
    copy.parentElement.hidden = typeof onShareCopy !== 'function';
    copy.onclick = async () => {
      if (sending || syncing || !validPlan()) return;
      dialog.close();
      try { await onShareCopy(); } catch { alert('Unable to create an editable copy. Check your connection and try again.'); }
    };
    const status = (text, tone = '') => {
      el('Status').textContent = text;
      el('Status').dataset.tone = tone;
    };
    function stop(message, unsafe = false) {
      el('Form').hidden = send.hidden = sync.hidden = true;
      send.disabled = true;
      if (unsafe) copy.disabled = true;
      status(message, 'warning');
      return false;
    }
    function validPlan() {
      const latest = findLocalMissionRecord(id);
      const active = window.currentMissionMeta?.id === id;
      if (!id || !record.dep || !record.dest || record.completed || latest?.completed ||
          latest?.server_delete_pending || latest?.server_archived_at || isMissionDeleted(latest || record))
        return stop('Open a draft with departure and destination to share a flight plan.', true);
      if (user !== actor() || ['wrong_account','auth_required'].includes(latest?.server_sync_state) ||
          (user && latest?.server_access_user_id && latest.server_access_user_id !== user))
        return stop('Sign in with the account authorized for this draft and reopen sharing.', true);
      if (latest?.server_permissions?.write === false)
        return stop('You need edit access to share this draft.', true);
      if (latest?.server_sync_state === 'conflict')
        return stop('Resolve the sync conflict in Flight Plans before sharing.', true);
      if (active && pendingTripDateChange())
        return stop('Apply or cancel the trip date change before sharing.', true);
      if ((current && !active) || (active && plan(draftRecord()) !== snapshot) ||
          (current && saved?.server_mission_id && latest?.server_mission_id !== saved.server_mission_id) ||
          (!current && (plan(latest) !== snapshot || latest.server_mission_id !== record.server_mission_id ||
            latest.server_revision !== record.server_revision)))
        return changed();
      return true;
    }
    const changed = () => stop('The draft changed. Review the latest plan in Flight Plans and reopen sharing.', true);
    function synced(r) {
      return r?.server_mission_id && Number.isSafeInteger(r.server_revision) && r.server_revision > 0 &&
        r.server_sync_state === 'synced' && plan(r) === snapshot &&
        !getMissionSyncQueue().some(item => item.local_id === id);
    }
    function unchanged() {
      if (!validPlan()) return false;
      const r = findLocalMissionRecord(id);
      return (synced(r) && saved.server_mission_id === r.server_mission_id && saved.server_revision === r.server_revision) || changed();
    }
    const base = () => '/api/missions/' + encodeURIComponent(saved.server_mission_id);
    const keyFor = recipient => 'kusaMissionEmail:v1:' + JSON.stringify([user, saved.server_mission_id, saved.server_revision, recipient.id]);
    const recipient = () => recipients?.find(r => String(r.id) === pilot.value);
    function selection() {
      const to = recipient();
      el('Address').textContent = to ? to.display_name + ' · ' + to.email : '';
      send.disabled = !to;
      send.textContent = 'Send via FlightOps';
      status('');
      if (!to) return;
      const last = attempt(keyFor(to));
      if (last?.status === 'accepted') {
        send.disabled = true;
        send.textContent = 'Accepted by mail service';
        status('FlightOps email accepted for ' + to.email + '. Delivery is unconfirmed.', 'success');
      } else if (last?.status === 'failed') {
        send.textContent = 'Try a new request';
        status('FlightOps could not send this email. Check the draft and aircraft access before trying again.', 'warning');
      } else if (last) {
        send.textContent = 'Retry same request';
        status('Delivery is unconfirmed. Retry checks the same request and can send it if it never reached FlightOps.', 'warning');
      }
    }
    async function options() {
      const { data, code, ok } = await request(base() + '/email-options');
      if (!dialog.open || !unchanged()) return;
      if (code === 401 || code === 403) return stop('Sign in with edit access to this aircraft.', true);
      if (code === 404 || code === 409) return changed();
      if (!ok) return stop('Unable to load pilots. Check your connection and reopen sharing.');
      if (data.revision !== saved.server_revision) return changed();
      if (!data.configured || !data.from) return stop(
        ['PREVIEW_EMAIL_DISABLED', 'LIVE_EMAIL_ONLY'].includes(data.reason)
          ? 'FlightOps email is disabled in Preview. Use Live to send.'
          : 'FlightOps email is unavailable. Ask the administrator to configure sending.'
      );
      if (!Array.isArray(data.recipients) || !data.recipients.length)
        return stop('No other authorized pilots are available. Ask the administrator to check aircraft access.');
      return data;
    }
    async function prepare() {
      if (!validPlan()) return;
      if (!navigator.onLine) return stop('Reconnect to the internet to use FlightOps email.');
      if (!user) return stop('Sign in to FlightOps and reopen sharing.');
      saved = findLocalMissionRecord(id);
      if (!synced(saved)) {
        if (!current) return stop('Open this draft and sync it before emailing a link.');
        sync.hidden = false;
        return status('Sync your changes before choosing a pilot. Syncing will not send email.');
      }
      sync.hidden = true;
      status('Checking aircraft access…');
      try {
        const data = await options();
        if (!data) return;
        from = data.from;
        recipients = data.recipients;
        for (const r of recipients) pilot.add(new Option(r.display_name + ' — ' + r.email, r.id));
        el('From').textContent = 'From ' + from;
        el('Facts').textContent += ' · Rev ' + saved.server_revision;
        el('Form').hidden = send.hidden = false;
        selection();
      } catch { if (dialog.open) stop('Unable to load pilots. Check your connection and reopen sharing.'); }
    }
    sync.onclick = async () => {
      if (!current || syncing || !validPlan()) return;
      const latest = findLocalMissionRecord(id);
      if (synced(latest)) return prepare();
      if (saved?.server_revision !== latest?.server_revision || plan(saved) !== plan(latest)) return changed();
      syncing = copy.disabled = sync.disabled = true;
      status('Syncing the active draft…');
      try {
        await syncMissionBeforeReview();
        if (dialog.open) await prepare();
      } catch {
        if (dialog.open && validPlan()) stop('Sync did not finish. Check Flight Plans and wait for Cloud Synced before sharing.');
      } finally {
        syncing = sync.disabled = false;
        if (dialog.open && validPlan()) copy.disabled = false;
      }
    };
    pilot.oninput = event => event.stopPropagation();
    pilot.onchange = event => { event.stopPropagation(); if (!sending) selection(); };
    send.onclick = async () => {
      const to = recipient();
      if (sending || send.disabled || !to || !unchanged()) return;
      if (!navigator.onLine) return stop('Reconnect to the internet to use FlightOps email.');
      const key = keyFor(to);
      sending = send.disabled = pilot.disabled = close.disabled = copy.disabled = true;
      status('Confirming the pilot and draft revision…');
      try {
        // Recheck identities, revision and pilot access immediately before POST.
        const data = await options();
        if (!data) return;
        if (!unchanged()) return;
        if (from !== data.from || recipient() !== to || !data.recipients.some(r =>
          r.id === to.id && r.email === to.email && r.display_name === to.display_name))
          return stop('Pilot or sender details changed. Reopen sharing and choose the pilot again.', true);
        const last = attempt(key);
        if (last?.status === 'accepted') return selection();
        const request_id = (last && last.status !== 'failed') ? last.request_id : crypto.randomUUID();
        remember(key, { request_id, status: 'pending' });
        status('Sending with FlightOps…');
        const result = await request(base() + '/email', { recipient_id: to.id, expected_revision: saved.server_revision, request_id });
        const outcome = result.data?.status;
        if (result.ok && outcome === 'accepted') remember(key, { request_id, status: 'accepted' });
        else if (outcome === 'failed') remember(key, { request_id, status: 'failed' });
        else if (result.code === 429) return stop('FlightOps email limit reached. Wait before trying the same request again.');
        else if (result.code === 409) return changed();
        else if ([401,403,404].includes(result.code)) return stop('Verify your sign-in and the pilot’s aircraft access before sharing.', true);
        selection();
      } catch {
        if (attempt(key)) selection();
        else stop('Unable to verify this pilot. Check your connection and reopen sharing.');
      } finally {
        sending = pilot.disabled = close.disabled = false;
        if (!send.hidden) copy.disabled = false;
        close.focus();
      }
    };
    el('Route').textContent = [record?.dep || '—', record?.dest || '—'].join(' → ');
    el('Facts').textContent = [record && aircraftRegistrationForSync(record), record?.trip_date,
      record?.trip_number && 'Trip ' + record.trip_number, 'Leg ' + (record?.leg_number || 1)].filter(Boolean).join(' · ');
    dialog.showModal();
    prepare();
  };
})();
