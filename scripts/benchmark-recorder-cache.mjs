import assert from 'node:assert/strict';
import { createRecorderCache } from '../server/observer/recorder-cache.mjs';

const waypoints = Array.from({ length: 500 }, (_, index) => ({ x: index * 3, y: Math.sin(index / 5) * 500, z: index % 10 }));
const cinematics = Array.from({ length: 80 }, (_, index) => ({ id: `zone-${index}`, name: `Zone ${index}`, map: 'de_mirage', cameras: [{ id: `camera-${index}`, name: 'Camera', waypoints, camera: { durationSec: 5.2 } }] }));
const menu = { targetZoneId: 'zone-0', durationSec: 5.5 };
const input = { waypoints, cinematics, menu, revision: 1, liveMap: 'de_mirage', liveConnected: true };
const frames = 10000, cache = createRecorderCache();
// The previous director did these path copies, distance scans and menu maps on every tick.
function legacy() {
  const target = cinematics.find(zone => zone.id === menu.targetZoneId), points = [...waypoints];
  let length = 0;
  for (let index = 1; index < points.length; index++) length += Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y, points[index].z - points[index - 1].z);
  const pathLength = Math.round(length);
  return {
    waypoints: points, pathLength, estimatedSpeed: Math.round(pathLength / menu.durationSec),
    menu: { ...menu, targetZoneCameras: target.cameras.map(camera => ({ id: camera.id, name: camera.name, weight: Number(camera.weight ?? 50), durationSec: Number(camera.camera?.durationSec ?? 5.2), lookAtMode: camera.camera?.lookAtMode || 'blend', waypointsCount: camera.waypoints.length, stopOnPlayerExit: Boolean(camera.stopOnPlayerExit) })),
      availableZones: cinematics.filter(zone => zone.map === input.liveMap).map(zone => ({ id: zone.id, name: zone.name, cameraCount: zone.cameras.length, triggerType: zone.trigger?.type || 'zone_entry' })) },
  };
}
const before = legacy(), after = cache.derive(input);
for (const key of ['waypoints', 'pathLength', 'estimatedSpeed']) assert.deepEqual(after[key], before[key]);
assert.deepEqual(after.menu.targetZoneCameras, before.menu.targetZoneCameras); assert.deepEqual(after.menu.availableZones, before.menu.availableZones);
for (let index = 0; index < 1000; index++) { legacy(); cache.derive(input); }
let started = performance.now(); for (let index = 0; index < frames; index++) legacy(); const legacyMs = performance.now() - started;
started = performance.now(); for (let index = 0; index < frames; index++) cache.derive(input); const cachedMs = performance.now() - started;
console.log(JSON.stringify({ kind: 'recorder-derived-cache', frames, waypoints: waypoints.length, zones: cinematics.length, legacyMs: Math.round(legacyMs * 100) / 100, cachedMs: Math.round(cachedMs * 100) / 100, legacyRebuilds: frames, cachedWork: cache.metrics }));
