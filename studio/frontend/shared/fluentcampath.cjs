'use strict';

const FORMAT = 'fluentcampath';
const VERSION = 1;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_PRESETS = 500;

function fail(message) { throw Object.assign(new Error(message), { status: 400 }); }

function parseFluentCampath(input) {
  let value = input;
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    if (input.byteLength < 2 || input.byteLength > MAX_BYTES) fail('镜头配置文件大小无效');
    try { value = JSON.parse(Buffer.from(input).toString('utf8').replace(/^\uFEFF/, '')); }
    catch { fail('镜头配置文件不是有效的 JSON'); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.format !== FORMAT || value.version !== VERSION ||
      !Array.isArray(value.cinematics) || value.cinematics.length < 1 || value.cinematics.length > MAX_PRESETS) fail('镜头配置文件格式无效或版本不受支持');
  const ids = new Set();
  for (const zone of value.cinematics) {
    if (!zone || typeof zone !== 'object' || Array.isArray(zone) || typeof zone.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(zone.id) ||
        typeof zone.name !== 'string' || !zone.name.trim() || zone.name.length > 120 || typeof zone.map !== 'string' || zone.map.length > 80 ||
        !Array.isArray(zone.cameras) || zone.cameras.length > 64 || !zone.trigger || typeof zone.trigger !== 'object' || Array.isArray(zone.trigger)) fail('镜头预设内容无效');
    if (ids.has(zone.id)) fail('镜头配置文件包含重复预设');
    ids.add(zone.id);
    for (const camera of zone.cameras) {
      if (!camera || typeof camera !== 'object' || Array.isArray(camera) || typeof camera.id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(camera.id) ||
          !Array.isArray(camera.waypoints) || camera.waypoints.length > 1000) fail('摄像机路径内容无效');
      for (const point of camera.waypoints) {
        if (!point || typeof point !== 'object' || Array.isArray(point) ||
            Object.values(point).some(component => typeof component !== 'number' || !Number.isFinite(component))) fail('摄像机路径航点无效');
      }
    }
  }
  const copy = { format: FORMAT, version: VERSION, cinematics: structuredClone(value.cinematics) };
  if (value.exportedAt !== undefined && Number.isSafeInteger(value.exportedAt)) copy.exportedAt = value.exportedAt;
  if (Buffer.byteLength(JSON.stringify(copy)) > MAX_BYTES) fail('镜头配置内容过大');
  return copy;
}

function createFluentCampath(cinematics, now = Date.now()) {
  return parseFluentCampath({ format: FORMAT, version: VERSION, exportedAt: now, cinematics });
}

module.exports = { FORMAT, VERSION, MAX_BYTES, MAX_PRESETS, parseFluentCampath, createFluentCampath };
