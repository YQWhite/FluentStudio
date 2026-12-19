import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CinematicPredictor } from '../server/observer/cinematic-predictor.mjs';
import { validateObserverConfiguration } from '../server/observer/configuration.mjs';

const filename = fileURLToPath(new URL('../observer-assets/data/cinematics.json', import.meta.url));
const library = JSON.parse(readFileSync(filename, 'utf8'));
const all = library.cinematics;
const added = all.filter(zone => zone.source === 'mulnx-campacks');
const byId = new Map(added.map(zone => [zone.id, zone]));
const now = 1800000000000;
const createEngine = () => new CinematicPredictor(filename, { readOnly: true });

test('observer defaults load and round-trip with the 74-zone library without default test cameras', () => {
  const director = createEngine();
  assert.ok(!director.loadError);
  const saved = validateObserverConfiguration({
    version: 1, strategy: {}, onboarded: false, cinematicEnabled: false, cinematics: director.configuration(),
  });
  assert.deepEqual(saved.cinematics, library);
  director.applyConfiguration(saved.cinematics, saved.cinematics);
  assert.deepEqual(director.configuration(), library);
  assert.equal(all.length, 74);
  assert.equal(added.length, 62);
  assert.deepEqual(all.slice(12), added);
  assert.equal(byId.size, added.length);
  const cameras = all.flatMap(zone => zone.cameras);
  assert.equal(cameras.length, 77);
  assert.equal(new Set(cameras.map(c => c.id)).size, cameras.length);
  assert.equal(library.settings.enabled, false);
  assert.equal(library.settings.dynamicChainEnabled, true);
  assert.equal(library.settings.autoQueueAnyMatchingZone, false);
  assert.equal(library.settings.defaultLookaheadSec, 0.7);
  assert.equal(library.settings.maxChainDepth, 2);
  function counts(key) {
    const result = {};
    for (const zone of added) result[key(zone)] = (result[key(zone)] ?? 0) + 1;
    return result;
  }
  assert.deepEqual(counts(z => z.map), {
    de_ancient: 9, de_anubis: 8, de_cache: 8, de_dust2: 9, de_inferno: 11, de_mirage: 8, de_nuke: 9,
  });
  assert.deepEqual(counts(z => z.trigger.type), { zone_entry: 46, bomb_planted: 13, match_pause: 3 });
  for (const zone of added) {
    assert.equal(zone.enabled, true, zone.id);
    assert.equal(zone.cameras.length, 1, zone.id);
    const [{ camera, waypoints }] = zone.cameras;
    assert.ok(camera.durationSec >= 0.3 && camera.durationSec <= 180, zone.id);
    assert.ok(waypoints.length >= 2 && waypoints.length <= 2500, zone.id);
    for (const point of waypoints) {
      assert.ok(['x', 'y', 'z', 'rX', 'rY', 'rZ', 'fov'].every(k => Number.isFinite(point[k])), zone.id);
    }
  }
});

// Place the smallest eligible group on the centre line, moving along the first segment.
function matchingFrame(zone) {
  const t = zone.trigger;
  let [x, y, z] = t.center;
  let angle = t.headingDeg * Math.PI / 180;
  let speed = t.minSpeed + 35;
  if (t.movementMode === 'trajectory') {
    const [a, b] = t.movementPath;
    x = (a[0] + b[0]) / 2;
    y = (a[1] + b[1]) / 2;
    angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
  } else if (t.movementMode !== 'directional') {
    speed = 0;
  }
  return {
    map: zone.map, elapsedSec: Math.round((t.roundTimeMinSec + t.roundTimeMaxSec) / 2),
    round: 1, roundPhase: 'live', isPaused: t.type === 'match_pause', bombPlanted: t.type === 'bomb_planted',
    players: Array.from({ length: t.minPlayers }, (_, i) => ({
      name: 'actor' + i, steamid: String(i + 1), alive: true, health: 100, team: t.team === 'ANY' ? 'T' : t.team,
      x: x + i, y, z, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, vz: 0,
    })),
  };
}

function start(engine, zone, frame = matchingFrame(zone), risk = {}) {
  engine.resetRuntime();
  // Isolate one candidate to avoid random tie-breaking with overlapping zones.
  engine.cinematics = [zone];
  engine.settings.enabled = true;
  return engine.evaluate(frame, risk, now).event;
}

