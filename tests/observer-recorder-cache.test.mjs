import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecorderCache } from '../server/observer/recorder-cache.mjs';

function fixture() {
  const cache = createRecorderCache();
  const input = {
    cinematics: [{ id: 'a', name: 'A', map: 'de_mirage', cameras: [{ id: 'a1', name: 'Camera', waypoints: [1, 2] }] }],
    revision: 1, waypoints: [{ x: 0, y: 0 }, { x: 300, y: 400 }],
    menu: { targetZoneId: 'a', durationSec: 5, selectedRow: 1 }, liveMap: 'de_mirage', liveConnected: true,
  };
  return { cache, input, read: () => cache.derive(input) };
}

test('idle director frames reuse menus, path copies and path length scans', () => {
  const { cache, input, read } = fixture(), first = read();
  assert.equal(first.pathLength, 500); assert.equal(first.estimatedSpeed, 100);
  assert.notEqual(first.waypoints, input.waypoints); assert.notEqual(first.waypoints[0], input.waypoints[0]);
  for (let index = 0; index < 1000; index++) { const next = read(); assert.equal(next.waypoints, first.waypoints); assert.equal(next.menu, first.menu); }
  assert.deepEqual(cache.metrics, { presetBuilds: 1, pathCopies: 1, pathScans: 1, menuBuilds: 1 });
  input.menu.durationSec = 10;
  assert.equal(read().estimatedSpeed, 50); assert.equal(cache.metrics.pathScans, 1); assert.equal(cache.metrics.menuBuilds, 2);
  input.waypoints = [{ x: 0, y: 0 }, { x: 0, y: 20 }]; assert.equal(read().pathLength, 20); assert.equal(cache.metrics.pathCopies, 2);
});

test('map and preset changes invalidate derived menus and stale-target cleanup still runs', () => {
  const { cache, input, read } = fixture(); read();
  input.cinematics[0] = { ...input.cinematics[0], name: 'Renamed', cameras: [] }; input.revision++;
  assert.equal(read().menu.targetZoneName, 'Renamed'); assert.equal(read().menu.availableZones[0].cameraCount, 0);
  input.liveMap = 'de_nuke'; const otherMap = read();
  assert.equal(input.menu.targetZoneId, ''); assert.equal(otherMap.menu.targetZoneId, ''); assert.equal(otherMap.menu.availableZones.length, 0);
  input.menu.targetZoneId = 'deleted'; read(); assert.equal(input.menu.targetZoneId, '');
  input.menu.targetZoneId = 'a'; input.liveConnected = false; assert.equal(read().map, 'de_mirage');
  input.cinematics = []; assert.equal(read().menu.targetZoneId, ''); assert.equal(input.menu.targetZoneId, '');
  assert.equal(cache.metrics.pathScans, 1);
});
