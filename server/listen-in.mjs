import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createMediaLease } from './media-lease.mjs';
import { voiceTeams } from '../shared/voice.mjs';
import { resolveTeams } from '../shared/match-rules.mjs';
import { createVoiceTranscriber } from './voice-transcriber.mjs';
import { createAsrSettings } from './cloud-asr.mjs';
import { createRecordingStore } from './voice-recordings.mjs';
import { createTemporaryAudioStore, pruneTemporaryAudioAccounts } from './listen-in-temporary.mjs';

const RATE = 48000, MAX_DURATION = 180, DEFAULT_RETENTION = 120;
const validId = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const fail = message => Object.assign(new Error(message), { status: 400 });

export function wav(pcm, rate = RATE) {
  const head = Buffer.alloc(44);
  head.write('RIFF'); head.writeUInt32LE(pcm.length + 36, 4); head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

export function readPcm(file) {
  const bytes = fs.readFileSync(file);
  if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE' ||
      bytes.readUInt16LE(20) !== 1 || bytes.readUInt16LE(22) !== 1 || bytes.readUInt32LE(24) !== RATE || bytes.readUInt16LE(34) !== 16)
    throw fail('录音格式不可读取');
  let cursor = 12;
  while (cursor + 8 <= bytes.length) {
    const size = bytes.readUInt32LE(cursor + 4);
    if (bytes.toString('ascii', cursor, cursor + 4) === 'data') return bytes.subarray(cursor + 8, Math.min(bytes.length, cursor + 8 + size));
    cursor += 8 + size + size % 2;
  }
  throw fail('录音缺少音频数据');
}

export function mixRecordings(recordings, start, end, read = item => readPcm(item.file)) {
  const length = Math.ceil((end - start) * RATE / 1000), mix = new Float32Array(length);
  for (const item of recordings) {
    const pcm = read(item), offset = Math.round((item.start - start) * RATE / 1000);
    const from = Math.max(0, -offset), until = Math.min(pcm.length / 2, length - offset);
    for (let i = from; i < until; i++) mix[offset + i] += pcm.readInt16LE(i * 2) / 32768;
  }
  let peak = 0;
  for (const sample of mix) peak = Math.max(peak, Math.abs(sample));
  const gain = peak > .96 ? .96 / peak : 1, pcm = Buffer.alloc(length * 2), peaks = [];
  for (let i = 0; i < length; i++) pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(mix[i] * gain * 32767))), i * 2);
  for (let i = 0; i < length; i += 4800) {
    let level = 0;
    for (let j = i; j < Math.min(length, i + 4800); j++) level = Math.max(level, Math.abs(mix[j] * gain));
    peaks.push(Math.round(level * 1000) / 1000);
  }
  return { audio: wav(pcm), peaks, duration: (end - start) / 1000 };
}

