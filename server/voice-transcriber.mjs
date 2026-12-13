import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import os from 'node:os';
import openZipDirectory from 'unzipper/lib/Open/directory.js';
import { wav } from './listen-in.mjs';

export const voiceRecognitionAssets = Object.freeze({
  runtime: { url: 'https://fluentapi.shamirocloud.cn/v1/client/broadcast-assets/whisper-cpp-1.8.3-win32-x64', label: '识别程序',
    sha: 'd824b1e37599f882b396e73f1ee0bfd5d0529f700314c48311dcbd00b803321d', size: 3968674 },
  model: { url: 'https://fluentapi.shamirocloud.cn/v1/client/broadcast-assets/whisper-tiny-q5-1', label: '语音识别模型',
    sha: '818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7', size: 32152673 },
});
const ZIP = voiceRecognitionAssets.runtime, MODEL = voiceRecognitionAssets.model;

export const recognitionScheduling = Object.freeze({
  priority: os.constants.priority.PRIORITY_LOW,
  environment: { OMP_NUM_THREADS: '1', OMP_THREAD_LIMIT: '1', OMP_WAIT_POLICY: 'PASSIVE', OPENBLAS_NUM_THREADS: '1',
    MKL_NUM_THREADS: '1', MKL_DYNAMIC: 'FALSE', GGML_N_THREADS: '1', BLIS_NUM_THREADS: '1', VECLIB_MAXIMUM_THREADS: '1' },
  threads: '1', cooldownMs: 750,
});

