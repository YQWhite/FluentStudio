// Windows may allocate port 0 to a port rejected by Fetch's unsafe-port rules.
export async function listenForFetch(app) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const server = await new Promise((resolve, reject) => { const pending = app.listen(0, '127.0.0.1', () => resolve(pending)); pending.once('error', reject); });
    try {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/healthz', { method: 'HEAD', signal: AbortSignal.timeout(3000) });
      await response.arrayBuffer();
      return server;
    } catch (error) {
      server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
      if (error.cause?.message !== 'bad port') throw error;
    }
  }
  throw new Error('No Fetch-compatible test port was allocated');
}
