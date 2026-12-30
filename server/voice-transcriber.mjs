import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import os from 'node:os';
import openZipDirectory from 'unzipper/lib/Open/directory.js';
import { wav } from './listen-in.mjs';
import { createWhisperWorker } from './whisper-worker.mjs';
import { transcribeCloud } from './cloud-asr.mjs';
import { smallModel as SMALL } from './whisper-small.mjs';

const helperPath = path.join(process.resourcesPath && import.meta.dirname.includes('app.asar') ? process.resourcesPath :
  path.resolve(import.meta.dirname, '../build-open-source'), 'voice-recognizer', 'Fluent.Recognizer.exe');
const libraries = {
  'whisper.dll': '4037a6567fbb08fc7efda18e4d128a95df9c31ba171af20439d1a93b785d007e',
  'ggml-base.dll': '61c9c57f49f380896ed54ed3f71735e10a2d986f482c2b0a55e72b47f731b193',
  'ggml-cpu.dll': 'eb2f1d023e51c40b27463b5ab165600eb48cb60323740f400b1b62e1c8706c56',
  'ggml.dll': 'bcfeaf6e5b59c315fc36e290715aa7a84b22461e968543c13dfcf57df7b1b81d',
};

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
  threads: '1',
});

async function digest(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export function createVoiceTranscriber({ directory, onState, onResult, preferences = () => ({}), cloudConfig = () => null, spawnImpl = spawn, helper = helperPath }) {
  let enabled = false, generation = 0, busy = false, prepared = false, failed = false, worker, child, download;
  const queue = [], history = [], pending = new Set();
  const resident = !process.env.FLUENT_WHISPER_BINARY && process.platform === 'win32' && fs.existsSync(helper);
  const bin = path.join(directory, 'whisper-1.8.3');
  let model, cloud, controller;
  function executable() {
    if (process.env.FLUENT_WHISPER_BINARY) return process.env.FLUENT_WHISPER_BINARY;
    const walk = folder => fs.existsSync(folder) ? fs.readdirSync(folder, { withFileTypes: true }).flatMap(item => item.isDirectory() ? walk(path.join(folder, item.name)) : [path.join(folder, item.name)]) : [];
    return walk(bin).find(file => path.basename(file).toLowerCase() === 'whisper-cli.exe');
  }
  async function get(asset, destination, completed, total) {
    const epoch = generation;
    const temporary = destination + '.download';
    const emit = (phase, size) => epoch === generation && onState({ phase, component: asset.label, progress: Math.min(1, (completed + size) / total),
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
  async function validRuntime() {
    if (!resident) return !!executable();
    for (const [name, hash] of Object.entries(libraries)) {
      const file = path.join(bin, name);
      if (!fs.existsSync(file) || await digest(file) !== hash) return false;
    }
    return true;
  }
  async function install(epoch) {
    fs.mkdirSync(directory, { recursive: true });
    const asset = preferences().recognitionModel === 'small' ? SMALL : MODEL;
    const filename = asset === SMALL ? SMALL.filename : 'ggml-tiny-q5_1.bin';
    const bundled = process.resourcesPath && path.join(process.resourcesPath, 'voice-recognizer', filename);
    model = path.join(directory, filename);
    if (bundled && fs.existsSync(bundled) && fs.statSync(bundled).size === asset.size && await digest(bundled) === asset.sha) model = bundled;
    const needRuntime = !await validRuntime();
    const needModel = model !== bundled && (!fs.existsSync(model) || fs.statSync(model).size !== asset.size || await digest(model) !== asset.sha);
    if (epoch !== generation) return;
    const total = (needRuntime ? ZIP.size : 0) + (needModel ? asset.size : 0);
    let completed = 0;
    if (needRuntime) {
      if (process.platform !== 'win32') throw new Error('轻量识别组件需要 Windows 桌面客户端');
      const archive = path.join(directory, 'whisper-1.8.3.zip');
      await get(ZIP, archive, completed, total);
      if (epoch !== generation) return;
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
      if (!await validRuntime()) throw new Error('识别组件校验失败，请重试');
    }
    if (needModel && epoch === generation) await get(asset, model, completed, total);
  }
  async function run(item, epoch, session) {
    const { recognitionLanguage, recognitionAdaptive } = preferences();
    const language = ['en', 'zh'].includes(recognitionLanguage) ? recognitionLanguage : 'auto';
    const source = path.join(item.directory, item.id + '.wav'), input = path.join(directory, item.id + '.input.wav'), output = path.join(directory, item.id + '.result');
    const sourcePcm = await fs.promises.readFile(source);
    if (epoch !== generation) return;
    if (session) return session.recognize(sourcePcm, language, recognitionAdaptive !== false);
    if (sourcePcm.length < 50 || sourcePcm.length > 48000 * 32 + 44 || sourcePcm.readUInt32LE(24) !== 48000 ||
        sourcePcm.readUInt16LE(22) !== 1 || sourcePcm.readUInt16LE(34) !== 16) throw new Error('录音格式无效');
    const samples = Math.floor((sourcePcm.length - 44) / 6), pcm = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i++) pcm.writeInt16LE(Math.round((sourcePcm.readInt16LE(44 + i * 6) + sourcePcm.readInt16LE(46 + i * 6) + sourcePcm.readInt16LE(48 + i * 6)) / 3), i * 2);
    if (cloud) return transcribeCloud(cloud, wav(pcm, 16000), language, controller.signal);
    try {
      await fs.promises.writeFile(input, wav(pcm, 16000));
      if (!enabled || generation !== epoch) return;
      await new Promise((resolve, reject) => {
        const running = spawnImpl(executable(), ['-m', model, '-f', input, '-l', language, '-t', recognitionScheduling.threads, '-p', '1', '-ng', '-bs', '1', '-bo', '1', '-nf', '-oj', '-of', output],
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
      return segments;
    }
    finally { for (const filename of [input, output + '.json']) await fs.promises.rm(filename, { force: true }).catch(() => {}); }
  }
  function fail(epoch, error) {
    if (!enabled || epoch !== generation) return;
    failed = true;
    prepared = false;
    onState({ phase: 'error', error: error.message, progress: 0 });
  }
  async function pump() {
    if (busy || !enabled || failed) return;
    busy = true; const epoch = generation;
    try {
      if (!prepared) {
        if (!cloud) await install(epoch);
        if (epoch !== generation) return;
        if (resident && !cloud) {
          worker = createWhisperWorker({ spawnImpl, helper, dll: path.resolve(bin, 'whisper.dll'), model: path.resolve(model),
            env: { ...process.env, ...recognitionScheduling.environment }, onFailure: error => fail(epoch, error) });
          await worker.ready;
          if (epoch !== generation) return;
        }
        prepared = true;
      }
      while (enabled && epoch === generation && (queue.length || history.length)) {
        const item = queue.shift() || history.shift();
        onState({ phase: 'recognizing', progress: 1 });
        if (epoch !== generation) return;
        const event = { id: item.id, start: item.start };
        try {
          const segments = await run(item, epoch, worker);
          if (epoch !== generation) return;
          event.segments = segments;
          event.text = segments.map(segment => segment.text).join(' ');
        } catch (error) {
          if (epoch !== generation) return;
          if (worker?.closed) { (item.history ? history : queue).unshift(item); throw error; }
          event.error = error.message;
        }
        pending.delete(item.id);
        onResult(event, item.owner);
        if (event.error && cloud) {
          for (const waiting of queue.splice(0)) {
            pending.delete(waiting.id);
            onResult({ id: waiting.id, start: waiting.start, error: event.error }, waiting.owner);
          }
          throw new Error(event.error);
        }
      }
      if (enabled && epoch === generation) onState({ phase: 'ready', progress: 1 });
    } catch (error) {
      if (epoch === generation) worker?.close();
      fail(epoch, error);
    }
    finally { busy = false; if (enabled && epoch !== generation) void pump(); }
  }
  function close() {
    enabled = false; generation++; prepared = false; failed = false;
    queue.length = history.length = 0; pending.clear();
    worker?.close(); worker = undefined;
    controller?.abort(); controller = undefined; cloud = undefined;
    child?.kill(); download?.kill();
  }
  return {
    configure(value) {
      if (!value) { close(); onState({ phase: 'off', progress: 0 }); return; }
      if (!enabled) { cloud = cloudConfig(); controller = new AbortController(); }
      enabled = true; failed = false; void pump();
    },
    enqueue(item) {
      if (!enabled || pending.has(item.id)) return;
      if (cloud && item.history) return;
      if (cloud && (failed || pending.size >= 15)) {
        onResult({ id: item.id, start: item.start, error: '云端识别暂停或排队过多，录音已保存在本机' }, item.owner);
        return;
      }
      if (pending.size >= 3000) {
        if (item.history || !history.length) return;
        pending.delete(history.pop().id);
      }
      pending.add(item.id); (item.history ? history : queue).push(item); void pump();
    },
    close,
  };
}