test('CamPacks triggers check map, player group, movement, phase, risk and exit', () => {
  const engine = createEngine();
  for (const zone of added) {
    const t = zone.trigger;
    const event = start(engine, zone);
    assert.equal(event?.type, 'start', zone.id);
    assert.equal(event.playback.cameraId, zone.cameras[0].id, zone.id);
    if (zone.cameras[0].stopOnPlayerExit) {
      const frame = matchingFrame(zone);
      for (const player of frame.players) player.x += 2000;
      assert.equal(engine.evaluate(frame, {}, now + 80).event?.type, 'zone_exit_stop', zone.id);
    }
    function reject(change, risk) {
      const frame = matchingFrame(zone);
      change(frame);
      assert.ok(!start(engine, zone, frame, risk), zone.id + ' accepted ' + change);
    }
    reject(f => { f.map = 'de_unrelated'; });
    if (t.type === 'match_pause') {
      reject(f => { f.isPaused = false; });
      start(engine, zone);
      const resume = { ...matchingFrame(zone), isPaused: false };
      assert.equal(engine.evaluate(resume, {}, now + 1000).event?.type, 'pause_end_stop', zone.id);
      continue;
    }
    reject(f => f.players.pop());
    reject(f => f.players.forEach(p => { p.team = t.team === 'CT' ? 'T' : 'CT'; }));
    reject(f => f.players.forEach(p => { p.x += 3750; }));
    reject(() => {}, { maxKillProb: 1 });
    if (t.type === 'bomb_planted') reject(f => { f.bombPlanted = false; });
    if (['trajectory', 'directional'].includes(t.movementMode)) {
      reject(f => f.players.forEach(p => { p.vx = p.vy = 0; }));
      reject(f => f.players.forEach(p => { p.vx *= -1; p.vy *= -1; }));
    } else if (t.movementMode === 'stationary_hold') {
      reject(f => f.players.forEach(p => { p.vx = 144; }));
    }
  }
});

test('CamPacks handoffs require eligible targets and suppression expires after playback', () => {
  const engine = createEngine();
  let links = 0;
  let suppressed = 0;
  for (const zone of added) {
    for (const rule of zone.suppressionRules) {
      start(engine, zone);
      engine.cinematics = added;
      for (const id of rule.targetZoneIds) {
        assert.equal(byId.get(id)?.map, zone.map, id);
        assert.notEqual(id, zone.id);
        assert.ok(engine.getZoneSuppressionState(id, now + 1).blocked, id);
        const options = { isAuto: true, isChainHandoff: true };
        assert.equal(engine.triggerManual(id, 'blocked', now + 20, [], [], null, options), null, id);
        suppressed++;
      }
      engine.stopPlayback('test', false, now + 300, { isChainHandoff: false });
      const expiry = now + 300 + rule.durationSec * 1000;
      for (const id of rule.targetZoneIds) {
        assert.ok(engine.getZoneSuppressionState(id, expiry - 1).blocked, id);
        assert.ok(!engine.getZoneSuppressionState(id, expiry + 1).blocked, id);
      }
    }
    for (const rule of zone.chainRules) {
      const target = byId.get(rule.targetZoneId);
      assert.equal(target?.map, zone.map, zone.id);
      assert.notEqual(target.id, zone.id);
      assert.equal(target.cameras[0].id, rule.targetCameraId);
      const first = start(engine, zone).playback;
      engine.cinematics = [zone, target];
      const threshold = now + rule.minProgress * first.durationSec * 1000;
      const frame = matchingFrame(target);
      assert.equal(engine.evaluate(frame, {}, Math.floor(threshold - 90)).event, null, zone.id);
      assert.equal(engine.evaluate({ ...frame, players: [] }, {}, Math.ceil(threshold + 20)).event, null, zone.id);
      const next = engine.evaluate(frame, {}, Math.ceil(threshold + 150)).event;
      assert.equal(next?.type, 'chain_start', zone.id + ' -> ' + target.id);
      assert.equal(next.playback.zoneId, target.id);
      assert.equal(next.playback.cameraId, rule.targetCameraId);
      links++;
    }
  }
  assert.equal(links, 43);
  assert.equal(suppressed, 177);
});
