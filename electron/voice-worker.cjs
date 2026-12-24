const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const VOICE_SHUTDOWN_BUDGET_MS = 12000;

function createVoiceWorker({ binary, args = [], env = {}, onSnapshot, onRecording, onCaptureError, onExit,
  shutdownBudgetMs = VOICE_SHUTDOWN_BUDGET_MS }) {
  const child = spawn(binary, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, PYTHONUTF8: '1', ...env } });
  const pending = new Map();
  let buffer = '', stopped = false, closing = false, closePromise;
  const end = () => {
    if (stopped) return;
    stopped = true;
    for (const entry of pending.values()) entry.reject(new Error('语音组件已停止，请重新连接 BOT。'));
    pending.clear(); onExit?.();
  };
  child.once('error', end); child.once('close', end);
  // A broken command pipe can precede the final stdout records. Only process
  // close confirms that those records have drained.
  child.stdin.on('error', () => { closing = true; });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    if (Buffer.byteLength(buffer) > 2 * 1024 * 1024) { child.kill(); end(); return; }
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
      try {
        const value = JSON.parse(line);
        if (value.event === 'voice') onSnapshot?.(value.teams);
        else if (value.event === 'recording') onRecording?.(value.recording);
        else if (value.event === 'capture-error') onCaptureError?.(value.error);
        else {
          const entry = pending.get(value.id);
          if (entry) { pending.delete(value.id); value.ok ? entry.resolve(value.data) : entry.reject(new Error(value.error || 'OOPZ 操作失败')); }
        }
      } catch { /* SDK diagnostic output never enters the UI. */ }
    }
  });
  function call(action, bot, data) {
    if (stopped || closing) return Promise.reject(new Error('语音组件尚未启动'));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('OOPZ 操作超时，请重新连接。')); }, 90000);
      const finish = fn => value => { clearTimeout(timer); fn(value); };
      pending.set(id, { resolve: finish(resolve), reject: finish(reject) });
      child.stdin.write(JSON.stringify({ id, action, bot, data }) + '\n');
    });
  }
  function close() {
    return closePromise ||= shutdown();
  }
  async function shutdown() {
    if (stopped) return;
    closing = true;
    const exited = new Promise(resolve => child.once('close', resolve));
    child.stdin.end();
    const timer = setTimeout(() => {
      if (process.platform === 'win32' && child.pid)
        spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
      else child.kill();
    }, Math.min(VOICE_SHUTDOWN_BUDGET_MS, Math.max(1, shutdownBudgetMs)));
    await exited; clearTimeout(timer);
  }
  return { call, close };
}
module.exports = { createVoiceWorker, VOICE_SHUTDOWN_BUDGET_MS };
