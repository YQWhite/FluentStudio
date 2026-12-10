import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../observer-assets/hlae/fluent_observer_hlae.mjs', import.meta.url), 'utf8');

test('Observer honors the manual camera epoch, previews and emergency stop, and reconnects without extending suppression', async () => {
  let time = 10000, input;
  const commands = new Map(), hooks = {}, execs = [], outgoing = [];
  const mirv = {
    events: Object.fromEntries(['clientFrameStageNotify', 'cViewRenderSetupView', 'gameEvent'].map((name) => [name, {
      on: (_id, callback) => { hooks[name] = callback; }, off: () => {},
    }])),
    connect_async: async () => ({
      in: { next: () => new Promise((resolve) => { input = resolve; }), drop() {} },
      out: { send: async (data) => outgoing.push(JSON.parse(data)), close: async () => {}, drop() {} },
    }),
    getEntityFromIndex: () => null,
    message() {}, warning() {}, exec: (value) => execs.push(value),
  };
  const globals = {
    mirv,
    Date: { now: () => time },
    __FLUENT_OBSERVER_WS_URL__: 'ws://127.0.0.1:3199/observer-hlae',
    AdvancedfxConCommand: class {
      constructor(fn) { this.fn = fn; }
      register(name) { commands.set(name, this.fn); }
      unregister() {}
    },
  };
  vm.runInNewContext(source, globals);
  const frame = async () => {
    hooks.clientFrameStageNotify({ curStage: 0, isBefore: true });
    await setImmediate();
  };
  const receive = async (type, data, cameraEpoch) => {
    input(JSON.stringify({ type, data, cameraEpoch }));
    await setImmediate();
    await frame();
  };
  const mode = (manualSuppressEnabled) => receive('set_director_mode', { autoCinematic: true, manualSuppressEnabled });
  const selectPlayer = () => commands.get('fo_manual_spec')({ argC: () => 2, argV: () => '4' });
  const point = (x) => ({ x, y: 0, z: 0, rX: 0, rY: 0, rZ: 0, fov: 90 });
  const play = (clipId, cameraEpoch, isManual = false) => receive('play_cinematic', {
    clipId, isManual, returnToPov: true, waypoints: [point(0), point(100)],
  }, cameraEpoch);
  const started = (clipId) => outgoing.some(({ type, data }) => type === 'cinematic_started' && data.clipId === clipId);

  try {
    await frame();
    await mode(true);
    selectPlayer();
    assert.ok(outgoing.some(({ type, data }) => type === 'manual_spec_press' && data.cameraEpoch === 1));
    await play('stale', 0);
    await play('auto-during-hold', 1);
    assert.equal(started('stale') || started('auto-during-hold'), false);
    await play('manual-preview', 1, true);
    assert.equal(started('manual-preview'), true);
    await receive('stop_cinematic', { returnToPov: false }, 1);
    assert.equal(outgoing.some(({ type, data }) => type === 'cinematic_finished' && data.clipId === 'manual-preview'), false);
    const stopAt = execs.length;
    await receive('stop_cinematic', { emergency: true, returnToPov: true }, 1);
    assert.ok(outgoing.some(({ type, data }) => type === 'cinematic_finished' && data.clipId === 'manual-preview'));
    assert.ok(execs.slice(stopAt).every((cmd) => !/spec_mode 2|spec_player|spec_goto/.test(cmd)));

    time = 10999;
    await play('last-ms-of-hold', 1);
    assert.equal(started('last-ms-of-hold'), false);
    time = 11000;
    await play('after-hold', 1);
    assert.equal(started('after-hold'), true);
    time = 11200;
    selectPlayer();
    await mode(false);
    input(null);
    await setImmediate();
    time = 12701;
    await frame();
    const reconnect = outgoing.filter(({ type }) => type === 'hello').at(-1).data;
    assert.equal(reconnect.cameraEpoch, 2);
    assert.equal(reconnect.manualSuppressUntilMs, 0);
    selectPlayer();
    await mode(false);
    await play('manual-suppression-disabled', 2);
    assert.equal(started('manual-suppression-disabled'), true);
  } finally {
    globals['fluent_observer_hlae/v2'].cleanup();
    input?.(null);
  }
});