async function digest(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export function createVoiceTranscriber({ directory, onState, onResult, spawnImpl = spawn }) {
  let enabled = false, generation = 0, queue = [], pending = new Set(), busy = false, installing, child, download;
  const model = path.join(directory, 'ggml-tiny-q5_1.bin'), bin = path.join(directory, 'whisper-1.8.3');
  function executable() {
    if (process.env.FLUENT_WHISPER_BINARY) return process.env.FLUENT_WHISPER_BINARY;
    const walk = folder => fs.existsSync(folder) ? fs.readdirSync(folder, { withFileTypes: true }).flatMap(item => item.isDirectory() ? walk(path.join(folder, item.name)) : [path.join(folder, item.name)]) : [];
    return walk(bin).find(file => path.basename(file).toLowerCase() === 'whisper-cli.exe');
  }
  async function get(asset, destination, completed, total) {
    const temporary = destination + '.download';
    const emit = (phase, size) => onState({ phase, component: asset.label, progress: Math.min(1, (completed + size) / total),
      downloadedBytes: completed + size, totalBytes: total });
    emit('downloading', 0);
    const process = spawn('curl.exe', ['--fail', '--location', '--proto', '=https', '--proto-redir', '=https', '--silent', '--show-error', '--retry', '2', '--connect-timeout', '20', '--max-time', '600', '--output', temporary, asset.url], { windowsHide: true, stdio: 'ignore' });
    download = process;
    const progress = setInterval(() => {
      try {
        const size = fs.statSync(temporary).size;
        if (size > asset.size) { process.kill(); return; }
        emit('downloading', size);
      } catch {}
    }, 500);
    try {
      await new Promise((resolve, reject) => { process.once('error', reject); process.once('exit', code => code === 0 ? resolve() : reject(new Error('模型下载未完成，请检查网络后重试'))); });
      emit('verifying', Math.min(asset.size, fs.statSync(temporary).size));
      if (fs.statSync(temporary).size !== asset.size || await digest(temporary) !== asset.sha) throw new Error('识别组件校验失败，请重试');
      fs.renameSync(temporary, destination);
    } finally { clearInterval(progress); if (download === process) download = undefined; fs.rmSync(temporary, { force: true }); }
  }
  async function install() {
    if (installing) return installing;
    installing = (async () => {
      fs.mkdirSync(directory, { recursive: true });
      const needRuntime = !executable();
      const needModel = !fs.existsSync(model) || fs.statSync(model).size !== MODEL.size || await digest(model) !== MODEL.sha;
      const total = (needRuntime ? ZIP.size : 0) + (needModel ? MODEL.size : 0);
      let completed = 0;
      if (needRuntime) {
        if (process.platform !== 'win32') throw new Error('轻量识别组件需要 Windows 桌面客户端');
        const archive = path.join(directory, 'whisper-1.8.3.zip');
        await get(ZIP, archive, completed, total);
        completed += ZIP.size;
        onState({ phase: 'installing', component: ZIP.label, progress: completed / total, downloadedBytes: completed, totalBytes: total });
        const zip = await openZipDirectory({
          size: () => Promise.resolve(fs.statSync(archive).size),
          stream: (offset, length) => fs.createReadStream(archive, { start: offset, ...(length && { end: offset + length - 1 }) }),
        });
        let extractedBytes = 0;
        for (const entry of zip.files) {
          if (entry.type === 'Directory' || !/\.(exe|dll)$/i.test(entry.path)) continue;
          if (!/^[\w .\/-]+$/.test(entry.path) || entry.path.split('/').includes('..') || (extractedBytes += entry.uncompressedSize) > 60 * 1024 ** 2) throw new Error('识别组件内容无效');
          const target = path.join(bin, path.basename(entry.path));
          fs.mkdirSync(bin, { recursive: true });
          await fs.promises.writeFile(target, await entry.buffer());
        }
        fs.rmSync(archive, { force: true });
      }
      if (needModel) await get(MODEL, model, completed, total);
      if (!executable()) throw new Error('语音识别程序缺失，请重新下载组件');
    })();
    try { await installing; } finally { installing = undefined; }
  }
  async function run(item, epoch) {
    const source = path.join(item.directory, item.id + '.wav'), input = path.join(directory, item.id + '.input.wav'), output = path.join(directory, item.id + '.result');
    try {
      const sourcePcm = await fs.promises.readFile(source), samples = Math.floor((sourcePcm.length - 44) / 6), pcm = Buffer.alloc(samples * 2);
      for (let i = 0; i < samples; i++) pcm.writeInt16LE(Math.round((sourcePcm.readInt16LE(44 + i * 6) + sourcePcm.readInt16LE(46 + i * 6) + sourcePcm.readInt16LE(48 + i * 6)) / 3), i * 2);
      await fs.promises.writeFile(input, wav(pcm, 16000));
      if (!enabled || generation !== epoch) return;
      await new Promise((resolve, reject) => {
        const running = spawnImpl(executable(), ['-m', model, '-f', input, '-l', 'auto', '-t', recognitionScheduling.threads, '-p', '1', '-ng', '-bs', '1', '-bo', '1', '-nf', '-oj', '-of', output],
          { windowsHide: true, stdio: 'ignore', env: { ...process.env, ...recognitionScheduling.environment } });
        child = running;
        const timer = setTimeout(() => { running.kill(); reject(new Error('此段识别超时，可继续手动试听')); }, 90000);
        running.once('error', error => { clearTimeout(timer); if (child === running) child = undefined; reject(error); });
        running.once('exit', code => { clearTimeout(timer); if (child === running) child = undefined; code === 0 ? resolve() : reject(new Error('此段识别未完成，可继续手动试听')); });
        if (running.pid) {
          try { os.setPriority(running.pid, recognitionScheduling.priority); }
          catch { running.kill(); reject(new Error('无法降低识别任务优先级，已停止以保留直播性能')); return; }
        }
      });
      const result = JSON.parse(await fs.promises.readFile(output + '.json', 'utf8'));
      const segments = (result.transcription || []).map(segment => ({ text: String(segment.text || '').trim(),
        start: Math.max(0, Number(segment.offsets?.from) || 0), end: Math.max(0, Number(segment.offsets?.to) || 0) })).filter(segment => segment.text);
      if (enabled && epoch === generation) onResult({ id: item.id, start: item.start, text: segments.map(segment => segment.text).join(' '), segments }, item.owner);
    } catch (error) { if (enabled && epoch === generation) onResult({ id: item.id, start: item.start, error: error.message }, item.owner); }
    finally { for (const filename of [input, output + '.json']) await fs.promises.rm(filename, { force: true }).catch(() => {}); }
  }
  async function pump() {
    if (busy || !enabled) return;
    busy = true; const epoch = generation;
    try {
      await install();
      if (!enabled || epoch !== generation) return;
      while (enabled && epoch === generation && queue.length) {
        onState({ phase: 'recognizing', progress: 1 });
        const item = queue.shift();
        await run(item, epoch); pending.delete(item.id);
        if (queue.length) await new Promise(resolve => setTimeout(resolve, recognitionScheduling.cooldownMs));
      }
      if (enabled && epoch === generation) onState({ phase: 'ready', progress: 1 });
    } catch (error) { if (enabled) onState({ phase: 'error', error: error.message, progress: 0 }); }
    finally { busy = false; if (enabled && queue.length && epoch !== generation) void pump(); }
  }
  return {
    configure(value) {
      enabled = value; generation++;
      if (!enabled) { queue = []; pending.clear(); child?.kill(); download?.kill(); onState({ phase: 'off', progress: 0 }); }
      else void pump();
    },
    enqueue(item) {
      if (!enabled || pending.has(item.id) || pending.size >= 3000) return;
      pending.add(item.id); queue.push(item); void pump();
    },
    close() { enabled = false; generation++; queue = []; pending.clear(); child?.kill(); download?.kill(); },
  };
}
