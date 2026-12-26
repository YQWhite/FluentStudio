import http from 'node:http';

// Close the listener, finish active responses, then close databases and jobs.
export function listenService(service, { port, host = '127.0.0.1', onReady = () => {}, onError = error => { console.error(error); process.exitCode = 1; } }) {
  let stopping, draining = false;
  const server = http.createServer((req, res) => { if (draining) res.setHeader('Connection', 'close'); service.app(req, res); });
  server.requestTimeout = 120000; server.headersTimeout = 60000;
  server.on('error', onError); server.listen(port, host, onReady);
  const stop = () => {
    if (stopping) return stopping;
    draining = true;
    stopping = new Promise((resolve, reject) => server.close(error => {
      if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') { reject(error); return; }
      Promise.resolve().then(() => service.settle?.()).then(() => service.close()).then(resolve, reject);
    }));
    server.closeIdleConnections(); return stopping;
  };
  const shutdown = () => { void stop().then(() => process.exit(0), error => { console.error('Service shutdown failed:', error.message); process.exitCode = 1; }); };
  process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown);
  server.once('close', () => { process.removeListener('SIGTERM', shutdown); process.removeListener('SIGINT', shutdown); });
  return { server, stop, get draining() { return draining; } };
}
