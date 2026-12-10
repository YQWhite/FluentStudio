import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createDesktopLanConsole } from '../electron/lan-console.cjs';

test('authenticated LAN playback acknowledges pending commands and polls for failures', async t => {
  const clip = { id: 'test-clip', player: 'Test', mediaPath: 'private-path' };
  const state = {
    configured: true, paired: true, obsReady: true, peerReady: true,
    clips: [clip], latestRecordedRound: { id: 'round-1', count: 1 },
    config: { ndiName: 'private-source' }, busy: '', playing: false, error: '',
  };
  const calls = [];
  const play = Promise.withResolvers(), stop = Promise.withResolvers(), round = Promise.withResolvers();
  const controller = {
    state: () => state,
    async invoke(action, payload) {
      calls.push({ action, payload });
      if (action === 'stop') {
        await stop.promise;
        state.playing = false;
        return;
      }
      Object.assign(state, { busy: action, playing: true, error: '' });
      try {
        await (action === 'play' ? play.promise : round.promise);
      } catch (error) {
        Object.assign(state, { error: error.message, playing: false });
        throw error;
      } finally {
        state.busy = '';
      }
    },
  };
  const lan = createDesktopLanConsole({
    readUi: () => '<!doctype html>',
    getAccount: () => null,
    getReplay: () => controller,
    getUpdatePhase: () => 'idle',
  });
  const address = lan.status().addresses[0]?.address;
  if (!address) return t.skip('No private IPv4 interface for the LAN listener');
  const session = await lan.start(address);
  t.after(() => lan.stop());

  function request(route, body, cookie) {
    return fetch(session.url + '/api/lan/' + route, {
      headers: {
        Origin: session.url,
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(2000),
    });
  }
  async function pair(code) {
    const response = await request('pair', { code });
    assert.equal(response.status, 204);
    return response.headers.get('set-cookie').split(';')[0];
  }
  const playCommand = { action: 'play', id: clip.id };
  const roundCommand = { action: 'play-last-round' };
  const stopCommand = { action: 'stop' };

  assert.equal((await request('replay', playCommand)).status, 401);
  assert.equal(calls.length, 0);
  const first = await pair(session.code);
  const second = await pair(lan.rotate().code);
  assert.equal((await request('replay', { action: 'play', id: 'missing' }, first)).status, 400);

  const started = await request('replay', playCommand, first);
  assert.equal(started.status, 200);
  const preparing = await started.json();
  assert.equal(preparing.playing, true);
  assert.equal(preparing.busy, 'play');
  assert.equal(preparing.clips[0].mediaPath, undefined);
  assert.equal(preparing.config.ndiName, '');
  assert.equal((await request('replay', roundCommand, second)).status, 409);
  assert.deepEqual(calls, [{ action: 'play', payload: { id: clip.id } }]);

  const stopped = await Promise.all([
    request('replay', stopCommand, first),
    request('replay', stopCommand, second),
  ]);
  assert.deepEqual(stopped.map(response => response.status), [200, 200]);
  assert.deepEqual(calls.map(command => command.action), ['play', 'stop']);
  stop.resolve();
  play.resolve();
  const idle = await (await request('replay', undefined, first)).json();
  assert.equal(idle.playing, false);
  assert.equal(idle.busy, '');

  const roundStarted = await request('replay', roundCommand, second);
  assert.equal(roundStarted.status, 200);
  assert.equal((await roundStarted.json()).busy, 'play-last-round');
  round.reject(new Error('internal replay peer error'));
  const failed = await (await request('replay', undefined, first)).json();
  assert.equal(failed.playing, false);
  assert.equal(failed.busy, '');
  assert.match(failed.error, /回放服务报告异常/);
  assert.doesNotMatch(failed.error, /internal replay peer error/);
});

test('LAN intent receipts survive lost acknowledgements and identify each stop and play outcome', async t => {
  const calls = [];
  const prepare = Promise.withResolvers(), restore = Promise.withResolvers();
  const state = {
    configured: true, paired: true, obsReady: true, peerReady: true, playing: false, busy: '',
    clips: [{ id: 'older-clip' }], latestRecordedRound: { id: 'recorded-round', label: 'de_nuke:6', count: 1 },
  };
  const controller = {
    state: () => ({ ...state }),
    async invoke(action, payload) {
      calls.push({ action, payload });
      if (action === 'stop') {
        await restore.promise;
        state.playing = false;
      } else if (action === 'play-last-round') {
        Object.assign(state, { playing: true, busy: action });
        await prepare.promise;
        state.busy = '';
      } else {
        throw new Error('private capture path');
      }
    },
  };
  const lan = createDesktopLanConsole({
    readUi: () => '<!doctype html>', getAccount: () => null,
    getReplay: () => controller, getUpdatePhase: () => 'idle',
  });
  const address = lan.status().addresses[0]?.address;
  if (!address) return t.skip('No private IPv4 interface for the LAN listener');
  const session = await lan.start(address);
  t.after(() => lan.stop());
  let cookie;
  function post(route, body, origin = session.url) {
    return fetch(`${session.url}/api/lan/${route}`, {
      method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(2000),
      headers: { 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }), ...(origin && { Origin: origin }) },
    });
  }
  const pair = await post('pair', { code: session.code });
  assert.equal(pair.status, 204);
  cookie = pair.headers.get('set-cookie').split(';')[0];
  const command = (action, data) => ({ action, intentId: randomBytes(16).toString('hex'), ...data });
  const submit = async body => {
    const response = await post('replay', body);
    assert.equal(response.status, 200);
    const receipt = await response.json();
    assert.equal(receipt.intentId, body.intentId);
    return receipt;
  };
  async function waitFor(intentId, status) {
    const until = Date.now() + 2000;
    do {
      const receipt = await submit({ action: 'intent-status', intentId });
      if (receipt.status === status) return receipt;
      assert.equal(receipt.status, 'pending');
      await delay(15);
    } while (Date.now() < until);
    assert.fail(`Intent did not reach ${status}`);
  }

  const play = command('play-last-round');
  for (const origin of ['', 'null', 'http://example.test'])
    assert.equal((await post('replay', play, origin)).status, 403);
  assert.deepEqual(calls, []);
  assert.equal((await submit({ action: 'intent-status', intentId: play.intentId })).status, 'unknown');
  const original = await post('replay', play);
  assert.equal(original.status, 200);
  await original.body.cancel();
  assert.equal((await submit(play)).status, 'pending');
  assert.equal((await submit({ action: 'intent-status', intentId: play.intentId })).status, 'pending');
  const blocked = command('play', { id: 'older-clip' });
  assert.equal((await submit(blocked)).status, 'failed');
  assert.equal((await post('replay', { ...play, action: 'stop' })).status, 409);
  assert.deepEqual(calls, [{ action: 'play-last-round', payload: {} }]);

  const stop = command('stop'), concurrentStop = command('stop');
  assert.deepEqual((await Promise.all([submit(stop), submit(concurrentStop), submit(stop)]))
    .map(receipt => receipt.status), ['pending', 'pending', 'pending']);
  restore.resolve();
  await waitFor(stop.intentId, 'succeeded');
  await waitFor(concurrentStop.intentId, 'succeeded');
  prepare.resolve();
  await waitFor(play.intentId, 'cancelled');
  assert.equal((await submit(play)).status, 'cancelled');
  assert.equal((await submit(blocked)).status, 'failed', 'a lost rejection must not turn into a later play');
  assert.deepEqual(calls.map(call => call.action), ['play-last-round', 'stop']);

  const failing = command('play', { id: 'older-clip' });
  assert.equal((await submit(failing)).status, 'pending');
  const failed = await waitFor(failing.intentId, 'failed');
  assert.match(failed.error, /回放操作未完成/);
  assert.doesNotMatch(failed.error, /private capture path/);
});
