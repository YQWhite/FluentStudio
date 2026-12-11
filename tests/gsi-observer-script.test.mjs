import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const dir = new URL('../observer-assets/hlae/', import.meta.url);
const endpoint = 'ws://127.0.0.1:41399/observer-hlae?token=observer-test';
const source = (await readFile(new URL('fluent_observer_hlae.mjs', dir), 'utf8'))
  .replace('__FLUENT_OBSERVER_WS_URL__', JSON.stringify(endpoint));
const cfg = await readFile(new URL('fluent_campath_recorder.cfg', dir), 'utf8');
assert.doesNotMatch(cfg, /^bind "[0-9]"/m);
const stage = { curStage: 0, isBefore: true };
const view = { x: 0, y: 0, z: 0, rX: 0, rY: 0, rZ: 0, fov: 90 };
const shot = {
  clipId: 'pause-shot', useWallClock: true, holdAtEndUntilStop: true,
  waypoints: [view, { ...view, x: 100 }], camera: { durationSec: 1 },
};

// 创建脚本用的 HLAE 替身，记录指令和事件，无需启动 CS2 即可验证切镜。
function setup() {
  let now = 2000, inFlight = 0, selected = 1, observerMode = 2;
  const commands = new Map(), hooks = new Map();
  const bind = {};
  const steamId = i => `765611980000000${String(i).padStart(2, '0')}`;
  const outgoing = [], executed = [], warnings = [], peers = [];
  const runGameCommand = (value) => {
    for (const command of value.split(';').map(part => part.trim())) {
      const mode = /^spec_mode (\d+)$/.exec(command);
      if (mode) observerMode = Number(mode[1]);
      const target = /^spec_player (\d+)$/.exec(command);
      if (target) selected = Number(target[1]);
      const slot = /^slot(\d+)$/.exec(command);
      if (slot && observerMode === 2) selected = Number(slot[1]);
    }
  };
  function peer() {
    const pending = [];
    const received = [];
    return {
      in: { next: () => received.length ? Promise.resolve(received.shift()) : new Promise(resolve => pending.push(resolve)), drop() {} },
      out: {
        async send(raw) {
          assert.equal(inFlight++, 0, 'HLAE permits one in-flight send');
          outgoing.push(JSON.parse(raw));
          await Promise.resolve();
          inFlight--;
        },
        async close() { assert.equal(inFlight, 0); },
        drop() {},
      },
      receive(raw) { if (pending.length) pending.shift()(raw); else received.push(raw); },
    };
  }
  function events(type) {
    return {
      on: (id, fn) => { assert.equal(hooks.has(type), false); hooks.set(type, { id, fn }); },
      off: id => { if (hooks.get(type)?.id === id) hooks.delete(type); },
    };
  }
  const context = vm.createContext({
    Date: { now: () => now },
    AdvancedfxConCommand: class {
      constructor(fn) { this.fn = fn; }
      register(name) { this.name = name; assert.equal(commands.has(name), false); commands.set(name, this.fn); }
      unregister() { commands.delete(this.name); }
    },
    mirv: {
      events: Object.fromEntries(['cViewRenderSetupView', 'clientFrameStageNotify', 'gameEvent'].map(type => [type, events(type)])),
      async connect_async(url) { assert.equal(url, endpoint); const next = peer(); peers.push(next); return next; },
      getEntityFromSplitScreenPlayer: () => ({ isPlayerController: () => true, getPlayerPawnHandle: () => 100 }),
      getEntityFromIndex: i => i === 100
        ? { getObserverMode: () => observerMode, getObserverTargetHandle: () => observerMode === 4 ? 0 : selected, isPlayerPawn: () => false }
        : i <= 34 && i > 0 ? { isPlayerController: () => true, isPlayerPawn: () => false, getTeam: () => 1, getSteamId: () => i <= 10 ? `fake${i}` : steamId(i) } : null,
      isHandleValid: value => value > 0,
      getHandleEntryIndex: value => value,
      exec: value => {
        const binding = /^bind ([0-9]) "([^"]+)"$/.exec(value);
        if (binding) { assert.ok(commands.has('fo_manual_spec')); bind[binding[1]] = binding[2]; return; }
        executed.push(value);
        runGameCommand(value);
      },
      message() {},
      warning: value => warnings.push(value),
    },
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const command = (name, ...args) => commands.get(name)({ argC: () => args.length + 1, argV: i => args[i - 1] });
  return {
    executed, outgoing, warnings, peers,
    load: () => vm.runInContext(source, context),
    async tick() { hooks.get('clientFrameStageNotify').fn(stage); await settle(); },
    view: () => hooks.get('cViewRenderSetupView').fn({ currentView: view, curTime: 5 }),
    advance: ms => { now += ms; },
    async receive(type, data, cameraEpoch, connection = peers.at(-1)) {
      connection.receive(JSON.stringify({ type, data, cameraEpoch }));
      await settle();
    },
    async disconnect() { peers.at(-1).receive(null); await settle(); },
    command, steamId,
    get selected() { return selected; },
    get observerMode() { return observerMode; },
    key(num) {
      for (const part of bind[num].split(';').map(value => value.trim())) {
        const [name, ...args] = part.split(/\s+/);
        if (commands.has(name)) command(name, ...args);
        else runGameCommand(part);
      }
    },
  };
}

