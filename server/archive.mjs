import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { PACKAGE_LIMITS } from './package-media.mjs';

// Exporters await each operation. There is one capped input and compressed output
// in the worker; ZIP bytes go directly to disk and are never retained as a set.
export async function createArchive({ format, directory = os.tmpdir(), signal } = {}) {
  if (!PACKAGE_LIMITS[format]) throw new Error('归档格式无效');
  signal?.throwIfAborted();
  const parent = path.resolve(directory);
  const temporary = await fsp.mkdtemp(path.join(parent, '.fluent-archive-'));
  const filename = path.join(temporary, 'package.zip');
  async function removeTemporary() {
    if (path.dirname(temporary) !== parent || !path.basename(temporary).startsWith('.fluent-archive-')) throw new Error('归档暂存路径无效');
    await fsp.rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
  let worker;
  try {
    signal?.throwIfAborted();
    worker = typeof __FLUENT_ARCHIVE_WORKER__ !== 'undefined'
      ? new Worker(__FLUENT_ARCHIVE_WORKER__, { eval: true, workerData: { format, filename } })
      : new Worker(new URL('./archive-worker.mjs', import.meta.url), { workerData: { format, filename } });
  } catch (error) {
    await removeTemporary();
    throw error;
  }
  let sequence = 0, flight = null, closing = null, stopped = null, terminalError = null, finished = false;
  const cancelled = () => new DOMException('归档已取消', 'AbortError');
  function stopWorker() {
    if (!stopped) stopped = worker.terminate();
    return stopped;
  }
  function dispose() {
    if (closing) return closing;
    terminalError ||= cancelled();
    signal?.removeEventListener('abort', abort);
    if (flight) { const current = flight; flight = null; current.reject(terminalError); }
    closing = (async () => { try { await stopWorker(); } finally { await removeTemporary(); } })();
    return closing;
  }
  function fail(error) {
    terminalError ||= error;
    void dispose().catch(() => {});
  }
  const abort = () => fail(signal.reason instanceof Error ? signal.reason : cancelled());
  worker.on('message', ({ id, result, error }) => {
    if (!flight || flight.id !== id) return;
    if (error) { fail(Object.assign(new Error(error.message), { name: error.name })); return; }
    const current = flight; flight = null; current.resolve(result);
  });
  worker.on('error', fail);
  worker.on('exit', code => { if (!stopped) fail(new Error(`归档工作进程退出 (${code})`)); });
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  function request(action, input) {
    try {
      signal?.throwIfAborted();
      if (terminalError) throw terminalError;
      if (finished) throw new Error('归档已完成');
      // Reject concurrent calls instead of retaining an unbounded queue of assets.
      if (flight) throw new Error('归档操作必须逐项等待');
      return new Promise((resolve, reject) => {
        flight = { id: ++sequence, resolve, reject };
        try { worker.postMessage({ id: flight.id, action, ...input }); }
        catch (error) { fail(error); }
      });
    } catch (error) { return Promise.reject(error); }
  }
  return {
    asset: (reference, source) => request('asset', { reference, source }),
    inspect: (reference, source) => request('inspect', { reference, source }),
    entry: (name, source) => request('entry', { filename: name, source }),
    async finish({ fileOutput = false } = {}) {
      try {
        const details = await request('finish', {});
        finished = true;
        await stopWorker();
        signal?.throwIfAborted();
        if (fileOutput) return { path: filename, ...details, dispose };
        return await fsp.readFile(filename, { signal });
      } catch (error) { await dispose(); throw error; }
      finally { if (!fileOutput) await dispose(); }
    },
    dispose, temporary,
  };
}
export async function readArchiveEntry(entry, limit, { signal } = {}) {
  const chunks = []; let size = 0;
  signal?.throwIfAborted();
  for await (const chunk of entry.stream()) {
    signal?.throwIfAborted(); size += chunk.length;
    if (size > limit) throw new Error('归档解压内容超过声明大小');
    chunks.push(chunk);
  }
  if (size !== entry.uncompressedSize) throw new Error('归档内容与声明大小不符');
  return Buffer.concat(chunks);
}
export async function extractArchiveEntry(entry, filename, limit, { signal } = {}) {
  signal?.throwIfAborted();
  const handle = await fsp.open(filename, 'wx'); let size = 0, complete = false;
  try {
    for await (const chunk of entry.stream()) {
      signal?.throwIfAborted(); size += chunk.length;
      if (size > limit) throw new Error('归档解压内容超过声明大小');
      await handle.writeFile(chunk);
    }
    signal?.throwIfAborted();
    if (size !== entry.uncompressedSize) throw new Error('归档内容与声明大小不符');
    complete = true;
  } finally {
    await handle.close();
    if (!complete) await fsp.rm(filename, { force: true });
  }
  return size;
}
