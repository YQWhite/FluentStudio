import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import WebSocket from 'ws';
import { io } from 'socket.io-client';
import { startServer } from '../server/index.mjs';
import { observerHlaeToken } from '../server/observer/hlae-bridge.mjs';
import { createDesktopLanConsole } from '../electron/lan-console.cjs';

test('the shared Studio server authorizes Observer and preserves turns, settings and rolling manual camera ownership', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-observer-test-'));
  const resources = path.resolve('observer-assets');
  let user = { id: 'operator-a', tier: 'professional' };
  const bridge = {
    snapshot: () => ({ user }),
    isEditorAllowed: () => true,
    isResident: () => true,
    isAllowed: () => true,
    mount() {},
    close: async () => {},
  };
  const main = await startServer({ dataDir, accountBridge: bridge, observerResourcesDir: resources, port: 0 });
  t.after(async () => {
    await main.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const http = 'http://127.0.0.1:' + main.port;
  const token = (await fs.readFile(path.join(dataDir, 'gsi-token'), 'utf8')).trim();
  const endpoint = user => http.replace('http:', 'ws:') + '/observer-hlae?token=' + observerHlaeToken(token, user);
  const request = (route, body) => fetch(http + route, body === undefined ? {} : {
    method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body),
  });
  const observerStatus = async () => {
    const response = await request('/api/observer/status');
    assert.equal(response.status, 200);
    return response.json();
  };
  async function until(read, predicate) {
    for (let i = 0; i < 50; i++) {
      const result = await read();
      if (predicate(result)) return result;
      await delay(20);
    }
    assert.fail('Observer state did not converge');
  }

  assert.equal((await request('/api/observer/status')).status, 403);
  assert.equal((await request('/api/observer/strategy', { autoSwitchEnabled: true })).status, 403);
  assert.equal(main.getObserverAssets(), null);
  await assert.rejects(once(new WebSocket(endpoint(user.id)), 'open'));
  user.tier = 'flagship';
  assert.ok(main.getObserverAssets().script.includes(endpoint(user.id)));
  const initial = await observerStatus();
  assert.deepEqual({
    autoSwitch: initial.switches.autoSwitchEnabled, cinematic: initial.switches.cinematicEnabled,
    manual: initial.switches.manualSuppressEnabled,
  }, { autoSwitch: false, cinematic: false, manual: false });
  assert.equal(initial.onboardingPending, true);
  assert.equal(initial.cinematics.cinematics.length, 80);
  assert.equal(initial.cinematics.cinematics.reduce((count, point) => count + point.cameras.length, 0), 89);
  await assert.rejects(once(new WebSocket(endpoint('foreign-user')), 'open'));
  await assert.rejects(once(new WebSocket(endpoint(user.id), { origin: 'https://somewhere.invalid' }), 'open'));
  const primarySocket = io(http, { auth: { scope: 'control' }, forceNew: true });
  const observerSocket = io(http + '/observer', { forceNew: true });
  t.after(() => { primarySocket.close(); observerSocket.close(); });
  await Promise.all([once(primarySocket, 'connect'), once(observerSocket, 'connect')]);
  const hlae = new WebSocket(endpoint(user.id));
  t.after(() => hlae.terminate());
  const messages = [];
  hlae.on('message', bytes => messages.push(JSON.parse(bytes)));
  await once(hlae, 'open');
  const send = (type, data) => hlae.send(JSON.stringify({type, data}));
  send('hello', {client:'test', cameraEpoch:0});
  await until(() => messages, all => all.some(m => m.type === 'set_director_mode' && !m.data.autoObserve && !m.data.autoCinematic));
  assert.equal((await request('/api/observer/onboarding', {})).status, 200);
  assert.equal((await request('/api/observer/strategy', {manualSuppressEnabled:true, manualSuppressMs:50})).status, 200);
  assert.equal((await request('/api/observer/cinematics/settings', {enabled:true})).status, 200);
  const packet = {
    auth:{token}, provider:{appid:730,steamid:'76561198000000001'},
    map:{name:'de_mirage',round:7,phase:'live',team_ct:{score:4},team_t:{score:3}},
    round:{phase:'live'}, phase_countdowns:{phase:'paused',phase_ends_in:'40'},
  };
  assert.equal((await request('/gsi', packet)).status, 200);
  const state = await until(observerStatus, s => s.snapshot?.frame?.isPaused);
  assert.equal(state.snapshot.frame.pauseType, 'paused');
  assert.equal((await (await request('/api/state')).json()).match.phase, 'paused');
  send('manual_spec_press', {slot:4,cameraEpoch:1});
  assert.ok((await until(observerStatus, s => s.switches.manualSuppressSlot === 4)).switches.manualSuppressRemainingMs > 750);
  await delay(380);
  send('manual_spec_press', {slot:6,cameraEpoch:2});
  assert.ok((await until(observerStatus, s => s.switches.manualSuppressSlot === 6)).switches.manualSuppressRemainingMs > 750);
  send('manual_spec_press', {slot:7,cameraEpoch:1});
  assert.equal((await observerStatus()).switches.manualSuppressSlot, 6);
  const hudDisconnected = once(observerSocket, 'disconnect');
  user = { id: 'operator-b', tier: 'professional' };
  await hudDisconnected;
  assert.equal(primarySocket.connected, true);
  assert.equal((await request('/api/observer/status')).status, 403);
  user.tier = 'flagship';
  const other = await observerStatus();
  assert.equal(other.onboardingPending, true);
  assert.equal(other.switches.cinematicEnabled, false);
  user = { id: 'operator-a', tier: 'flagship' };
  const restored = await observerStatus();
  assert.equal(restored.onboardingPending, false);
  assert.equal(restored.switches.cinematicEnabled, true);
  assert.equal(restored.strategy.manualSuppressMs, 1000);
  assert.equal(restored.switches.manualSuppressActive, false);
});