export function createListenIn({ directory, asrStorage, identity = () => 'development', settings, match, publish = () => {}, canOutput = () => true, now = Date.now }) {
  directory = path.resolve(directory);
  fs.mkdirSync(directory, { recursive: true });
  const emptyRecognition = () => ({ phase: 'off', progress: 0, error: '', component: '', downloadedBytes: 0, totalBytes: 0 });
  let owner, root, store, temporaryAudio, clips = [], preferences, recognition = emptyRecognition();
  const rootFor = account => path.join(directory, crypto.createHash('sha256').update(String(account || 'signed-out')).digest('hex').slice(0, 32));
  let program = null, hideTimer, revision = 0, lastPrune = 0, rendering = false, contextGeneration = 0, closed = false;
  const lease = createMediaLease();
  let asr, cloudStart = Infinity;
  const transcriber = createVoiceTranscriber({ directory: path.join(directory, 'recognizer'),
    preferences: () => preferences,
    cloudConfig: () => asr?.active(),
    onState: event => recognized(event), onResult: (event, expectedOwner) => recognized(event, expectedOwner) });
  function stop() { clearTimeout(hideTimer); program = null; temporaryAudio?.prune(); lease.clear?.(); publish(null); }
  function save() {
    const temporary = path.join(root, 'index.tmp');
    fs.writeFileSync(temporary, JSON.stringify({ version: 2, preferences }));
    fs.renameSync(temporary, path.join(root, 'index.json'));
    revision++;
  }
  function sync() {
    const next = identity();
    if (next === owner && root) return;
    contextGeneration++;
    transcriber.close();
    asr?.close(); cloudStart = Infinity;
    temporaryAudio?.clear();
    stop(); owner = next;
    root = rootFor(next);
    asr = asrStorage && createAsrSettings(asrStorage, path.basename(root));
    fs.mkdirSync(root, { recursive: true });
    store = createRecordingStore(root);
    temporaryAudio = createTemporaryAudioStore(root, now);
    clips = []; preferences = { recognition: null, recognitionLanguage: 'auto', recognitionAdaptive: true, recognitionModel: 'tiny',
      label: 'DURING HALFTIME', retentionMinutes: DEFAULT_RETENTION };
    recognition = emptyRecognition();
    try {
      const saved = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8'));
      if ([1, 2].includes(saved.version)) {
        preferences = { ...preferences, ...saved.preferences };
        if (!Number.isInteger(preferences.retentionMinutes) || preferences.retentionMinutes < 0 || preferences.retentionMinutes > 5256000) preferences.retentionMinutes = DEFAULT_RETENTION;
        if (saved.version === 1) {
          for (const clip of saved.clips || []) if (validId(clip.id) && Number.isFinite(clip.start) && clip.end > clip.start && fs.existsSync(path.join(root, clip.id + '.wav'))) store.write(clip);
          save();
        }
      }
    } catch {}
    // Only explicit finalized metadata can recover unindexed files.
    try {
      for (const name of fs.readdirSync(path.join(root, 'pending-recordings'))) {
        if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
        try {
          const { recording } = JSON.parse(fs.readFileSync(path.join(root, 'pending-recordings', name), 'utf8'));
          if (recording?.steamId && recording?.teamId) add(recording, owner);
        } catch { /* Keep failed entries for the next recovery attempt. */ }
      }
    } catch (issue) { if (issue.code !== 'ENOENT') throw issue; }
    store.prune(preferences.retentionMinutes ? now() - preferences.retentionMinutes * 60000 : -Infinity);
    clips = store.recent();
    revision++; lastPrune = 0;
    if (preferences.recognition) startRecognition();
  }
  function startRecognition() {
    transcriber.configure(true);
    if (asr?.active()) {
      cloudStart = now();
      // Recovered and cancelled jobs must neither be uploaded nor appear to
      // be waiting for a cloud request that will never run.
      for (const clip of clips) if (clip.recognition === 'queued') clip.recognition = 'off';
      return;
    }
    for (const clip of [...clips].reverse()) {
      if (clip.text || clip.recognition === 'done') continue;
      clip.recognition = 'queued';
      transcriber.enqueue({ id: clip.id, start: clip.start, directory: root, owner, history: true });
    }
  }
  // Accessible only from the main window via IPC, never through the LAN API.
  async function asrSettings(input) {
    sync();
    if (!asr || closed) throw fail('请在主机语音捕获页面操作。');
    const current = asr, wasCloud = !!asr.active();
    const resumeCloud = wasCloud && input.operation === 'resume';
    const result = await current.command(resumeCloud ? { operation: 'read' } : input);
    if (closed || current !== asr || identity() !== owner) throw fail('账号已切换，请重试');
    if (resumeCloud || input.operation === 'activate' || (wasCloud && ['local', 'clear'].includes(input.operation))) {
      transcriber.close();
      if (input.operation === 'activate' || resumeCloud) preferences.recognition = true;
      if (input.operation === 'clear') preferences.recognition = false;
      save();
      if (preferences.recognition) startRecognition();
      else recognition = emptyRecognition();
    }
    return result;
  }
  function prune() {
    if (now() - lastPrune < 30000) return;
    lastPrune = now();
    const cutoff = preferences.retentionMinutes ? now() - preferences.retentionMinutes * 60000 : -Infinity;
    store.prune(cutoff);
    clips = clips.filter(clip => clip.end >= cutoff).slice(-3000);
    temporaryAudio.prune(program?.file);
  }
  function state({ day, before, beforeId } = {}) {
    sync(); prune();
    if (before !== undefined && !Number.isFinite(before)) throw fail('录音分页位置无效');
    const current = settings(), resolved = resolveTeams(current, match());
    const teams = voiceTeams(current).map(team => {
      const side = team.slot ? resolved[team.slot].side : null;
      const brandColor = current.library.teams.find(entry => entry.id === team.id)?.color || team.color ||
        (side === 'CT' ? current.broadcast.ctColor : current.broadcast.tColor);
      return { id: team.id, name: team.name, logo: team.logo, side, brandColor, color: side === 'CT' ? current.broadcast.ctColor : current.broadcast.tColor };
    });
    const page = day || before !== undefined ? store.recent(3000, day, before, beforeId) : clips;
    return { revision, preferences, recognition, cloudRecognition: !!asr?.active(), clips: page, teams, program: publicProgram(), engineAvailable: true,
      retentionMinutes: preferences.retentionMinutes, recordingDays: store.days(), historyDay: day || '', historyBefore: before,
      nextBefore: page.length >= 3000 ? page[0].start : null, nextBeforeId: page.length >= 3000 ? page[0].id : null };
  }
  function add(recording, expectedOwner = identity()) {
    sync();
    const target = rootFor(expectedOwner), active = expectedOwner === owner;
    if (!expectedOwner || !recording || !validId(recording.id) || !Number.isFinite(recording.start) || !Number.isFinite(recording.end) ||
        recording.end <= recording.start || recording.end - recording.start > 16000 || !fs.existsSync(path.join(target, recording.id + '.wav'))) return false;
    const targetStore = active ? store : createRecordingStore(target);
    const acknowledge = () => fs.rmSync(path.join(target, 'pending-recordings', recording.id + '.json'), { force: true });
    if (targetStore.find(recording.id, recording.start)) { acknowledge(); return true; }
    const { id, start, end, bot, uid, steamId, teamId, name, isCoach } = recording;
    let recognitionEnabled = preferences.recognition;
    if (asr?.active() && start < cloudStart) recognitionEnabled = false;
    if (!active) {
      try { recognitionEnabled = JSON.parse(fs.readFileSync(path.join(target, 'index.json'), 'utf8')).preferences?.recognition; }
      catch { recognitionEnabled = false; }
    }
    const peaks = Array.isArray(recording.peaks) ? recording.peaks.slice(0, 200).map(value => Math.min(1, Math.max(0, Number(value) || 0))) : [];
    const clip = { id, start, end, bot, uid, steamId, teamId, name, isCoach: !!isCoach, peaks, text: '',
      recognition: recognitionEnabled ? 'queued' : 'off' };
    targetStore.write(clip); acknowledge();
    if (!active) return true;
    clips.push(clip);
    clips.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id)); clips = clips.slice(-3000); prune(); revision++;
    if (recognitionEnabled) transcriber.enqueue({ id, start, directory: root, owner });
    return true;
  }
  function recognized(event, expectedOwner = identity()) {
    sync(); if (expectedOwner !== owner) return;
    if (event.id) {
      const clip = clips.find(clip => clip.id === event.id) || store.find(event.id, event.start); if (!clip) return;
      clip.text = typeof event.text === 'string' ? event.text.slice(0, 1000) : '';
      clip.recognition = event.error ? 'error' : 'done'; clip.error = event.error ? String(event.error).slice(0, 200) : '';
      if (Array.isArray(event.segments)) clip.segments = event.segments.slice(0, 100).map(segment => ({
        text: String(segment.text || '').slice(0, 500), start: clip.start + Math.min(clip.end - clip.start, Math.max(0, Number(segment.start) || 0)),
        end: clip.start + Math.min(clip.end - clip.start, Math.max(0, Number(segment.end) || 0)),
      })).filter(segment => segment.end > segment.start);
      store.write(clip); revision++;
    } else recognition = { phase: String(event.phase || 'off'), progress: Math.min(1, Math.max(0, Number(event.progress) || 0)),
      error: String(event.error || '').slice(0, 300), component: String(event.component || '').slice(0, 60),
      downloadedBytes: Math.max(0, Number(event.downloadedBytes) || 0), totalBytes: Math.max(0, Number(event.totalBytes) || 0) };
  }
  function publicProgram() {
    if (!program || program.endAt < Date.now() - 600) return null;
    const { file, ...visible } = program;
    return { ...visible, url: '/api/listenin/audio/' + file };
  }
  async function render(input) {
    sync();
    const start = Number(input.start), end = Number(input.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < 100 || end - start > MAX_DURATION * 1000) throw fail('请选择 0.1 至 180 秒的回放范围');
    if (!input.teamId || input.players && (!Array.isArray(input.players) || input.players.length > 64)) throw fail('请选择队伍和选手');
    const selected = store.between(start, end).filter(clip => clip.teamId === input.teamId &&
      (!input.players?.length || input.players.includes(clip.steamId || clip.uid)));
    if (!selected.length) throw fail('所选范围内没有这些选手的录音');
    if (rendering) throw fail('正在合成音轨，请稍候');
    rendering = true;
    try {
      const epoch = contextGeneration, target = root, temporary = temporaryAudio;
      const { mixInWorker } = await import('./listen-in-render.mjs');
      const result = await mixInWorker(selected.map(clip => ({ ...clip, file: path.join(target, clip.id + '.wav') })), start, end);
      sync(); if (epoch !== contextGeneration || closed) throw fail('账号已切换');
      const file = crypto.randomUUID() + '.wav';
      const destination = path.join(temporary.directory, file);
      await fs.promises.writeFile(destination, result.audio);
      sync();
      if (epoch !== contextGeneration || closed) { await fs.promises.rm(destination, { force: true }); throw fail('账号已切换'); }
      temporary.add(file);
      return { url: '/api/listenin/audio/' + file, file, duration: result.duration, peaks: result.peaks };
    } finally { rendering = false; }
  }
  async function command(input) {
    if (closed) throw fail('账号已切换');
    sync(); if (!owner) throw fail('请先登录 Fluent Studio');
    if (input.action === 'history') return state({ day: input.day, before: input.before, beforeId: input.beforeId });
    if (input.action === 'preferences') {
      if (asr?.active() && input.recognition === true) throw fail('请在主机语音捕获页面操作。');
      if (input.retentionMinutes !== undefined) {
        if (!Number.isInteger(input.retentionMinutes) || input.retentionMinutes < 0 || input.retentionMinutes > 5256000) throw fail('录音保留时间应为 1–5256000 分钟，0 表示永久保存');
        preferences.retentionMinutes = input.retentionMinutes; save(); lastPrune = 0; prune();
      }
      if (input.recognitionModel !== undefined) {
        if (!['tiny', 'small'].includes(input.recognitionModel)) throw fail('识别选项无效');
        if (preferences.recognitionModel !== input.recognitionModel) {
          preferences.recognitionModel = input.recognitionModel; save();
          if (preferences.recognition && !asr?.active() && input.recognition !== false) {
            transcriber.close(); recognition = emptyRecognition(); startRecognition();
          }
        }
      }
      const keys = ['recognition', 'recognitionLanguage', 'recognitionAdaptive'].filter(key => input[key] !== undefined);
      if (keys.length) {
        if (keys.some(key => key === 'recognitionLanguage' ? !['auto', 'zh', 'en'].includes(input[key]) : typeof input[key] !== 'boolean')) throw fail('识别选项无效');
        for (const key of keys) preferences[key] = input[key];
        save();
        if (input.recognition === true) startRecognition();
        if (input.recognition === false) transcriber.configure(false);
      }
      if (input.label !== undefined) { preferences.label = String(input.label).slice(0, 70); save(); }
    } else if (input.action === 'preview') {
      const { file, ...result } = await render(input); return result;
    } else if (input.action === 'play') {
      if (!canOutput()) throw fail('请先启用 UI 输出');
      if (program) throw fail('当前 Listen-in 正在播出，请先停止');
      const result = await render(input);
      if (program) throw fail('其他导播已经开始播出');
      const team = state().teams.find(team => team.id === input.teamId);
      if (!team) throw fail('队伍已变更，请重新选择');
      const label = String(input.label ?? preferences.label).slice(0, 70);
      preferences.label = label; save();
      const startAt = Date.now() + 900;
      program = { id: crypto.randomUUID(), file: result.file, startAt, endAt: startAt + result.duration * 1000,
        sourceStart: Number(input.start), sourceEnd: Number(input.end),
        duration: result.duration, peaks: result.peaks, team, label, outputError: '' };
      temporaryAudio.playing(result.file);
      publish(publicProgram());
      hideTimer = setTimeout(stop, result.duration * 1000 + 1050);
    } else if (input.action === 'stop') stop();
    else if (input.action === 'output-error') {
      if (program?.id === input.id) { program.outputError = '浏览器源未能播放音频，请检查 OBS 音频设置或点击浏览器允许音频后重试。'; publish(publicProgram()); }
    } else throw fail('未知的 Listen-in 操作');
    return state();
  }
  function audio(filename) {
    sync();
    if (!/^[a-f0-9-]{36}\.wav$/.test(filename)) throw fail('音频标识无效');
    const file = temporaryAudio.file(filename) || path.join(root, filename);
    if (!fs.existsSync(file)) throw Object.assign(new Error('录音已过期'), { status: 404 });
    return file;
  }
  const maintenance = setInterval(() => { sync(); prune(); if (program && !canOutput()) stop(); }, 1000);
  maintenance.unref();
  pruneTemporaryAudioAccounts(directory, now);
  sync();
  return { state, command, add, recognized, audio, asrSettings, program: publicProgram,
    directory: () => { sync(); return root; }, enabled: () => { sync(); return preferences.recognition === true; },
    claim(input) { return lease.claim(input.clientId, input.output); },
    close() { closed = true; contextGeneration++; clearInterval(maintenance); stop(); temporaryAudio?.clear(); transcriber.close(); asr?.close(); } };
}
