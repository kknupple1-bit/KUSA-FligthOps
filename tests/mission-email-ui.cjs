'use strict';
// Synthetic pilots, missions and mail responses only. All requests intercepted.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { webkit } = require('playwright');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8');
const styles = read('index.html').match(/<style\b[^>]*>[\s\S]*?<\/style>/gi).join('\n');
const harness = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' + styles +
  '<link rel="stylesheet" href="/mission-email.css"><button id="open">Share editable trip</button>' +
  '<script src="/review-basis.js"></script><script src="/mission-email.js"></script><script>' +
  '(' + String(function fixture() {
    const plan = { id: 'local', aircraft: 'N33AP', trip_number: '12345', trip_date: '2026-08-24',
      leg_number: 1, dep: 'KAAA', dest: 'KBBB', state: { fuel: 1200 } };
    window.saved = { ...structuredClone(plan), server_mission_id: 'cloud', server_revision: 4,
      server_access_user_id: 'sender', server_sync_state: 'synced' };
    window.cloudSyncUser = {id: 'sender'};
    window.currentMissionMeta = {id: plan.id};
    window.active = true;
    window.queue = [];
    window.syncs = window.copies = 0;
    window.pendingTripDateChange = () => false;
    window.isMissionDeleted = () => false;
    window.findLocalMissionRecord = id => id === saved.id ? structuredClone(saved) : null;
    window.draftRecord = () => structuredClone(plan);
    window.getMissionSyncQueue = () => queue;
    window.aircraftRegistrationForSync = rec => rec.aircraft;
    window.syncMissionBeforeReview = async () => {
      window.syncs++;
      window.saved.server_sync_state = 'synced';
      window.queue = [];
      return saved;
    };
    window.edit = () => { plan.state.fuel++; };
    document.querySelector('#open').onclick = () => openMissionEmail({
      record: active ? draftRecord() : structuredClone(saved), current: active,
      onShareCopy: () => { window.copies++; }
    });
  }) + ')();</script>';

