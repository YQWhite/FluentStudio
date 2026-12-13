const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');

function createVoiceWorker({ binary, args = [], env = {}, onSnapshot, onRecording, onCaptureError, onExit }) {
  const child = spawn(binary, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, PYTHONUTF8: '1', ...env } });
  const pending = new Map();
  let buffer = '', stopped = false;
  const end = () => {
    if (stopped) return;
    stopped = true;
    for (const entry of pending.values()) entry.reject(new Error('语音组件已停止，请重新连接 BOT。'));
    pending.clear(); onExit?.();
  };
  child.once('error', end); child.once('close', end); child.stdin.on('error', end);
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
    if (stopped) return Promise.reject(new Error('语音组件尚未启动'));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('OOPZ 操作超时，请重新连接。')); }, 90000);
      const finish = fn => value => { clearTimeout(timer); fn(value); };
      pending.set(id, { resolve: finish(resolve), reject: finish(reject) });
      child.stdin.write(JSON.stringify({ id, action, bot, data }) + '\n');
    });
  }
  async function close() {
    if (stopped) return;
    const exited = new Promise(resolve => child.once('close', resolve));
    child.stdin.end();
    const timer = setTimeout(() => {
      if (process.platform === 'win32' && child.pid)
        spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
      else child.kill();
    }, 12000);
    await exited; clearTimeout(timer);
  }
  return { call, close };
}
module.exports = { createVoiceWorker };
