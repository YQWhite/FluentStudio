import { createHash } from 'node:crypto';
import { readmeAssets } from './readme-manifest.mjs';

// Only approved public files are served. Keep storage URLs, headers and credentials server-side.
export function readmeMediaRoutes(app, storage) {
  for (const { filename, sha256, size, contentType } of readmeAssets) {
    let cached;
    async function load() {
      const { body } = await storage.open('website/readme/' + sha256 + '/' + filename);
      const chunks = [];
      let total = 0;
      for await (const chunk of body) {
        total += chunk.length;
        if (total > size) throw new Error('Invalid image size');
        chunks.push(chunk);
      }
      const data = Buffer.concat(chunks);
      if (total !== size || createHash('sha256').update(data).digest('hex') !== sha256) throw new Error('Invalid image');
      return data;
    }
    app.get('/v1/readme/' + filename, async (_req, res) => {
      try {
        cached ??= load().catch(error => { cached = null; throw error; });
        const image = await cached;
        res.set({
          'Content-Type': contentType,
          'Cross-Origin-Resource-Policy': 'cross-origin',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          'Cache-Control': 'public, max-age=3600',
          'ETag': '"' + sha256 + '"',
        }).send(image);
      } catch { res.status(503).end(); }
    });
  }
}
