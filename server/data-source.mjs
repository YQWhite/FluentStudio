import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dataSourceDefaults, validateDataSource, expandSourceUrl, readAvatarJson, validateAvatarSource } from '../shared/data-source.mjs';
import { validateMatchData, buildMatchImport, changedMatchData } from './match-data-import.mjs';
import { changedTournamentDocument, updateTournamentFeedBaseline } from '../shared/tournaments.mjs';
import { inspectImageFile } from './file-upload.mjs';

export function createSourceDownloader({ uploadDir, fetchImpl = fetch }) {
  const imageCache = new Map();
  async function request(url, { signal, limit, headers = {} }) {
    for (let redirects = 0; redirects < 5; redirects++) {
      url = expandSourceUrl(url);
      const response = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.any([signal || new AbortController().signal, AbortSignal.timeout(20000)]), headers });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location'); await response.body?.cancel();
        if (!location) throw new Error('下载服务器的跳转地址为空');
        const next = new URL(location, url);
        if (headers.Authorization && next.origin !== new URL(url).origin) throw new Error('鉴权拉取地址不允许跨域重定向');
        url = next.href; continue;
      }
      if (response.status === 304) { await response.body?.cancel(); return { response, bytes: null }; }
      if (!response.ok) { await response.body?.cancel(); throw new Error(`第三方服务器返回 HTTP ${response.status}`); }
      if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); throw new Error('服务器返回的文件超过大小限制'); }
      const chunks = []; let length = 0;
      if (!response.body) throw new Error('第三方服务器返回了空内容');
      for await (const chunk of response.body) {
        length += chunk.length;
        if (length > limit) throw new Error('服务器返回的文件超过大小限制');
        chunks.push(Buffer.from(chunk));
      }
      return { response, bytes: Buffer.concat(chunks) };
    }
    throw new Error('第三方服务器跳转次数过多');
  }
  async function json(url, signal, limit = 2 * 1024 ** 2, headers = {}) {
    const { bytes } = await request(url, { signal, limit, headers: { Accept: 'application/json', ...headers } });
    try { return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')); } catch { throw new Error('第三方服务器未返回有效 JSON'); }
  }
  async function image(url, signal) {
    const cached = imageCache.get(url), usable = cached && fs.existsSync(path.join(uploadDir, path.basename(cached.path)));
    const { bytes, response } = await request(url, { signal, limit: 8 * 1024 ** 2, headers: { Accept: 'image/*',
      ...(usable && cached.etag && { 'If-None-Match': cached.etag }), ...(usable && !cached.etag && cached.modified && { 'If-Modified-Since': cached.modified }) } });
    if (!bytes && usable) return { path: cached.path, bytes: 0 };
    if (!bytes || bytes.length < 12) throw new Error('图片内容为空或无效');
    const { extension } = await inspectImageFile({ size: bytes.length, read: async (offset,length) => bytes.subarray(offset,offset+length) });
    const name = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 24) + '.' + extension;
    fs.mkdirSync(uploadDir, { recursive: true });
    const filename = path.join(uploadDir, name);
    if (!fs.existsSync(filename)) {
      const temporary = filename + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
      try { fs.writeFileSync(temporary, bytes, { flag: 'wx' }); fs.renameSync(temporary, filename); }
      finally { fs.rmSync(temporary, { force: true }); }
    }
    const result = { path: '/uploads/' + name, etag: response.headers.get('etag'), modified: response.headers.get('last-modified') };
    imageCache.set(url, result);
    if (imageCache.size > 2000) imageCache.delete(imageCache.keys().next().value);
    return { path: result.path, bytes: bytes.length };
  }
  async function avatar({ url, field = 'avatar', context = {}, signal }) {
    validateAvatarSource(url, field);
    if (!url) throw new Error('请填写头像 JSON 链接');
    const endpoint = expandSourceUrl(url, context);
    const value = readAvatarJson(await json(endpoint, signal), field);
    return image(expandSourceUrl(new URL(value, endpoint).href, context), signal);
  }
  return { json, image, avatar };
}

