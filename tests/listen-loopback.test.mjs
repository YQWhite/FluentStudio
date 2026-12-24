import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { listenLoopback } from '../server/listen-loopback.mjs';

test('automatically allocated loopback HTTP ports are browser accessible and distinct', async t => {
  const servers = Array.from({ length: 3 }, () => http.createServer((_request, response) => response.end('ready')));
  t.after(async () => { await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve)))); });
  await Promise.all(servers.map(server => listenLoopback(server, 0)));
  const ports = servers.map(server => server.address().port);
  assert.equal(new Set(ports).size, servers.length);
  for (const [index, port] of ports.entries()) {
    assert.ok(port >= 49152 && port <= 65535);
    assert.equal(servers[index].address().address, '127.0.0.1');
    assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), 'ready');
    assert.equal(servers[index].listenerCount('error'), 0);
  }
});

test('an explicitly requested occupied port rejects instead of silently changing ports', async t => {
  const first = http.createServer(), second = http.createServer();
  const previousListening = second.listeners('listening');
  t.after(async () => { await Promise.all([first, second].map(server => new Promise(resolve => server.close(resolve)))); });
  await listenLoopback(first, 0);
  await assert.rejects(listenLoopback(second, first.address().port), { code: 'EADDRINUSE' });
  assert.equal(second.listening, false);
  assert.equal(second.listenerCount('error'), 0);
  assert.deepEqual(second.listeners('listening'), previousListening);
});
