import { randomInt } from 'node:crypto';

// An OS may be configured to allocate ephemeral ports such as 10080, which
// browsers and fetch reject before connecting. Bind a candidate in the IANA
// dynamic range instead; the listener itself reserves it, without a probe race.
// https://fetch.spec.whatwg.org/#port-blocking
export async function listenLoopback(server, port) {
  const automatic = port === 0;
  for (let attempt = 0; ; attempt++) {
    const candidate = automatic ? randomInt(49152, 65536) : port;
    try {
      await new Promise((resolve, reject) => {
        const failed = error => { server.off('listening', ready); reject(error); };
        const ready = () => { server.off('error', failed); resolve(); };
        server.once('error', failed);
        server.once('listening', ready);
        try { server.listen(candidate, '127.0.0.1'); }
        catch (error) { server.off('error', failed); server.off('listening', ready); reject(error); }
      });
      return;
    } catch (error) {
      if (!automatic || attempt >= 63 || !['EADDRINUSE', 'EACCES'].includes(error.code)) throw error;
    }
  }
}