test('a paired LAN phone can change only the three flagship Observer switches', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-observer-lan-'));
  const user = { id: 'director-a', tier: 'professional' };
  const bridge = {
    snapshot: () => ({ user }), isEditorAllowed: () => true, isResident: () => true, isAllowed: () => true,
    mount() {}, close: async () => {},
  };
  const service = await startServer({ dataDir, accountBridge: bridge, observerResourcesDir: path.resolve('observer-assets'), port: 0 });
  const lan = createDesktopLanConsole({ readUi: () => '<!doctype html>', getService: () => service, getAccount: () => bridge });
  t.after(async () => {
    await lan.stop();
    await service.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const address = lan.status().addresses[0]?.address;
  if (!address) return t.skip('No private IPv4 interface for the LAN listener');
  const { url, code } = await lan.start(address);
  let cookie;
  const request = (route, body) => fetch(url + '/api/lan/' + route, {
    headers: { ...(cookie && { Cookie: cookie }), ...(body && { Origin: url, 'Content-Type': 'application/json' }) },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  });
  assert.equal((await request('observer')).status, 401);
  const paired = await request('pair', { code });
  assert.equal(paired.status, 204);
  cookie = paired.headers.get('set-cookie').split(';')[0];
  const command = control => request('observer', { control, enabled: true });
  assert.deepEqual(await (await request('observer')).json(), { available: false });
  assert.equal((await command('autoSwitchEnabled')).status, 403);
  user.tier = 'flagship';
  assert.equal((await command('recordingMode')).status, 400);
  assert.equal((await request('observer', { control: 'autoSwitchEnabled', enabled: 'false' })).status, 400);
  const controls = ['autoSwitchEnabled', 'cinematicEnabled', 'manualSuppressEnabled'];
  for (const control of controls) {
    const response = await command(control);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).switches[control], true);
  }
  const desktop = await fetch('http://127.0.0.1:' + service.port + '/api/observer/status').then(response => response.json());
  assert.ok(controls.every(control => desktop.switches[control]));
  assert.equal((await request('observer')).status, 200);
  user.tier = 'professional';
  assert.deepEqual(await (await request('observer')).json(), { available: false });
  assert.equal((await command('cinematicEnabled')).status, 403);
});

