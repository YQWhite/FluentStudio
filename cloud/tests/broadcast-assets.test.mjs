import test from 'node:test';
import assert from 'node:assert/strict';
import { broadcastAssets, broadcastAssetRoutes } from '../broadcast-assets.mjs';

test('holiday gift music is served as an inline, immutable broadcast asset', async () => {
  const registered = new Map();
  const app = { get(route, handler) { registered.set(route, handler); } };
  const signing = [];
  const storage = {
    configured: true,
    async presignedGet(key, options) { signing.push({ key, options }); return 'https://objects.example/signed'; },
  };
  broadcastAssetRoutes(app, storage);
  const music = broadcastAssets.find(asset => asset.route.endsWith('/christmas-gift-2026'));
  assert.ok(music);
  assert.equal(music.size, 1414217);
  assert.equal(music.contentType, 'audio/mpeg');
  assert.ok(music.key.includes('/broadcast-assets/christmas-gift-2026/'));
  const redirect = { redirect(status, value) { this.statusCode = status; this.location = value; } };
  const response = { ...redirect, headers: {}, set(name, value) { this.headers[name] = value; return this; } };
  await registered.get(music.route)({ method: 'GET' }, response);
  assert.equal(response.statusCode, 302);
  assert.equal(response.location, 'https://objects.example/signed');
  assert.equal(response.headers['Cross-Origin-Resource-Policy'], 'cross-origin');
  assert.deepEqual(signing[0], { key: music.key, options: {
    filename: 'padoru-gift.mp3', contentType: 'audio/mpeg', expiresIn: 300, disposition: 'inline',
  } });
});
