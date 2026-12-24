import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';

export function archiveRequest(req, res) {
  const controller = new AbortController();
  const aborted = () => controller.abort();
  const closed = () => { if (!res.writableFinished) aborted(); };
  req.on('aborted', aborted); res.on('close', closed);
  return { signal: controller.signal, dispose() { req.off('aborted', aborted); res.off('close', closed); } };
}
export async function sendArchive(req, res, build, filename, contentType = 'application/zip') {
  const request = archiveRequest(req, res);
  let artifact;
  try {
    artifact = await build(request.signal);
    if (request.signal.aborted) return;
    res.type(contentType).set({ 'Content-Disposition': `attachment; filename="${filename}"`, 'Content-Length': String(artifact.size) });
    await pipeline(fs.createReadStream(artifact.path), res, { signal: request.signal });
  } catch (error) {
    if (request.signal.aborted || res.destroyed) return;
    if (res.headersSent) res.destroy(error);
    else res.status(error.status || 400).json({ error: error.message, ...(error.code && { code: error.code }) });
  } finally {
    request.dispose();
    await artifact?.dispose();
  }
}