export function createDataSource({ directory, uploadDir, getSettings, applySettings, identity = () => 'development', canWrite = () => true, matchActive = () => false,
  importTournament, followTournament, beforeMatchApply = () => {}, onMatchLoaded = () => {}, scope = () => '', fetchImpl, now = Date.now }) {
  fs.mkdirSync(directory, { recursive: true });
  const downloader = createSourceDownloader({ uploadDir, fetchImpl });
  let owner, activeScope, scopeRevision = '', baselineKey, config = { ...dataSourceDefaults }, state, previous, generation = 0, busy = false, controller, closed = false;
  let imageSources = {};
  let tournamentBaseline = null;
  const paused = () => config.sourceType === 'match' && config.pauseOnMatchStart && matchActive();
  const emptyState = () => ({ phase: 'idle', error: '', lastAttempt: 0, lastSuccess: 0, nextPullAt: 0, completed: 0, total: 0, summary: null, matchId: '', updatedAt: '', unchanged: false });
  function configFile() { return path.join(directory, crypto.createHash('sha256').update(owner).digest('hex') + '.json'); }
  function scopeRevisionFile() { return configFile() + '.scope-' + crypto.createHash('sha256').update(activeScope).digest('hex') + '.revision'; }
  function reset() { generation++; controller?.abort(); previous = null; imageSources = {}; tournamentBaseline = null; state = emptyState(); }
  function baselineFile() { return configFile() + '.baseline-' + crypto.createHash('sha256').update(baselineKey).digest('hex') + '.json'; }
  function sourceKey(tournamentId = config.tournamentId) { return JSON.stringify([owner, activeScope, scopeRevision, config.sourceType, config.url, config.matchId, tournamentId]); }
  function loadBaseline(key = sourceKey()) {
    baselineKey = key;
    previous = null; imageSources = {}; tournamentBaseline = null;
    try {
      const saved = JSON.parse(fs.readFileSync(baselineFile(), 'utf8'));
      if (saved.source === baselineKey) {
        previous = saved.previous || null; imageSources = saved.imageSources || {}; tournamentBaseline = saved.tournamentBaseline || null;
      }
    } catch {}
  }
  function saveBaseline() {
    const filename = baselineFile(), temporary = filename + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temporary, JSON.stringify({ source: baselineKey, previous, imageSources, tournamentBaseline }), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, filename);
    } finally { fs.rmSync(temporary, { force: true }); }
  }
  function ensureOwner() {
    const next = String(identity() || 'signed-out');
    const nextScope = String(scope() || '');
    if (next === owner && nextScope === activeScope) return;
    const changedOwner = next !== owner;
    owner = next; activeScope = nextScope; reset();
    scopeRevision = '';
    try { scopeRevision = fs.readFileSync(scopeRevisionFile(), 'utf8'); } catch {}
    if (changedOwner) {
      config = { ...dataSourceDefaults };
      try { config = validateDataSource(JSON.parse(fs.readFileSync(configFile(), 'utf8'))); } catch {}
    }
    loadBaseline();
  }
  function snapshot() { ensureOwner(); return { config: { ...config }, ...state, busy, paused: paused() }; }
  function configure(input) {
    ensureOwner();
    const next = validateDataSource(input);
    const filename = configFile(), temporary = filename + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(next, null, 2)); fs.renameSync(temporary, filename);
    reset(); config = next; loadBaseline();
    return snapshot();
  }
  async function hydrate(document, context, signal, epoch, source, abortTask) {
    const result = structuredClone(document), jobs = [], existing = getSettings().library.players;
    const sources = { ...imageSources };
    function add(target, key, label, identity) {
      if (!Object.hasOwn(target, key)) return;
      const value = target[key];
      if (typeof value !== 'string') throw new Error(`${label} 图片地址必须为字符串`);
      if (!value || /^\/(assets|uploads)\//.test(value)) { delete sources[identity]; return; }
      const url = expandSourceUrl(value, context);
      jobs.push({ label, target, key, identity, run: () => downloader.image(url, signal) });
      target[key] = '';
    }
    for (const row of result.players || []) {
      const saved = existing.find(player => player.steamId === row.steamId);
      const url = row.avatarJsonUrl ?? saved?.avatarJsonUrl ?? source.avatarJsonUrl;
      if (url) {
        const field = row.avatarJsonPath ?? saved?.avatarJsonPath ?? source.avatarJsonPath;
        row.avatarJsonUrl = url; row.avatarJsonPath = field;
        jobs.push({ label: `${row.name || row.steamId} 的头像`, target: row, key: 'avatar', identity: `player:${row.steamId}:avatar`,
          run: () => downloader.avatar({ url, field, context: { ...context, steamId: row.steamId }, signal }) });
        row.avatar = '';
      } else add(row, 'avatar', `${row.name || row.steamId} 的头像`, `player:${row.steamId}:avatar`);
      add(row, 'portrait', `${row.name || row.steamId} 的立绘`, `player:${row.steamId}:portrait`);
    }
    for (const [slot, team] of Object.entries(result.teams || {})) add(team, 'logo', `${slot} 队队标`, `team:${team.id || getSettings().teams[slot].poolId || slot}:logo`);
    if (result.settings?.broadcast) {
      add(result.settings.broadcast, 'sponsorLogo', '品牌图片', 'broadcast:sponsorLogo');
      if (result.settings.broadcast.transition) add(result.settings.broadcast.transition, 'logo', '转场图片', 'broadcast:transition:logo');
    }
    for (const [index, sponsor] of (result.settings?.sponsors?.items || []).entries()) add(sponsor, 'image', `赞助商 ${sponsor.name || ''}`, `sponsor:${sponsor.id || index}:image`);
    // Validate references, SteamIDs and all settings before doing any image downloads.
    buildMatchImport(getSettings(), result);
    if (jobs.length > 256) throw new Error('一次拉取最多下载 256 张图片，请分批维护大型选手池');
    signal.throwIfAborted();
    if (generation !== epoch) throw new Error('配置已切换，本次拉取已取消');
    state = { ...state, phase: jobs.length ? 'images' : 'applying', total: jobs.length, completed: 0 };
    let cursor = 0, bytes = 0, failure;
    const cache = new Map();
    async function worker() {
      while (cursor < jobs.length) {
        const job = jobs[cursor++];
        signal.throwIfAborted();
        const key = job.key + ':' + JSON.stringify(job.target);
        try {
          if (!cache.has(key)) cache.set(key, job.run());
          const image = await cache.get(key);
          bytes += image.bytes;
          if (bytes > 128 * 1024 ** 2) throw new Error('本次图片总大小超过 128 MB');
          // Compare the remote content hash, never the current locally edited
          // asset. Persist this baseline across restarts and manual refreshes.
          if (sources[job.identity] === image.path) {
            if (job.identity.startsWith('sponsor:')) job.target[job.key] = getSettings().sponsors.items.find((item, index) => `sponsor:${item.id || index}:image` === job.identity)?.image || image.path;
            else delete job.target[job.key];
          } else job.target[job.key] = image.path;
          sources[job.identity] = image.path;
          if (generation === epoch && !signal.aborted) state.completed++;
        } catch (error) {
          failure ||= new Error(`${job.label}：${error.message}`, { cause: error });
          abortTask(); throw failure;
        }
      }
    }
    const settled = await Promise.allSettled(Array.from({ length: Math.min(4, jobs.length) }, worker));
    const failed = settled.find(result => result.status === 'rejected');
    if (failed) throw failure || failed.reason;
    return { result, sources };
  }
  async function pull({ force = true } = {}) {
    ensureOwner();
    if (closed) throw new Error('数据拉取服务已关闭');
    if (busy) throw new Error('已有拉取任务正在进行');
    if (paused()) return snapshot();
    if (!canWrite()) throw new Error('当前无法修改比赛配置，请先登录并确认配置可编辑');
    if (!config.url) throw new Error('请先填写并保存比赛 JSON 拉取地址');
    const epoch = generation, taskOwner = owner, taskScope = String(scope()), source = { ...config }, abort = new AbortController();
    controller = abort; busy = true;
    state = { ...state, phase: 'fetching', error: '', lastAttempt: now(), nextPullAt: 0, completed: 0, total: 0 };
    const current = () => !closed && generation === epoch && String(identity() || 'signed-out') === taskOwner && String(scope()) === taskScope && canWrite();
    try {
      const context = { now: new Date(now()), timeZone: source.timeZone, matchId: source.matchId, tournamentId: source.tournamentId };
      const input = await downloader.json(expandSourceUrl(source.url, context), abort.signal, source.sourceType === 'tournament' ? 8 * 1024 ** 2 : 2 * 1024 ** 2, source.token ? { Authorization: 'Bearer '+source.token } : {});
      if (source.sourceType === 'tournament') {
        if (!current()) throw new Error('账号或配置已切换，本次拉取已取消');
        if (!importTournament) throw new Error('当前设备不支持锦标赛管理');
        if (source.tournamentId && input?.tournamentId !== source.tournamentId) throw new Error('网站返回的锦标赛 ID 与设置不一致');
        const key = sourceKey(typeof input?.tournamentId === 'string' ? input.tournamentId : source.tournamentId);
        if (key !== baselineKey) loadBaseline(key);
        // A restored configuration may no longer contain the previously imported event.
        const exists = getSettings().tournaments?.items?.some(row => row.id === input?.tournamentId);
        const document = force || !exists ? input : changedTournamentDocument(tournamentBaseline, input);
        const imported = await importTournament(document, { signal: abort.signal });
        if (!current()) throw new Error('账号或配置已切换，本次拉取已取消');
        if (source.followBroadcastMatch && imported.broadcastMatchId) followTournament?.(input.tournamentId, imported.broadcastMatchId);
        tournamentBaseline = updateTournamentFeedBaseline(tournamentBaseline, input);
        saveBaseline();
        state = { ...state, phase: 'success', lastSuccess: now(), error: '', matchId: '', tournamentId: imported.tournamentId, summary: null, unchanged: false };
        return { ...snapshot(), busy: false };
      }
      const document = validateMatchData(input);
      if (!current()) throw new Error('账号或配置已切换，本次拉取结果已取消');
      if (previous?.matchId !== document.matchId) { previous = null; imageSources = {}; }
      const { result: hydrated, sources } = await hydrate(document, { ...context, matchId: document.matchId || context.matchId }, abort.signal, epoch, source, () => abort.abort());
      if (!current()) throw new Error('账号或配置已切换，本次拉取结果已取消');
      if (paused()) throw new Error('比赛开始，拉取结果已暂缓应用');
      const patch = force ? hydrated : changedMatchData(previous, hydrated);
      const unchanged = !['settings', 'players', 'teams', 'veto'].some(key => Object.hasOwn(patch, key));
      const result = buildMatchImport(getSettings(), patch);
      beforeMatchApply(document.matchId || source.matchId);
      state.phase = 'applying';
      if (!unchanged) applySettings(result.settings);
      onMatchLoaded(document.matchId || source.matchId, source.url);
      imageSources = sources;
      previous = hydrated;
      saveBaseline();
      state = { ...state, phase: 'success', lastSuccess: now(), error: '', unchanged,
        matchId: document.matchId || '', updatedAt: document.updatedAt || '', summary: { ...result.summary, images: state.completed } };
    } catch (error) {
      abort.abort();
      if (generation === epoch) state = paused() ? { ...state, phase: 'paused', error: '' } : { ...state, phase: 'error', error: error.name === 'TimeoutError' ? '第三方服务器请求超时，请检查地址或网络后重试' : error.name === 'AbortError' ? '拉取已取消' : error.message || '第三方数据拉取失败' };
    } finally {
      if (controller === abort) controller = null;
      busy = false;
      if (generation === epoch) state.nextPullAt = config.enabled ? now() + config.intervalSeconds * 1000 : 0;
    }
    return snapshot();
  }
  const timer = setInterval(() => {
    ensureOwner();
    if (!closed && config.enabled && !paused() && canWrite() && !busy && now() >= state.nextPullAt) void pull({ force: false }).catch(() => {});
  }, 1000); timer.unref?.();
  ensureOwner();
  return { snapshot, configure, pull,
    async avatar(input) {
      ensureOwner();
      const source = { ...config }, taskOwner = owner, taskScope = activeScope, epoch = generation;
      const result = await downloader.avatar({ url: input.url, field: input.field ?? 'avatar',
        context: { timeZone: source.timeZone, matchId: source.matchId, steamId: input.steamId || '' } });
      if (epoch !== generation || String(identity() || 'signed-out') !== taskOwner || String(scope() || '') !== taskScope || !canWrite()) throw new Error('账号或配置已切换，请重新拉取头像');
      return result;
    },
    suspend() { ensureOwner(); configure({ ...config, enabled: false }); },
    invalidate() {
      ensureOwner();
      const revision = crypto.randomUUID(), filename = scopeRevisionFile(), temporary = filename + '.' + revision + '.tmp';
      try { fs.writeFileSync(temporary, revision, { flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, filename); }
      finally { fs.rmSync(temporary, { force: true }); }
      scopeRevision = revision; reset(); loadBaseline();
    },
    close() { closed = true; clearInterval(timer); reset(); },
  };
}
