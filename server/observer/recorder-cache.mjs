// Recording paths and preset menus change much less often than director frames.
export function createRecorderCache() {
  let presets, presetRevision, byId = new Map(), byMap = new Map();
  let points, copiedPoints = [], pathLength = 0;
  let previousMenu, previousTarget, previousMap, cachedMenu;
  const metrics = { presetBuilds: 0, pathCopies: 0, pathScans: 0, menuBuilds: 0 };
  return {
    metrics,
    derive({ cinematics, revision, waypoints, menu, liveMap, liveConnected }) {
      const presetsChanged = presets !== cinematics || presetRevision !== revision;
      if (presetsChanged) {
        presets = cinematics; presetRevision = revision; byId = new Map(); byMap = new Map();
        for (const zone of cinematics) {
          byId.set(zone.id, zone);
          if (!byMap.has(zone.map)) byMap.set(zone.map, []);
          byMap.get(zone.map).push({ id: zone.id, name: zone.name, cameraCount: zone.cameras?.length || 0, triggerType: zone.trigger?.type || 'zone_entry' });
        }
        metrics.presetBuilds++;
      }
      let target = byId.get(menu.targetZoneId) || null;
      // This validation also runs on cache hits: clearing an invalid target is a side effect.
      if (target && liveConnected && target.map !== liveMap) target = null;
      if (menu.targetZoneId && !target) menu.targetZoneId = '';
      const map = target && !liveConnected ? target.map : liveMap;
      if (points !== waypoints) {
        points = waypoints;
        copiedPoints = Array.isArray(waypoints) ? waypoints.map(point => ({ ...point })) : [];
        let length = 0;
        for (let index = 1; index < copiedPoints.length; index++) {
          const before = copiedPoints[index - 1], after = copiedPoints[index];
          length += Math.hypot(Number(after.x || 0) - Number(before.x || 0), Number(after.y || 0) - Number(before.y || 0), Number(after.z || 0) - Number(before.z || 0));
        }
        pathLength = Math.round(length); metrics.pathCopies++; metrics.pathScans++;
      }
      const menuChanged = !previousMenu || Object.keys(menu).length !== Object.keys(previousMenu).length || Object.keys(menu).some(key => !Object.is(menu[key], previousMenu[key]));
      if (presetsChanged || menuChanged || previousTarget !== target || previousMap !== map) {
        const cameras = (target?.cameras || []).map(camera => ({
          id: camera.id, name: camera.name, weight: Number(camera.weight ?? 50),
          durationSec: Number(camera.camera?.durationSec ?? 5.2), lookAtMode: camera.camera?.lookAtMode || 'blend',
          waypointsCount: Array.isArray(camera.waypoints) ? camera.waypoints.length : 0, stopOnPlayerExit: Boolean(camera.stopOnPlayerExit),
        }));
        previousMenu = { ...menu }; previousTarget = target; previousMap = map;
        cachedMenu = { ...menu, targetZoneId: target?.id || '', targetZoneName: target?.name || '', targetZoneCameras: cameras, nextCameraIndex: target ? cameras.length + 1 : 1, availableZones: byMap.get(map) || [] };
        metrics.menuBuilds++;
      }
      return {
        waypoints: copiedPoints, waypointsCount: copiedPoints.length, pathLength,
        estimatedSpeed: copiedPoints.length >= 2 ? Math.round(pathLength / Math.max(0.3, Number(menu.durationSec || 5.5))) : 0,
        map, menu: cachedMenu,
      };
    },
  };
}