(async () => {
  const browser = await webkit.launch({headless:true});
  const errors = [], unexpected = [], posts = [];
  let outcome = 'uncertain', configured = true, revision = 4, recipients = [
    { id: 'pilot1', display_name: 'Test <Pilot>', email: 'pilot.one+extended-address@example.invalid' },
    { id: 'pilot2', display_name: 'Second Pilot', email: 'two@example.invalid' }
  ];
  try {
    const context = await browser.newContext({serviceWorkers:'block'});
    await context.route('**/*', route => {
      const req = route.request(), u = new URL(req.url());
      if (u.origin === 'https://flightops.invalid') {
        if (u.pathname === '/') return route.fulfill({ contentType:'text/html', body:harness });
        if (['/mission-email.css','/mission-email.js','/review-basis.js'].includes(u.pathname))
          return route.fulfill({contentType:u.pathname.endsWith('.css')?'text/css':'application/javascript', body:read(u.pathname.slice(1))});
        if (req.method() === 'GET' && u.pathname === '/api/missions/cloud/email-options')
          return route.fulfill({json:{ok:true, configured, reason:configured ? null : 'PREVIEW_EMAIL_DISABLED',
            from:'testing@example.invalid', revision, recipients:configured ? recipients : []}});
        if (req.method() === 'POST' && u.pathname === '/api/missions/cloud/email') {
          posts.push({headers:req.headers(), body:req.postDataJSON()});
          if (outcome === 'lost') return route.abort();
          return route.fulfill({status:outcome === 'accepted' ? 200 : 502,
            json:{ok:outcome === 'accepted', status:outcome}});
        }
      }
      unexpected.push(req.url());
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', err => errors.push(err.message));
    await page.goto('https://flightops.invalid/');
    const open = () => page.locator('#open').click();
    const el = name => page.locator('#missionEmail' + name);
    const close = async () => {
      await el('Close').click();
      await el('Dialog').waitFor({state:'detached'});
    };
    const status = text => el('Status').filter({hasText:text}).waitFor();
    const select = async (id='pilot1') => {
      await el('Pilot').selectOption(id);
      await el('Address').waitFor();
    };
    for (const width of [320, 390, 834]) {
      await page.setViewportSize({width, height:width === 320 ? 568 : 900});
      await open();
      await el('Pilot').waitFor();
      assert.equal(await el('Pilot').inputValue(), '');
      assert(await el('Send').isDisabled());
      assert.equal(await el('Route').innerText(), 'KAAA → KBBB');
      await select();
      assert.match(await el('Address').innerText(), /<Pilot>.*extended-address/);
      assert.equal(await el('Dialog').locator('pilot').count(), 0);
      assert(await el('Dialog').evaluate(d => d.scrollWidth <= d.clientWidth + 1 &&
        d.getBoundingClientRect().width <= innerWidth && d.getBoundingClientRect().height <= innerHeight));
      for (const name of ['Close','Pilot','Send','Copy']) assert((await el(name).boundingBox()).height >= 44);
      await close();
    }

    await page.evaluate(() => { window.queue = [{local_id:'local'}]; });
    await open();
    await el('Sync').waitFor();
    await close();
    assert.deepEqual(await page.evaluate(() => [window.syncs, window.copies]), [0,0]);
    await page.evaluate(() => { window.active = false; });
    await open();
    await status('Open this draft');
    assert(await el('Sync').isHidden());
    await close();
    await page.evaluate(() => { window.active = true; });
    await open();
    await el('Sync').click();
    await el('Pilot').waitFor();
    assert.equal(await page.evaluate(() => window.syncs), 1);
    await close();

    configured = false;
    await open();
    await status('disabled in Preview');
    assert(await el('Send').isHidden());
    assert.equal(await page.evaluate(() => window.copies), 0);
    await el('Copy').click();
    await el('Dialog').waitFor({state:'detached'});
    assert.equal(await page.evaluate(() => window.copies), 1);
    configured = true;
    const allPilots = recipients;
    recipients = [];
    await open();
    await status('No other authorized pilots');
    await close();
    recipients = allPilots;
    await open();
    await select();
    recipients = [{ ...recipients[0], email:'changed@example.invalid' }];
    await el('Send').click();
    await status('details changed');
    await close();
    recipients = allPilots;
    await open();
    await select();
    revision = 5;
    await el('Send').click();
    await status('draft changed');
    await close();
    revision = 4;
    await open();
    await select();
    await page.evaluate(() => window.edit());
    await el('Send').click();
    await status('draft changed');
    await close();
    assert.equal(posts.length, 0);

    await page.reload();
    await page.evaluate(() => { window.active = false; });
    await open();
    await select();
    await el('Send').evaluate(button => { button.click(); button.click(); });
    await status('Retry checks');
    assert.equal(posts.length, 1);
    const first = posts[0];
    assert.equal(first.headers['x-flightops-action'], 'mission-email');
    assert.match(first.body.request_id, /^[a-f0-9-]{36}$/);
    assert.deepEqual(first.body, {recipient_id:'pilot1', expected_revision:4, request_id:first.body.request_id});
    await close();
    await page.reload();
    await open();
    await select();
    await status('Retry checks');
    outcome = 'lost';
    await el('Send').click();
    await el('Close').waitFor();
    await page.waitForFunction(() => !document.querySelector('#missionEmailClose').disabled);
    assert.deepEqual(posts[1]?.body, first.body);
    outcome = 'accepted';
    await el('Send').click();
    await status('accepted for');
    assert.deepEqual(posts[2].body, first.body);
    assert(await el('Send').isDisabled());
    await close();
    await open();
    await select();
    assert(await el('Send').isDisabled());
    await select('pilot2');
    assert(await el('Send').isEnabled());
    await close();
    assert.equal(posts.length, 3);
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpected, []);
    console.log('PASS mission email UI: WebKit phone/tablet layout, explicit sync, draft and recipient checks, copy, preview and idempotent retries');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
