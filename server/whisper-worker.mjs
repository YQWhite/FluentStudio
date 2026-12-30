import { createInterface } from 'node:readline';

// This protocol is serial. Only one PCM buffer can be in flight, including
// while the OS pipe is applying backpressure.
export function createWhisperWorker({ spawnImpl, helper, dll, model, env, onFailure }) {
  const child = spawnImpl(helper, [dll, model], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let pending, closed = false;
  function stop(error = new Error('识别已停止'), intentional = false) {
    if (closed) return;
    closed = true;
    lines.close();
    child.kill();
    if (pending) { clearTimeout(pending.timer); pending.reject(error); pending = undefined; }
    else if (!intentional) onFailure(error);
  }
  function wait(starting) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => stop(new Error('识别超时，请重试')), 90000);
      pending = { starting, resolve, reject, timer, segments: [] };
    });
  }
  const ready = wait(true);
  const failed = () => stop(new Error('本地识别程序已退出，请重试'));
  child.once('error', failed);
  child.once('close', failed);
  child.stdin.on('error', failed);
  child.stdout.on('error', failed);
  lines.on('error', failed);
  lines.on('line', line => {
    if (!pending) return;
    const [kind, start, end, raw] = line.split('\t');
    if (!pending.starting && kind === 'S') {
      const text = raw?.trim();
      if (text && pending.segments.length < 100 && Number(end) > Number(start))
        pending.segments.push({ text, start: Math.max(0, Number(start)), end: Number(end) });
      return;
    }
    if (pending.starting ? line !== 'READY' : kind !== 'DONE' && kind !== 'ERROR') return failed();
    clearTimeout(pending.timer);
    if (kind === 'ERROR') pending.reject(new Error('此段识别未完成，可继续手动试听'));
    else pending.resolve(pending.segments);
    pending = undefined;
  });
  return {
    ready,
    get closed() { return closed; },
    async recognize(wave, language, adaptive) {
      if (closed || pending) throw new Error('本地识别程序未就绪');
      const count = Math.floor((wave.length - 44) / 6) * 3;
      if (count <= 0 || count > 48000 * 20 || wave.readUInt32LE(24) !== 48000 ||
          wave.readUInt16LE(22) !== 1 || wave.readUInt16LE(34) !== 16) throw new Error('录音格式无效');
      const header = Buffer.alloc(8);
      header.writeUInt32LE(count);
      header.writeUInt32LE((language === 'zh' ? 1 : language === 'en' ? 2 : 0) | (adaptive ? 4 : 0), 4);
      const result = wait(false);
      child.stdin.write(header);
      child.stdin.write(wave.subarray(44, 44 + count * 2));
      return result;
    },
    close: () => stop(undefined, true),
  };
}