test('observer loads, connects and reconnects without manipulating the camera until explicitly enabled', async () => {
  const h = setup();
  h.load();
  await h.tick();
  assert.deepEqual(h.outgoing[0].data.cameraEpoch, 0);
  h.command('fo_auto', '1');
  h.key('5');
  await h.receive('spec_player', { steamid: 'fake8' }, 0);
  await h.receive('play_cinematic', shot, 0);
  await h.receive('exec', 'unrestricted command', 0);
  await h.receive('set_waypoints', []);
  await h.receive('set_recording_mode', { enabled: false });
  await h.tick();
  assert.deepEqual(h.executed, ['spec_autodirector 0; slot5']);
  assert.equal(h.selected, 5);
  assert.equal(h.outgoing.filter(message => message.type === 'manual_spec_press').length, 0);

  await h.receive('set_director_mode', { autoObserve: true, autoCinematic: true, manualSuppressEnabled: true });
  await h.receive('play_cinematic', shot, 0);
  await h.tick();
  assert.ok(h.executed.some(command => command.includes('spec_goto')));
  h.executed.length = 0;
  await h.disconnect();
  assert.equal(h.view(), undefined);
  h.advance(1500);
  await h.tick();
  await h.receive('spec_player', { steamid: 'fake8' }, 0);
  await h.tick();
  assert.deepEqual(h.executed, []);
  assert.deepEqual(h.warnings, []);
});

test('manual slot keys interrupt automatic wall-clock playback, roll the window and reject late commands', async () => {
  const h = setup();
  h.load();
  await h.tick();
  await h.receive('set_director_mode', { autoObserve: true, autoCinematic: true, manualSuppressEnabled: true });
  await h.receive('play_cinematic', shot, 0);
  await h.tick();
  assert.ok(h.view());

  // The old epoch is already sitting in the frame inbox when a game bind runs.
  await h.receive('play_cinematic', { ...shot, clipId: 'queued' }, 0);
  h.executed.length = 0;
  h.key('2');
  assert.equal(h.view(), undefined);
  await h.tick();
  assert.equal(h.observerMode, 2);
  assert.equal(h.selected, 2);
  assert.deepEqual(h.executed, ['spec_autodirector 0; spec_mode 2; slot2']);
  h.executed.length = 0;
  h.advance(700);
  h.key('2');
  assert.equal(h.selected, 2);
  await h.tick();
  assert.deepEqual(h.executed, ['spec_autodirector 0; slot2']);
  h.executed.length = 0;
  const presses = h.outgoing.filter(message => message.type === 'manual_spec_press').map(message => message.data);
  assert.deepEqual(presses, [
    { slot: 2, at: 2000, cameraEpoch: 1 },
    { slot: 2, at: 2700, cameraEpoch: 2 },
  ]);

  h.advance(999);
  await h.receive('spec_player', { steamid: 'fake8' }, 2);
  await h.receive('play_cinematic', shot, 2);
  assert.deepEqual(h.executed, []);
  // A frame that runs after the window still cannot play commands received during it.
  h.advance(1);
  await h.receive('play_cinematic', shot, 1);
  await h.receive('spec_player', { steamid: 'fake8' }, 1);
  await h.tick();
  assert.deepEqual(h.executed, []);

  await h.receive('spec_player', { steamid: 'fake8' }, 2);
  await h.tick();
  assert.deepEqual(h.executed, ['spec_player 8']);
  await h.tick();
  assert.equal(h.outgoing.filter(message => message.type === 'manual_spec_press').length, 2);
  assert.deepEqual(h.warnings, []);
});

test('slot 0 interrupts an automatic cinematic even with manual suppression off', async () => {
  const h = setup();
  h.load();
  await h.tick();
  await h.receive('set_director_mode', { autoCinematic: true, manualSuppressEnabled: false });
  await h.receive('play_cinematic', shot, 0);
  await h.tick();
  assert.ok(h.view());
  assert.equal(h.observerMode, 4);

  h.key('0');
  assert.equal(h.view(), undefined);
  await h.receive('play_cinematic', { ...shot, clipId: 'new-during-takeover' }, 1);
  await h.tick();
  assert.equal(h.observerMode, 2);
  assert.equal(h.selected, 10);
  assert.equal(h.view(), undefined);
  assert.equal(h.outgoing.find(message => message.type === 'manual_spec_press').data.slot, 10);

  h.advance(1000);
  await h.receive('play_cinematic', { ...shot, clipId: 'after-takeover' }, 1);
  await h.tick();
  assert.ok(h.view());
});

test('number keys resolve a GSI slot against game entities with AI disabled', async () => {
  const h = setup();
  h.load();
  await h.tick();
  const slots = Array(10).fill(null);
  slots[0] = h.steamId(24);
  slots[9] = h.steamId(33);
  await h.receive('observer_slots', slots);
  await h.tick();
  h.key('1');
  assert.equal(h.selected, 1);
  await h.tick();
  assert.equal(h.selected, 24);
  h.key('0');
  await h.tick();
  assert.equal(h.selected, 33);
  assert.deepEqual(h.executed, ['spec_autodirector 0; spec_player 24', 'spec_autodirector 0; spec_player 33']);

  h.advance(5100);
  h.key('1');
  await h.tick();
  assert.equal(h.executed.at(-1), 'spec_autodirector 0; slot1');
});

test('reload the script registration without leaving a live callback or replaying the prior WS inbox', async () => {
  const h = setup();
  h.load();
  await h.tick();
  await h.receive('set_director_mode', { autoObserve: true });
  await h.receive('spec_player', { steamid: 'fake8' }, 0);
  h.load();
  await h.tick();
  assert.equal(h.peers.length, 2);
  await h.receive('spec_player', { steamid: 'fake8' }, 0, h.peers[0]);
  await h.tick();
  assert.deepEqual(h.executed, []);
  assert.deepEqual(h.warnings, []);
});
