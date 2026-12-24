const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { setTimeout: sleep } = require('node:timers/promises');
const { createReplayLan } = require('./replay-lan.cjs');
const { startReplayP2p, newPairingCode, pairNetwork, ndiExternalSource } = require('./replay-p2p.cjs');
const { installReplayEnvironment } = require('./replay-environment.cjs');
const { createReplayPlayer } = require('./replay-player.cjs');
const { createReplayAssetCache } = require('./replay-assets.cjs');

const validAsset = /^\/uploads\/[\w.-]{1,140}$/;
const defaults = { gotvDelay: 5, pre: 3, post: 2, ndiName: '', retentionRounds: 2 };
const maxClipMs = 18000, minLeadMs = 1600, minSwitchMs = 250, clusterGapMs = 2500;
const handoffTailMs = 120, handoffLeadMs = 310;
const maxRetainedClips = 256;
const returnLeadMs = 550;
const steam = id => typeof id === 'string' && /^7656119\d{10}$/.test(id);
const uuid = id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
const clamp = (x, a, b, fallback) => Number.isFinite(x) ? Math.min(b, Math.max(a, Math.round(x * 10) / 10)) : fallback;
const clampRate = (rate, fallback = 1) => Number.isFinite(rate) ? Math.max(.25, Math.min(2, Math.round(rate * 20) / 20)) : fallback;
const errorText = err => String(err?.message || err).slice(0, 250);
function parameters(input = {}) {
  return {
    gotvDelay: clamp(input.gotvDelay, 0, 180, defaults.gotvDelay),
    pre: clamp(input.pre, 1, 10, defaults.pre), post: clamp(input.post, 1, 8, defaults.post),
    ndiName: typeof input.ndiName === 'string' ? input.ndiName.trim().slice(0, 120) : '',
    retentionRounds: Number.isInteger(input.retentionRounds) ? Math.min(20, Math.max(1, input.retentionRounds)) : defaults.retentionRounds,
  };
}
// 主机击杀通知以副机收到时的本地时钟为基准，加上 GOTV 延迟后得到预计击杀时点。
function replayTiming({ gotvDelay, pre, post }, now) {
  return { due: now + Math.round(gotvDelay * 1000), save: now + Math.round((gotvDelay + post) * 1000),
    tailMs: Math.round((pre + post) * 1000) };
}

function nativeWorker(binary, onEvent) {
  let child;
  const pending = new Map();
  function close() { child?.stdin.end(); }
  function call(action, data = {}) {
    if (!child) {
      if (!fs.existsSync(binary)) return Promise.reject(new Error('缺少回放引擎，请使用带回放组件的安装包'));
      const instance = spawn(binary, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
      child = instance;
      instance.stdin.on('error', () => {});
      function stop() {
        if (child === instance) child = undefined;
        for (const waiter of pending.values()) waiter.finish(new Error('本地回放引擎已停止'));
        onEvent('disconnected');
      }
      instance.once('close', stop);
      instance.on('error', () => {});
      const records = createInterface({ input: instance.stdout });
      records.on('line', line => {
        let value;
        try { value = JSON.parse(line); } catch { return; }
        if (value.event) onEvent(value.event);
        else pending.get(value.id)?.finish(value.ok ? null : new Error(value.error), value.data);
      });
    }
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      // Allow the native worker to wait for OBS to close and reopen within a single setup.
      const expire = setTimeout(() => pending.get(id)?.finish(new Error('本地 OBS 响应超时')), action === 'connect' ? 48000 : 24000);
      pending.set(id, { finish(err, data) { clearTimeout(expire); pending.delete(id); err ? reject(err) : resolve(data); } });
      child.stdin.write(JSON.stringify({ id, action, data }) + '\n');
    });
  }
  return { call, close };
}

function createReplayController({ role, dataDir, identity, isOnAir, service, binary, ffmpeg, ffprobe, gsiInstaller, notify,
  launcher = nativeWorker, encodeMedia, lanOptions = {}, clientVersion = '', autoDiscover = true,
  rendezvous, p2pDirectory, startP2p = startReplayP2p, prepareStinger, ndiConfig = process.env.ProgramData && path.join(process.env.ProgramData, 'NDI', 'ndi-config.v1.json') }) {
  const settingsPath = path.join(dataDir, 'replay-control.json');
  let config = defaults, currentFrame, previous, peerReady = false, synchronized = false, obsConnected = false, obsReady = false,
    gsiInstalling = false, gsiAutoScan, obsRestartRequired = false, version = '', enabled = false, busy = '', error = '', notice = '', ndiName = '', playback, prepared = false,
    camera, armedSince = 0, syncedAt = 0, syncTimer, lastIdentity, assets = {};
  const captures = new Map(), replayFiles = new Map(), awaiting = new Map(), clips = [], timers = new Set();
  const closingRounds = new Set(), savesInProgress = new Set(), interruptedRounds = new Set();
  let liveRound, latestRecordedRound, roundOrder = 0, peerRoundReplay = false, endingPlayback = false;
  let sequencePlayback = false, peerTransport = false, transport, render, renderFile, clockSentAt = 0, restoring = false;
  let retention = defaults.retentionRounds, mediaOrder = 0, shotWindows = false;
  const roundFolders = new Map();
  const openFolders = new Set();
  const cachedReplays = new Map();
  const closedShots = [], pruningFolders = new Set();
  let encodeQueue = Promise.resolve();
  let shuttingDown = false;
  let room, p2p, networkMessage = '', ndiLease, lastWaitTimeout;
  let directory, route, activePlan, mode = 'lan';
  const mediaRoot = path.join(dataDir, 'managed-replay');
  const mediaEnabled = role === 'replay' && ffmpeg && ffprobe;
  if (mediaEnabled) {
    // Only clean generated playback files here. Recordings are kept by round.
    try {
      for (const entry of fs.readdirSync(mediaRoot, { withFileTypes: true })) {
        if (entry.isFile() && /^[a-f0-9-]{36}\.mp4$/.test(entry.name))
          fs.rmSync(path.join(mediaRoot, entry.name), { force: true });
        if (entry.isDirectory() && /^\.replay-[A-Za-z0-9]{6}$/.test(entry.name))
          fs.rmSync(path.join(mediaRoot, entry.name), { recursive: true, force: true });
      }
    } catch {}
  }
  const player = mediaEnabled ? createReplayPlayer(() => {
    if (playback) send({ type: 'ended', id: playback });
    // 主机确认切回后才发 stop；即使转场失败，也保留最后一帧等待重试。
  }, issue => {
    fail(issue);
    send({ type: 'ended', failed: true });
    void restore();
  }, (positionMs, durationMs, rate) => {
    if (!playback || Date.now() - clockSentAt < 180) return;
    clockSentAt = Date.now();
    send({ type: 'clock', id: playback, positionMs, durationMs, rate });
  }) : null;
  const uploads = path.join(dataDir, 'uploads');
  const assetCache = createReplayAssetCache(uploads);
  let assetEpoch = 0, syncEpoch = 0, ending;
  try { config = parameters(JSON.parse(fs.readFileSync(settingsPath, 'utf8'))); } catch {}
  function saveConfig(input) {
    const next = parameters(input);
    const temporary = settingsPath + '.tmp-' + crypto.randomUUID();
    try {
      fs.writeFileSync(temporary, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, settingsPath);
    } finally { fs.rmSync(temporary, { force: true }); }
    config = next;
  }
  const hostname = os.hostname().replace(/[^\w.-]/g, '').slice(0, 48) || 'REPLAY';
  const localNdi = 'FluentReplay-' + hostname;
  const selectedNdiName = () => room ? ndiName : config.ndiName || ndiName;
  const replayUrl = 'http://127.0.0.1:' + service.port + '/overlay?layer=replay';
  const state = () => ({ ...lan.status(), ...(rendezvous && { waiting: !!directory }), role, configured: !!identity(), synchronized, syncedAt, obsConnected, obsRestartRequired, gsiInstalling, gsiAutoScan,
    gsiConnected: service.hasRecentLiveInput(), peerReady, obsReady, ndiName: role === 'replay' ? hostname + ' (' + localNdi + ')' : ndiName,
    config, clips, latestRecordedRound, transport, enabled, busy, error: error || lan.status().error, notice,
    recording: !!armedSince, playing: !!playback || prepared || sequencePlayback || endingPlayback, version,
    recoveryRequired: role === 'main' && !!playback?.recovery,
    network: { mode: rendezvous ? mode : room ? 'p2p' : 'lan', peerIp: room?.peer,
      code: role === 'main' ? (rendezvous ? directory?.code : room?.code) : undefined,
      devices: directory?.devices, path: route, peerName: activePlan?.peerName,
      compatibility: directory?.compatibility,
      message: networkMessage, ndi: ndiLease?.status },
  });
  const changed = () => notify?.();
  function fail(err) { error = errorText(err); changed(); }
  function send(message) { if (lan.status().paired) try { lan.send(message); } catch (issue) { fail(issue); } }
  function forgetClips(ids) {
    for (let i = clips.length - 1; i >= 0; i--) if (ids.includes(clips[i].id)) clips.splice(i, 1);
    if (latestRecordedRound && !clips.some(item => item.roundId === latestRecordedRound.id)) latestRecordedRound = undefined;
    changed();
  }
  // 保留尚未结束的回合及其文件。待淘汰回合若仍被编码任务引用，先取消并等待任务结束。
  function pruneMedia() {
    if (!player || prepared || playback || sequencePlayback || restoring || savesInProgress.size || captures.size) return;
    try {
      const entries = fs.readdirSync(mediaRoot, { withFileTypes: true });
      const groups = entries.filter(item => item.isDirectory() && /^\d{13}-[a-f0-9-]{36}$/.test(item.name))
        .map(item => item.name).sort().reverse();
      const completed = groups.filter(group => !openFolders.has(path.join(mediaRoot, group)));
      const keep = new Set(completed.slice(0, retention));
      const removed = [];
      for (const group of groups) {
        const folder = path.join(mediaRoot, group);
        if (keep.has(group) || openFolders.has(folder) || pruningFolders.has(folder)) continue;
        if (fs.lstatSync(folder).isSymbolicLink()) continue;
        const inUse = [...cachedReplays.values()].filter(entry => entry.segments.some(clip => path.dirname(clip.file) === folder));
        if (inUse.length) {
          pruningFolders.add(folder);
          for (const entry of inUse) dropCache(entry);
          void Promise.allSettled(inUse.map(entry => entry.result)).then(() => {
            pruningFolders.delete(folder);
            if (!shuttingDown) pruneMedia();
          });
          continue;
        }
        fs.rmSync(folder, { recursive: true, force: true, maxRetries: 2, retryDelay: 40 });
        for (const [id, clip] of replayFiles) if (clip.file && path.dirname(clip.file) === folder) {
          removed.push(id);
          replayFiles.delete(id);
        }
      }
      if (removed.length) send({ type: 'pruned', ids: removed });
    } catch (issue) {
      if (issue.code !== 'ENOENT') fail(issue);
    }
  }
  function removeRender(file) {
    if (!file) return;
    const remove = retries => fs.promises.rm(file, { force: true }).catch(issue => {
      if (!retries) { fail(issue); return; }
      after(() => { void remove(retries - 1); }, 250);
    });
    void remove(3);
  }
  function dropCache(entry) {
    if (!entry) return;
    cachedReplays.delete(entry.key);
    entry.controller.abort();
    void entry.result.then(() => removeRender(entry.file), () => {});
  }
  function enqueueReplay(segments, priority = false) {
    const key = segments.map(clip => clip.id).join(',');
    const cached = cachedReplays.get(key);
    if (cached) return cached;
    const { encodeReplay, joinReplay } = encodeMedia || require('./replay-encode.cjs');
    const file = path.join(mediaRoot, crypto.randomUUID() + '.mp4');
    const controller = new AbortController();
    const singles = segments.length > 1 ? segments.map(clip => cachedReplays.get(clip.id)) : [];
    const raw = segments.map(clip => ({ file: clip.file, tailMs: clip.milliseconds, endOffsetMs: clip.endOffsetMs }));
    const start = async () => {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
      signal.throwIfAborted();
      if (singles.length && singles.every(item => item?.ready)) {
        try {
          const parts = await Promise.all(singles.map(async item => ({ file: item.file, durationMs: (await item.result)[0] })));
          return await joinReplay({ ffmpeg, ffprobe, segments: parts, output: file, signal, fast: true });
        } catch {
          signal.throwIfAborted();
        }
      }
      return await encodeReplay({ ffmpeg, ffprobe, segments: raw, output: file, signal, fast: true });
    };
    // 整回合优先一次编码；已有完整单片缓存时才直接拼接，避免先分段编码再合并。
    const result = segments.length > 1 && priority ? start() : encodeQueue.then(start);
    if (!(segments.length > 1 && priority)) encodeQueue = result.catch(() => {});
    const entry = { key, file, controller, result, segments, ready: false };
    cachedReplays.set(key, entry);
    void result.then(() => { entry.ready = true; }, () => { if (cachedReplays.get(key) === entry) cachedReplays.delete(key); });
    return entry;
  }
  function folderFor(roundId) {
    if (!roundFolders.has(roundId)) {
      mediaOrder = Math.max(Date.now(), mediaOrder + 1);
      roundFolders.set(roundId, path.join(mediaRoot, `${mediaOrder}-${roundId}`));
      openFolders.add(roundFolders.get(roundId));
      if (roundFolders.size > 128) {
        const oldest = roundFolders.keys().next().value;
        openFolders.delete(roundFolders.get(oldest));
        roundFolders.delete(oldest);
      }
    }
    return roundFolders.get(roundId);
  }
  function after(fn, ms) {
    if (shuttingDown) return;
    const timer = setTimeout(() => { timers.delete(timer); fn(); }, Math.max(0, ms));
    timers.add(timer);
    return timer;
  }
  function clearTimer(timer) { clearTimeout(timer); timers.delete(timer); }
  function discardCapture(item) {
    captures.delete(item.id); clearTimer(item.timer); clearTimer(item.switchTimer);
    if (camera === item) camera = undefined;
    if (!camera && closedShots.length && !savesInProgress.size) void writeShots();
    confirmRecordedRound(item.roundId);
  }
  // 等到回合结束且该回合的视角采集和缓冲写盘都完成后，主机才可把它作为最近录完的回合。
  function confirmRecordedRound(id) {
    if (!closingRounds.has(id) || savesInProgress.has(id) || closedShots.some(item => item.roundId === id) ||
        [...captures.values()].some(item => item.roundId === id)) return;
    closingRounds.delete(id);
    openFolders.delete(roundFolders.get(id));
    if (player && !shuttingDown) {
      const segments = [...replayFiles.values()].filter(clip => clip.roundId === id);
      if (segments.length > 1) enqueueReplay(segments, true);
    }
    send({ type: 'round-recorded', id });
    pruneMedia();
  }
  function resetCaptures() {
    for (const shot of closedShots) {
      closingRounds.delete(shot.roundId);
      interruptedRounds.add(shot.roundId);
      if (interruptedRounds.size > 128) interruptedRounds.delete(interruptedRounds.values().next().value);
    }
    closedShots.length = 0;
    for (const item of captures.values()) {
      if (item.roundId) {
        closingRounds.delete(item.roundId);
        interruptedRounds.add(item.roundId);
        if (interruptedRounds.size > 128) interruptedRounds.delete(interruptedRounds.values().next().value);
      }
      discardCapture(item);
    }
  }
  function planSave(item, at) {
    clearTimer(item.timer);
    item.save = Math.min(item.start + maxClipMs, at);
    item.timer = after(() => void saveCapture(item), item.save - Date.now());
  }
  const worker = launcher(binary, kind => {
    if (kind === 'disconnected') {
      obsConnected = obsReady = false; armedSince = 0; resetCaptures(); changed();
      if (role === 'main' && playback) { playback.recovery = true; clearTimer(playback.timer); }
      sendStatus();
      if (role === 'replay' && (playback || prepared || sequencePlayback)) {
        send({ type: 'ended', failed: true });
        clearTransport();
        prepared = sequencePlayback = false;
        playback = undefined;
      }
    }
    if (kind === 'ended' && role === 'replay' && playback) {
      send({ type: 'ended', id: playback });
      if (sequencePlayback) playback = undefined;
      else void restore();
    }
  });
  const routeName = { lan: '局域网直连', public: '公网 IP 直连', p2p: 'EasyTier 打洞' };
  const makeLink = (session, plan) => createReplayLan({
    ...lanOptions, role, identity, ...(session && { address: session.ip, directHost: session.peer }),
    ...(plan && { selected: { device: plan.peerDevice, key: plan.peerKey, match: plan.id }, addresses: plan.addresses }),
    onState() {
      if (lan.status().paired) {
        clearTimeout(lastWaitTimeout);
        if (route) networkMessage = '已连接 · ' + routeName[route];
        else if (room) networkMessage = '已通过 P2P 直连';
        if (role === 'main') void synchronize().catch(fail);
        else sendStatus();
      } else {
        if (networkMessage.startsWith('已连接') || networkMessage === '已通过 P2P 直连')
          networkMessage = '直连已断开，正在等待重新连接…';
        peerReady = synchronized = peerRoundReplay = peerTransport = false;
        latestRecordedRound = liveRound = previous = undefined;
        if (role === 'main') clips.length = 0;
        for (const waiter of awaiting.values()) waiter.reject(new Error('副机连接已断开'));
        if (role === 'main' && playback) void endMain(false);
        if (role === 'replay') {
          closingRounds.clear();
          resetCaptures();
          interruptedRounds.clear();
          if (prepared || playback || sequencePlayback) void restore();
          openFolders.clear();
          for (const entry of cachedReplays.values()) dropCache(entry);
          pruneMedia();
          void service.setReplayAuthorized?.(false);
        }
      }
      changed();
    },
    onMessage(message) { void receive(message).catch(fail); },
  });
  let lan = makeLink();
  function releaseNdiSource() {
    if (ndiLease?.owned) try { ndiExternalSource(ndiConfig, ndiLease.ip, false); } catch {}
    ndiLease = undefined;
  }
  function closeLink() {
    const tunnel = p2p;
    p2p = undefined;
    clearTimeout(lastWaitTimeout);
    lan.stop();
    tunnel?.close();
    releaseNdiSource();
    room = undefined; activePlan = undefined; route = undefined; networkMessage = '';
    lan = makeLink();
  }
  function closeNetwork() {
    const session = directory;
    directory = undefined;
    if (session) {
      clearTimeout(session.timer);
      session.abort.abort();
      if (identity()) void rendezvous({ action: 'leave', instance: session.id }).catch(() => {});
    }
    closeLink();
  }
  async function openTunnel(next, plan) {
    room = next;
    const publicFirst = !!(next.publicBind || next.publicPeer);
    route = publicFirst ? 'public' : 'p2p';
    networkMessage = publicFirst ? '正在启动公网直连…' : '正在启动 EasyTier…';
    changed();
    try {
      const tunnel = startP2p(p2pDirectory, next, role, message => {
        if (p2p !== tunnel) return;
        p2p = undefined;
        clearTimeout(lastWaitTimeout);
        lan.stop();
        enabled = false;
        networkMessage = message;
        changed();
      });
      p2p = tunnel;
      await tunnel.ready;
      if (p2p !== tunnel || !identity()) throw new Error('远程配对已取消');
      if (role === 'main') {
        try {
          if (!ndiConfig) throw new Error('no NDI configuration');
          const owned = ndiExternalSource(ndiConfig, next.peer, true);
          ndiLease = { ip: next.peer, owned, status: owned ? 'added' : 'present' };
        } catch { ndiLease = { status: 'manual' }; }
      }
      lan = makeLink(next, plan);
      networkMessage = publicFirst ? '正在尝试公网 IP 直连…' : '正在等待 EasyTier 打洞…';
      lan.start();
      enabled = role === 'main';
      const reportTimeout = () => {
        if (!lan.status().paired && room === next && p2p === tunnel) {
          networkMessage = '尚未建立直连，请检查两台设备的 UDP 网络。';
          changed();
        }
      };
      lastWaitTimeout = setTimeout(() => {
        if (!publicFirst) { reportTimeout(); return; }
        if (lan.status().paired || room !== next || p2p !== tunnel) return;
        tunnel.fallback();
        route = 'p2p';
        networkMessage = '公网 IP 暂不可达，正在尝试 EasyTier 打洞…';
        changed();
        lastWaitTimeout = setTimeout(reportTimeout, 20000);
        lastWaitTimeout.unref();
      }, publicFirst ? 10000 : 20000);
      lastWaitTimeout.unref();
    } catch (issue) {
      if (room === next) {
        const tunnel = p2p;
        p2p = undefined;
        tunnel?.close();
        networkMessage = errorText(issue);
      }
      throw issue;
    }
  }
  function reportedInterfaces() {
    return Object.entries(os.networkInterfaces()).flatMap(([name, nics]) =>
      /FluentReplay|EasyTier|Loopback/i.test(name) ? [] : (nics || [])
        .filter(nic => nic.family === 'IPv4' && !nic.internal)
        .map(nic => ({ ip: nic.address, mask: nic.netmask })));
  }
  function acceptPlan(plan, session) {
    if (!plan) {
      if (activePlan && !lan.status().paired) closeLink();
      if (!activePlan) networkMessage = role === 'main' ? '等待副机输入配对码' : '请选择主机并输入配对码';
      return;
    }
    if (activePlan?.id === plan.id) return;
    closeLink();
    activePlan = plan;
    mode = plan.mode;
    if (mode === 'lan') {
      route = 'lan';
      networkMessage = '正在连接局域网设备…';
      lan = makeLink(undefined, plan);
      lan.start();
      enabled = role === 'main';
      lastWaitTimeout = setTimeout(() => {
        if (activePlan === plan && !lan.status().paired) {
          networkMessage = '局域网直连未建立，请检查防火墙及路由器的设备隔离设置。';
          changed();
        }
      }, 10000);
      lastWaitTimeout.unref();
      return;
    }
    const next = { ...pairNetwork(plan.secret, role), publicBind: plan.publicBind, publicPeer: plan.publicPeer, peerEgress: plan.peerEgress };
    void openTunnel(next, plan).catch(() => {
      if (directory === session && activePlan === plan) changed();
    });
  }
  async function requestDirectory(session, action = 'status', data) {
    if (directory !== session) return;
    if (session.pending) {
      if (action === 'status') return session.pending;
      await session.pending.catch(() => {});
      if (directory !== session) return;
    }
    const pending = rendezvous({ action, instance: session.id, mode, name: hostname,
      ...(clientVersion && { client: { version: clientVersion, protocol: 1, settingsSchema: 2 } }),
      interfaces: reportedInterfaces(), ...(action === 'join' && { device: data?.device, code: data?.code }) }, session.abort.signal);
    session.pending = pending;
    try {
      const result = await pending;
      if (directory !== session) return;
      session.code = result.code;
      session.devices = result.devices;
      session.compatibility = result.compatibility;
      if (result.compatibility?.compatible === false) {
        closeLink(); networkMessage = '主端与 Replay 协议不兼容，请更新不兼容的客户端'; return;
      }
      acceptPlan(result.plan, session);
    } catch (issue) {
      if (directory !== session) return;
      if (action === 'status' && !activePlan) {
        session.code = undefined;
        session.devices = [];
        networkMessage = '无法获取在线设备 · ' + errorText(issue);
      }
      throw issue;
    } finally {
      if (session.pending === pending) session.pending = undefined;
      if (directory === session) changed();
    }
  }
  function registerDevice() {
    if (directory) return requestDirectory(directory);
    if (role === 'replay') mode = 'lan';
    const session = directory = { id: crypto.randomUUID(), abort: new AbortController() };
    const poll = async () => {
      try { await requestDirectory(session); }
      finally {
        if (directory === session) {
          session.timer = setTimeout(() => void poll().catch(() => {}), activePlan ? 8000 : 3000);
          session.timer.unref();
        }
      }
    };
    return poll();
  }
  async function changeNetwork(data) {
    if (armedSince || peerReady || playback || prepared || sequencePlayback || endingPlayback)
      throw new Error('请结束当前录制和回放，再切换网络');
    if (!['lan', 'p2p'].includes(data?.mode)) throw new Error('请选择有效的网络模式');
    if (rendezvous) {
      if (role !== 'main') throw new Error('请在主机选择回放网络');
      closeNetwork();
      mode = data.mode;
      enabled = true;
      await registerDevice().catch(() => {});
      return;
    }
    const next = data.mode === 'p2p'
      ? pairNetwork(role === 'main' ? newPairingCode() : data.code, role)
      : undefined;
    closeNetwork();
    enabled = false;
    if (!next) { lan.start(); enabled = role === 'main'; return; }
    await openTunnel(next);
  }
  function sendStatus() {
    if (role === 'replay') send({ type: 'status', ready: synchronized && obsReady && !!armedSince,
      ndiName: hostname + ' (' + localNdi + ')', version: clientVersion, roundReplay: true, transport: !!player });
  }
  function relevantAsset(refs, value) { if (typeof value === 'string' && validAsset.test(value) && !value.includes('..')) refs.add(value); }
  async function synchronize() {
    if (role !== 'main' || !lan.status().paired) return;
    const epoch = ++syncEpoch;
    const settings = service.getSettings(), refs = new Set(), selected = {
      schemaVersion: settings.schemaVersion, event: settings.event, stage: settings.stage, teams: settings.teams,
      players: settings.players, library: { players: settings.library.players.map(({ steamId, name, realName, country, avatar, portrait, isCoach }) =>
        ({ steamId, name, realName, country, avatar, portrait, isCoach })), teams: settings.library.teams },
      matchRules: settings.matchRules, focus: settings.focus, output: { safeArea: settings.output.safeArea },
      visible: { focus: settings.visible.focus }, broadcast: { ctColor: settings.broadcast.ctColor, tColor: settings.broadcast.tColor, motion: settings.broadcast.motion },
      canvas: { ...service.getDefaultUserConfiguration().canvas, nodes: { 'scoreboard.emblem': { asset: settings.canvas?.nodes?.['scoreboard.emblem']?.asset || '' } } },
    };
    for (const item of [...selected.library.players, ...Object.values(selected.players), ...Object.values(selected.teams)]) {
      for (const field of ['avatar', 'portrait', 'logo']) relevantAsset(refs, item[field]);
    }
    relevantAsset(refs, selected.canvas.nodes['scoreboard.emblem'].asset);
    const digests = await assetCache.manifest(refs);
    if (epoch !== syncEpoch || shuttingDown || !lan.status().paired) return;
    assets = digests;
    send({ type: 'settings', settings: selected, assets: digests, retention: config.retentionRounds, shotWindows: true });
  }
  const onSettings = () => {
    if (role !== 'main') return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => void synchronize().catch(fail), 250);
  };
  service.replayEvents?.on('settings', onSettings);

  function mainFrame(frame) {
    const reset = ['warmup', 'waiting'].includes(frame.mapPhase) || ['warmup', 'waiting'].includes(frame.phase);
    const ended = frame.roundState === 'over' || ['over', 'gameover', 'intermission'].includes(frame.phase) ||
      ['gameover', 'intermission'].includes(frame.mapPhase);
    const live = !reset && !ended && (['live', 'bomb', 'defuse'].includes(frame.phase) || frame.roundState === 'live');
    if (reset || (liveRound && liveRound.map !== frame.map)) {
      liveRound = previous = undefined;
    }
    const old = previous;
    // Freeze time can be the first packet of the next round, with no final 'over' packet.
    if (liveRound && !liveRound.closed && frame.round === liveRound.index + 1 &&
        (live || frame.roundState === 'freezetime' || frame.phase === 'freezetime')) closeLiveRound();
    if (live && (!liveRound || liveRound.index !== frame.round)) {
      liveRound = { id: crypto.randomUUID(), map: frame.map, index: frame.round, label: frame.map + ':' + frame.round, order: ++roundOrder };
    }
    const finishing = ended && liveRound && !liveRound.closed &&
      (frame.round === liveRound.index || frame.round === liveRound.index + 1);
    const round = finishing ? liveRound.label : frame.map + ':' + frame.round;
    previous = { round, index: frame.round, map: frame.map, live, players: new Map(frame.players.map(p => [p.id, p.roundKills])) };
    if (!enabled || !isOnAir() || !liveRound) return;
    if (peerReady && !liveRound.closed && (live || finishing && old?.live) && old?.round === round) {
      for (const p of frame.players) {
        const before = old.players.get(p.id);
        if (!steam(p.id) || !Number.isInteger(before) || p.roundKills <= before) continue;
        send({ type: 'kill', kill: { id: crypto.randomUUID(), steamId: p.id, name: String(p.name).slice(0, 60), round,
          roundId: liveRound.id, roundOrder: liveRound.order, kills: p.roundKills, count: p.roundKills - before, ...config } });
      }
    }
    if (finishing) closeLiveRound();
  }
  function closeLiveRound() {
    liveRound.closed = true;
    if (enabled && peerRoundReplay) send({ type: 'round-closed', id: liveRound.id });
  }
  // 用副机 GSI 的观战目标和击杀计数确认镜头，要求计数增长前后都在目标视角。
  function subFrame(frame) {
    currentFrame = frame;
    for (const item of captures.values()) {
      if (frame.map + ':' + frame.round !== item.round &&
          (!(frame.roundState === 'over' || frame.mapPhase === 'gameover') || frame.map + ':' + (frame.round - 1) !== item.round)) continue;
      const player = frame.players.find(p => p.id === item.steamId);
      if (!player) continue;
      const now = Date.now(), onTarget = frame.observed === item.steamId;
      if (camera === item && !onTarget && item.captured > 0) {
        if (shotWindows && !item.cutAt) item.cutAt = item.lastOnTargetAt;
        item.interrupted = true;
        continue;
      }
      if (camera === item && onTarget) item.confirmedAt ??= now;
      if (camera === item && onTarget) item.lastOnTargetAt = now;
      for (const mark of item.marks) {
        if (player.roundKills < mark.kills) { mark.onTargetBefore = onTarget; continue; }
        if (mark.checked || now < mark.due - 1500) continue;
        mark.checked = true;
        if (camera === item && onTarget && mark.onTargetBefore) {
          item.captured += mark.count;
          mark.observedAt = Math.min(now, Math.max(now - 400, mark.due));
          item.lastKillAt = now;
        }
        else if (!onTarget) item.missed = true;
        if (mark === item.marks.at(-1) && item.captured > 0) {
          const tail = shotWindows && closingRounds.has(item.roundId) ? item.post * 1000 : Math.max(item.post * 1000, clusterGapMs);
          planSave(item, now + tail);
        }
      }
    }
  }
  const onFrame = frame => { try { role === 'main' ? mainFrame(frame) : subFrame(frame); } catch (issue) { fail(issue); } };
  service.replayEvents?.on('frame', onFrame);

  // 按 GOTV 时间提前预约副机视角。同一选手相邻击杀可合并，中间插入其他视角或超出片段上限时另开片段。
  function queueCapture(kill) {
    if (!synchronized || !obsConnected || !armedSince || prepared || playback || sequencePlayback || !uuid(kill?.id) || !steam(kill.steamId) ||
        typeof kill.round !== 'string' || kill.round.length > 100 || !Number.isSafeInteger(kill.kills) || kill.kills < 1 || kill.kills > 20 || captures.size >= 128) return;
    const timing = parameters(kill), now = Date.now();
    const { due } = replayTiming(timing, now);
    const save = due + Math.max(timing.post * 1000, clusterGapMs);
    const mark = { due, kills: kill.kills, count: clamp(kill.count, 1, Math.min(kill.kills, 5), 1), checked: false,
      onTargetBefore: currentFrame?.observed === kill.steamId &&
        currentFrame.players.some(player => player.id === kill.steamId && player.roundKills < kill.kills) };
    const roundId = uuid(kill.roundId) ? kill.roundId : undefined;
    const latest = Array.from(captures.values()).findLast(item => item.steamId === kill.steamId && item.round === kill.round && item.roundId === roundId);
    if (latest && kill.kills <= latest.marks.at(-1).kills) return;
    const intervening = shotWindows && latest && [...captures.values()].some(item =>
      item.roundId === roundId && item.steamId !== kill.steamId && item.due > latest.marks.at(-1).due && item.due < due);
    if (latest && !intervening && !latest.interrupted && due <= latest.marks.at(-1).due + Math.max(clusterGapMs, timing.post * 1000)
        && save <= latest.start + maxClipMs) {
      latest.marks.push(mark); planSave(latest, save); return;
    }
    const item = { ...timing, due, start: due - timing.pre * 1000, steamId: kill.steamId, id: kill.id, round: kill.round, roundId,
      roundOrder: Number.isSafeInteger(kill.roundOrder) ? kill.roundOrder : 0,
      name: String(kill.name).slice(0, 60), marks: [mark], captured: 0 };
    captures.set(item.id, item);
    planSave(item, save);
    const selectTarget = async () => {
      if (!captures.has(item.id) || !armedSince || playback || prepared) return;
      const now = Date.now(), alreadyThere = currentFrame?.observed === item.steamId;
      const target = currentFrame?.players.find(p => p.id === item.steamId);
      if (camera || !target || savesInProgress.size) {
        const prior = camera;
        const earlierKillPending = prior?.marks.some(mark => !mark.checked && mark.due < item.due);
        const canHandoff = shotWindows && item.roundId && prior && prior.roundId === item.roundId && prior.steamId !== item.steamId &&
          prior.captured > 0 && prior.lastKillAt + handoffTailMs <= now && item.due - now >= handoffLeadMs &&
          !earlierKillPending && target && !savesInProgress.size && (!closedShots.length || item.save - closedShots[0].claimedAt < maxClipMs);
        if (!canHandoff) {
          const lead = shotWindows && prior ? handoffLeadMs : minSwitchMs;
          if (now + lead < item.due) item.switchTimer = after(selectTarget, shotWindows ? 35 : 100);
          else discardCapture(item);
          return;
        }
        // Leave a small gap around the spectator cut. Only confirmed POV time
        // should be replayed, even when two shots use the same saved buffer.
        closeShot(prior, prior.cutAt || now);
      }
      if (!alreadyThere && (shotWindows ? now > item.due - handoffLeadMs : now > item.due + minSwitchMs)) {
        discardCapture(item); return;
      }
      camera = item;
      item.claimedAt = now;
      if (alreadyThere) { item.confirmedAt = item.lastOnTargetAt = now; return; }
      try {
        if (!await worker.call('spectate', { slot: target.slot + 1 })) throw new Error('无法切换视角：请让副机 CS2 观战窗口保持前台');
      } catch (issue) { discardCapture(item); fail(issue); }
    };
    item.switchTimer = after(selectTarget, due - Math.max(minLeadMs, item.pre * 1000) - now);
  }
  function closeShot(item, cutAt) {
    captures.delete(item.id);
    clearTimer(item.timer);
    clearTimer(item.switchTimer);
    if (camera === item) camera = undefined;
    closedShots.push({ ...item, cutAt });
  }
  // Close each POV in memory, then save the common OBS buffer once. Saving at
  // each camera switch would delay the next selection behind OBS's disk write.
  async function writeShots() {
    if (!closedShots.length || savesInProgress.size || !armedSince || prepared || playback) return;
    const shots = closedShots.splice(0);
    const { roundId } = shots[0];
    savesInProgress.add(roundId);
    try {
      const folder = folderFor(roundId);
      const savedAt = Date.now();
      const result = await worker.call('save', { folder });
      if (!result?.clip || !lan.status().paired) return;
      if (!result.file || path.dirname(result.file) !== folder) throw new Error('副机未返回有效的回放文件');
      for (const [index, item] of shots.entries()) {
        const start = Math.max(item.start, armedSince, item.claimedAt, item.confirmedAt ?? 0);
        const milliseconds = Math.min(maxClipMs, item.cutAt - start);
        if (milliseconds < 100) continue;
        const marks = item.marks.filter(mark => mark.observedAt != null || (!item.captured && !mark.checked))
          .map(mark => ({ lag: item.cutAt - (mark.observedAt ?? mark.due), count: mark.count }))
          .filter(mark => mark.lag >= 0 && mark.lag <= milliseconds);
        const count = marks.reduce((total, mark) => total + mark.count, 0);
        if (!count) continue;
        const clip = { id: index === 0 ? result.clip : crypto.randomUUID(), player: item.name, round: item.round,
          roundId, roundOrder: item.roundOrder, confirmed: item.captured > 0, count, milliseconds, time: savedAt };
        const segment = { ...clip, file: result.file, marks, endOffsetMs: Math.max(0, savedAt - item.cutAt) };
        replayFiles.set(clip.id, segment);
        if (replayFiles.size > maxRetainedClips) replayFiles.delete(replayFiles.keys().next().value);
        if (shots.length === 1) enqueueReplay([segment]);
        send({ type: 'clip', clip });
      }
    } catch (issue) { fail(issue); send({ type: 'fault', message: errorText(issue) }); }
    finally {
      savesInProgress.delete(roundId);
      confirmRecordedRound(roundId);
      pruneMedia();
    }
  }
  async function saveCapture(item) {
    if (shotWindows && item.roundId) {
      if (camera === item && armedSince && !prepared && !playback &&
          (item.captured || (!item.missed && !item.interrupted && currentFrame?.observed === item.steamId))) {
        closeShot(item, item.cutAt || Date.now());
        await writeShots();
      } else discardCapture(item);
      return;
    }
    if (camera !== item || !armedSince || prepared || playback || item.interrupted ||
        (!item.captured && (item.missed || currentFrame?.observed !== item.steamId))) {
      discardCapture(item); return;
    }
    const savedAt = Date.now();
    const start = Math.max(item.start, armedSince, item.confirmedAt ?? item.claimedAt,
      item.confirmedAt != null && item.claimedAt !== item.confirmedAt ? item.claimedAt + 180 : item.claimedAt);
    const milliseconds = clamp(savedAt - start, player ? 400 : 2000, maxClipMs, 5000);
    const marks = item.marks.filter(mark => mark.observedAt != null || (!item.captured && !mark.checked))
      .map(mark => ({ lag: Math.max(0, savedAt - (mark.observedAt ?? mark.due)), count: mark.count }));
    const count = item.captured || item.marks.reduce((total, mark) => total + mark.count, 0);
    // Hold the POV until OBS has separated this save from the ongoing buffer.
    captures.delete(item.id); clearTimer(item.switchTimer);
    if (item.roundId) savesInProgress.add(item.roundId);
    try {
      const folder = player && item.roundId ? folderFor(item.roundId) : undefined;
      const result = await worker.call('save', folder ? { folder } : undefined);
      if (!result?.clip || !lan.status().paired) return;
      const clip = { id: result.clip, player: item.name, round: item.round, roundId: item.roundId, roundOrder: item.roundOrder,
        confirmed: item.captured > 0, count, milliseconds, time: Date.now() };
      if (player && (!folder || !result.file || path.dirname(result.file) !== folder)) throw new Error('副机未返回有效的回放文件');
      const segment = { ...clip, file: result.file, marks };
      replayFiles.set(clip.id, segment);
      if (replayFiles.size > maxRetainedClips) replayFiles.delete(replayFiles.keys().next().value);
      if (player) enqueueReplay([segment]);
      send({ type: 'clip', clip });
    } catch (issue) { fail(issue); send({ type: 'fault', message: errorText(issue) }); }
    finally { savesInProgress.delete(item.roundId); discardCapture(item); pruneMedia(); }
  }
  async function receive(msg) {
    if (!msg || typeof msg.type !== 'string') return;
    if (role === 'main') {
      if (msg.type === 'status') { peerReady = msg.ready === true; peerRoundReplay = msg.roundReplay === true; peerTransport = msg.transport === true; ndiName = typeof msg.ndiName === 'string' ? msg.ndiName.slice(0, 120) : ''; version = String(msg.version || '').slice(0, 24); changed(); }
      if (msg.type === 'clip' && uuid(msg.clip?.id)) {
        const clip = { id: msg.clip.id, player: String(msg.clip.player).slice(0, 60), round: String(msg.clip.round).slice(0, 100),
          time: Date.now(), confirmed: msg.clip.confirmed === true, count: clamp(msg.clip.count, 1, 5, 1),
          milliseconds: clamp(msg.clip.milliseconds, 100, maxClipMs, 5000),
          roundId: uuid(msg.clip.roundId) ? msg.clip.roundId : undefined,
          roundOrder: Number.isSafeInteger(msg.clip.roundOrder) ? msg.clip.roundOrder : 0 };
        clips.unshift(clip); if (clips.length > maxRetainedClips) clips.pop();
        if (latestRecordedRound && !clips.some(item => item.roundId === latestRecordedRound.id)) latestRecordedRound = undefined;
        changed();
      }
      if (msg.type === 'round-recorded' && uuid(msg.id)) {
        const recorded = clips.filter(clip => clip.roundId === msg.id);
        const first = recorded[0];
        if (first && first.roundOrder > (latestRecordedRound?.order || 0)) {
          latestRecordedRound = { id: msg.id, label: first.round, order: first.roundOrder, count: recorded.length };
          changed();
        }
      }
      if (msg.type === 'pruned' && Array.isArray(msg.ids) && msg.ids.length <= maxRetainedClips) forgetClips(msg.ids.filter(uuid));
      if (msg.type === 'response') awaiting.get(msg.id)?.receive(msg);
      if (msg.type === 'clock' && transport && playback?.modern && msg.id === playback.playId) {
        const positionMs = clamp(msg.positionMs, 0, transport.durationMs, transport.positionMs);
        const rate = clampRate(msg.rate, transport.rate);
        if (positionMs !== transport.positionMs || rate !== transport.rate)
          scheduleEnd(playback, (transport.durationMs - positionMs) / rate);
        transport = { ...transport, positionMs, rate, playing: true };
        changed();
      }
      if (msg.type === 'ended' && playback) {
        if (msg.failed) await endMain(false);
        else if (playback.modern) { if (msg.id === playback.playId) await endMain(true); }
        else if (!playback.sequence) await endMain(false);
        else if (msg.id === playback.playId) await advanceRound(playback);
      }
      if (msg.type === 'fault') fail(new Error(String(msg.message).slice(0, 250)));
      if (msg.type === 'asset-request' && validAsset.test(msg.ref) && assets[msg.ref]) {
        const epoch = assetEpoch, expected = assets[msg.ref];
        const { digest, bytes } = await assetCache.read(msg.ref, true);
        if (epoch === assetEpoch && expected === digest && assets[msg.ref] === digest)
          send({ type: 'asset', ref: msg.ref, digest, bytes: bytes.toString('base64') });
      }
      return;
    }
    if (msg.type === 'settings') {
      service.applyReplaySettings(msg.settings);
      assets = msg.assets && typeof msg.assets === 'object' ? msg.assets : {};
      shotWindows = !!player && msg.shotWindows === true;
      retention = parameters({ retentionRounds: msg.retention }).retentionRounds;
      pruneMedia();
      synchronized = true; syncedAt = Date.now();
      await service.setReplayAuthorized?.(true);
      changed(); sendStatus();
      await requestAssets();
    } else if (msg.type === 'asset' && validAsset.test(msg.ref) && !msg.ref.includes('..') &&
        msg.digest === assets[msg.ref] && typeof msg.bytes === 'string' && msg.bytes.length <= 8 * 1024 * 1024) {
      const data = Buffer.from(msg.bytes, 'base64');
      if (crypto.createHash('sha256').update(data).digest('hex') === msg.digest) {
        const epoch = assetEpoch;
        const dest = path.join(uploads, path.basename(msg.ref));
        const tmp = dest + '.replay-' + crypto.randomUUID();
        try {
          await fs.promises.writeFile(tmp, data, { mode: 0o600, flag: 'wx' });
          if (epoch !== assetEpoch || assets[msg.ref] !== msg.digest || shuttingDown) return;
          fs.renameSync(tmp, dest);
          await assetCache.remember(msg.ref, data, msg.digest);
        } finally { await fs.promises.rm(tmp, { force: true }); }
      }
      await requestAssets(msg.ref);
    } else if (msg.type === 'kill') queueCapture(msg.kill);
    else if (msg.type === 'round-closed' && uuid(msg.id) && closingRounds.size < 128) {
      if (interruptedRounds.delete(msg.id)) return;
      closingRounds.add(msg.id);
      if (shotWindows) for (const item of captures.values()) {
        if (item.roundId !== msg.id) continue;
        const last = item.marks.at(-1);
        const cutoff = (item.lastKillAt && last.checked ? item.lastKillAt : last.due) + item.post * 1000;
        if (cutoff < item.save) planSave(item, cutoff);
      }
      confirmRecordedRound(msg.id);
    }
    else if (msg.type === 'command' && uuid(msg.id)) {
      try {
        let data;
        if (msg.action === 'prepare-timeline' && player && !busy && !prepared && !playback && armedSince &&
            Array.isArray(msg.clips) && msg.clips.length && msg.clips.length <= 16 &&
            msg.clips.every((id, index) => uuid(id) && msg.clips.indexOf(id) === index && replayFiles.get(id)?.file)) {
          data = await prepareTimeline(msg.clips.map(id => replayFiles.get(id)));
        } else if (msg.action === 'prepare' && replayFiles.has(msg.clip) && !busy && !prepared && !playback &&
            (armedSince || sequencePlayback && msg.sequence === true)) {
          prepared = true;
          sequencePlayback = msg.sequence === true;
          armedSince = 0; resetCaptures(); sendStatus();
          try { data = await worker.call('prepare', { clip: msg.clip, tailMs: replayFiles.get(msg.clip).milliseconds }); }
          catch (issue) { await restore(); throw issue; }
        } else if (msg.action === 'play-timeline' && player && prepared && renderFile && !playback) {
          playback = msg.id;
          prepared = false;
          clockSentAt = 0;
          player.play();
          changed();
        } else if (msg.action === 'speed' && player && playback && renderFile && Number.isFinite(msg.rate)) {
          data = { rate: player.speed(clampRate(msg.rate)) };
        } else if (msg.action === 'play' && prepared && !playback) {
          playback = msg.id;
          prepared = false;
          try { await worker.call('play'); }
          catch (issue) { await restore(); throw issue; }
          changed();
        } else if (msg.action === 'stop') await restore();
        else throw new Error('片段不可用，或副机正在播放');
        send({ type: 'response', id: msg.id, data, ok: true });
      } catch (issue) { send({ type: 'response', id: msg.id, error: errorText(issue), ok: false }); }
    }
  }
  let assetQueue = [];
  async function requestAssets(finished) {
    if (!finished) {
      const epoch = ++assetEpoch, expected = assets;
      const refs = new Set(Object.keys(expected).filter(ref => validAsset.test(ref) && !ref.includes('..') && /^[a-f0-9]{64}$/.test(expected[ref])));
      const local = await assetCache.manifest(refs);
      if (epoch !== assetEpoch || assets !== expected || shuttingDown) return;
      assetQueue = [...refs].filter(ref => local[ref] !== expected[ref]);
    }
    else if (assetQueue[0] === finished) assetQueue.shift();
    if (assetQueue.length) send({ type: 'asset-request', ref: assetQueue[0] });
  }
  function clearTransport() {
    render?.abort();
    render = undefined;
    player?.reset();
    renderFile = undefined;
  }
  // 用最终编码时长换算击杀标记位置，待播放器和 OBS 都就绪后把完整时间轴交给主机。
  async function prepareTimeline(segments) {
    const controller = new AbortController();
    render = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    const entry = enqueueReplay(segments, true);
    prepared = true;
    armedSince = 0;
    resetCaptures(); sendStatus(); changed();
    let abort;
    try {
      const cancelled = new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
      });
      const durations = await Promise.race([entry.result, cancelled]);
      signal.throwIfAborted();
      const kills = [];
      let offset = 0;
      for (const [index, segment] of segments.entries()) {
        const duration = durations[index];
        for (const mark of segment.marks) if (mark.lag <= duration)
          kills.push({ atMs: offset + Math.max(0, duration - mark.lag), player: segment.player, count: mark.count });
        offset += duration;
      }
      // The hidden browser source can load the first frame while OBS switches.
      const [durationMs] = await Promise.all([
        player.prepare(entry.file, offset, signal), worker.call('prepare-transport'),
      ]);
      signal.throwIfAborted();
      renderFile = entry.file;
      for (const kill of kills) kill.atMs = Math.min(kill.atMs, durationMs);
      return { durationMs, positionMs: 0, rate: 1, playing: false, kills };
    } catch (issue) {
      const timedOut = signal.reason?.name === 'TimeoutError';
      if (render === controller) await restore();
      if (timedOut) throw new Error('副机准备回放超时');
      throw issue;
    } finally {
      if (abort) signal.removeEventListener('abort', abort);
    }
  }
  async function restore() {
    if (!prepared && !playback && !sequencePlayback) return;
    restoring = true;
    prepared = sequencePlayback = false; playback = undefined;
    clearTransport();
    try { await worker.call('restore'); armedSince = Date.now(); }
    catch (issue) { fail(issue); }
    finally { restoring = false; }
    pruneMedia(); sendStatus(); changed();
  }
  function request(action, clip, options = {}) {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const done = (error, value) => { clearTimeout(timer); awaiting.delete(id); error ? reject(error) : resolve(value); };
      const timer = setTimeout(() => done(new Error('副机操作超时')), action === 'prepare-timeline' ? 33000 : 24500);
      awaiting.set(id, { receive: msg => done(msg.ok ? null : new Error(msg.error), msg.data), reject: err => done(err) });
      options.onSent?.(id);
      try { lan.send({ type: 'command', id, action, clip, sequence: options.sequence, clips: options.clips, rate: options.rate }); } catch (issue) { done(issue); }
    });
  }
  async function endMain(stopReplay, confirmedLive = false) {
    if (ending) return ending;
    if (!playback) return;
    const current = playback; playback = undefined; clearTimer(current.timer);
    endingPlayback = true;
    changed();
    ending = (async () => { try {
      // 取消可能发生在切入转场中，必须等它完成后再请求切回。
      await current.switching?.catch(() => {});
      try {
        if (!confirmedLive) {
          if (current.recovery && !obsConnected) throw new Error('主机 OBS 已断开。请重新连接 OBS，或确认已手动恢复直播。');
          await worker.call('return', { transitions: !!prepareStinger && !!current.switching, returnScene: current.returnScene });
        }
      }
      catch (issue) { fail(issue); if (current.switching) { current.recovery = true; playback = current; return; } }
      if (stopReplay && lan.status().paired) await request('stop').catch(fail);
    } finally { if (!playback) transport = undefined; endingPlayback = false; changed(); } })();
    try { await ending; } finally { ending = undefined; }
  }
  function scheduleEnd(current, remaining) {
    clearTimer(current.timer);
    if (current.recovery) return;
    // Give the return transition time to cover the last replay frame.
    current.timer = after(() => void endMain(true), Math.max(0, remaining - (current.transition ? returnLeadMs : 0)));
  }
  // 先让副机准备素材并预留 NDI 连接时间，再切主机场景并发出播放指令。等待期间允许停止。
  async function playTimeline(current, queue) {
    const result = await request('prepare-timeline', undefined, { clips: queue });
    if (playback !== current) return;
    const durationMs = clamp(result?.durationMs, 1, maxClipMs * queue.length + 1000, 0);
    if (!durationMs) throw new Error('副机未返回有效的回放时长');
    const kills = Array.isArray(result.kills) ? result.kills.slice(0, 100).map(mark => ({
      player: String(mark?.player || '').slice(0, 60),
      atMs: clamp(mark?.atMs, 0, durationMs, 0), count: clamp(mark?.count, 1, 5, 1),
    })) : [];
    transport = { durationMs, positionMs: 0, rate: 1, playing: false, kills };
    changed();
    const switched = await (current.switching = worker.call('switch', { ndiName: selectedNdiName(), transitions: !!prepareStinger }));
    current.returnScene = switched?.returnScene;
    current.transition = switched?.transition === true;
    if (playback !== current) {
      return;
    }
    await request('play-timeline', undefined, { onSent: id => { current.playId = id; } });
    if (playback !== current) return;
    const {positionMs, rate} = transport;
    scheduleEnd(current, (durationMs - positionMs) / rate);
  }
  // 兼容逐段播放的副机。只有首段需要切入 NDI 场景，后续段沿用该场景。
  async function playClip(current, clip, first) {
    const result = await request('prepare', clip, { sequence: current.sequence || undefined });
    if (first) {
      if (playback !== current) return;
      const switched = await (current.switching = worker.call('switch', { ndiName: selectedNdiName(), transitions: !!prepareStinger }));
      current.returnScene = switched?.returnScene;
    }
    if (playback !== current) return;
    let playId;
    const started = await request('play', undefined, { onSent: id => { playId = current.playId = id; } });
    if (playback === current && current.playId === playId) {
      const remaining = clamp(started?.durationMs, 0, 180000, clamp(result?.durationMs, 1000, maxClipMs, 6000));
      current.timer = after(() => void endMain(true), remaining + 1200);
    }
  }
  async function advanceRound(current) {
    clearTimer(current.timer);
    current.playId = undefined;
    const next = current.queue.shift();
    if (!next) return endMain(true);
    try { await playClip(current, next, false); }
    catch (issue) {
      if (playback === current) { await endMain(true); fail(issue); }
    }
  }
  async function setup() {
    if (playback || prepared || sequencePlayback || endingPlayback || armedSince) throw new Error('请先结束当前录制或回放');
    obsConnected = obsReady = false;
    if (role === 'main' && prepareStinger) {
      const file = await prepareStinger(dataDir);
      await worker.call('install-transitions', { file });
    }
    await worker.call('connect', { launch: true });
    obsConnected = true;
    changed();
    if (role === 'main') {
      const name = selectedNdiName();
      await worker.call('setup-main', { ndiName: name });
    } else {
      await worker.call('setup-replay', { ndiName: localNdi, url: replayUrl, playerUrl: await player?.url() });
      const arm = await worker.call('arm');
      obsRestartRequired = arm?.restartRequired === true;
      if (obsRestartRequired) {
        sendStatus();
        return;
      }
      armedSince = Date.now();
    }
    obsReady = true;
    notice = role === 'main' ? '已配置 OBS 的 Fluent Replay · NDI 场景。播放结束后会返回原直播场景。' : '已配置 OBS 录制和回放场景，并开始录制。';
    sendStatus();
  }
  async function installGsi() {
    if (!gsiInstaller || gsiInstalling) return;
    gsiInstalling = true;
    try {
      const found = await gsiInstaller.scan();
      const target = found.candidates.find(entry => entry.id === found.selectedId);
      if (target?.writable && target.status === 'missing')
        await gsiInstaller.install({ candidateId: target.id, automatic: true });
    } finally {
      gsiAutoScan = gsiInstaller.getSnapshot();
      gsiInstalling = false;
      changed();
    }
  }
  const identityTimer = setInterval(() => {
    const id = identity()?.ticket?.payload?.user;
    if (id === lastIdentity) return;
    assetCache.clear(); assetEpoch++; syncEpoch++;
    if (lastIdentity) { closeNetwork(); enabled = false; clips.length = 0; replayFiles.clear(); }
    lastIdentity = id;
    if (id && role === 'replay' && autoDiscover) {
      if (rendezvous) void registerDevice().catch(() => {});
      else if (!room) lan.start();
      void installGsi().then(changed).catch(fail);
    }
    else if (!id && lan.status().waiting) { lan.stop(); enabled = false; }
    changed();
  }, 1000);
  identityTimer.unref();
  return {
    state,
    invalidateAssets() { assetCache.clear(); assetEpoch++; syncEpoch++; onSettings(); },
    diagnostics: () => ({ timers: timers.size, assets: assetCache.diagnostics() }),
    getPortableSettings() {
      if (role !== 'main') return undefined;
      const { gotvDelay, pre, post, retentionRounds } = config;
      return { gotvDelay, pre, post, retentionRounds };
    },
    applyPortableSettings(input) {
      if (role !== 'main') throw new Error('请在主机导入回放配置');
      if (busy || playback || prepared || sequencePlayback || armedSince) throw new Error('请结束当前录制或回放操作，再导入回放配置');
      saveConfig({ ...input, ndiName: config.ndiName });
      onSettings();
      changed();
    },
    async invoke(action, data) {
    if (!identity() && !['status', 'install-environment'].includes(action)) throw new Error('请登录并完成本次启动授权');
    if (action === 'status') return state();
    if (shuttingDown) throw new Error('回放组件正在退出');
    if (action === 'speed' && role === 'main') {
      const current = playback;
      if (!current?.modern || !current.playId || !transport) throw new Error('当前没有可调速的回放');
      await request('speed', undefined, { rate: clampRate(data?.rate) });
      return state();
    }
    if (action === 'stop' && role === 'main' && (playback || ending)) { await endMain(true); return state(); }
    if (busy) throw new Error('请等待当前回放操作完成');
    busy = action; error = ''; notice = ''; changed();
    try {
      if (action === 'wait' && role === 'main') {
        if (rendezvous) { enabled = true; await registerDevice().catch(() => {}); }
        else {
          if (room && !p2p) throw new Error('请在网络配置中重新启动远程连接');
          lan.start(); enabled = true;
        }
      }
      else if (action === 'disconnect') {
        if (playback || endingPlayback) throw new Error('请先恢复直播并结束回放');
        enabled = false; closeNetwork();
      }
      else if (action === 'set-network') await changeNetwork(data);
      else if (action === 'refresh-devices' && role === 'replay' && rendezvous) await registerDevice();
      else if (action === 'pair-device' && role === 'replay' && rendezvous) {
        if (lan.status().paired || armedSince || playback || prepared) throw new Error('请先结束录制及当前连接');
        if (room && !p2p) closeLink();
        if (!directory) await registerDevice();
        await requestDirectory(directory, 'join', data);
      }
      else if (action === 'discover' && role === 'replay') {
        if (rendezvous) throw new Error('请选择设备并输入主机配对码');
        if (room) throw new Error('请在网络配置中使用远程配对码');
        lan.start(); if (data?.host) lan.dial(data.host);
      }
      else if (action === 'gsi' && role === 'replay') await installGsi();
      else if (action === 'install-environment') {
        if (playback || prepared || sequencePlayback || armedSince) throw new Error('请先结束当前录制或回放');
        const result = await installReplayEnvironment();
        if (!result.ok) throw new Error(result.message);
        notice = result.message;
      }
      else if (action === 'setup') await setup();
      else if (action === 'reconnect-obs' && role === 'main') {
        await worker.call('connect', { launch: true });
        obsConnected = true;
        const scene = await worker.call('inspect-main');
        obsReady = true;
        if (playback && scene?.replay === false) await endMain(true);
        notice = playback ? 'OBS 已连接。可点击返回直播；如已手动恢复，请确认直播已恢复。' : 'OBS 已重新连接，当前直播场景已保留。';
      }
      else if (action === 'confirm-live' && role === 'main') await endMain(true, true);
      else if (action === 'pause-capture' && role === 'replay') {
        if (prepared || playback || sequencePlayback) throw new Error('请先在主机结束回放');
        if (armedSince) { await worker.call('pause-capture'); armedSince = 0; resetCaptures(); sendStatus(); }
      }
      else if (action === 'save-config' && role === 'main') {
        saveConfig(data);
        onSettings();
      } else if (['play', 'play-last-round'].includes(action) && role === 'main') {
        const sequence = action === 'play-last-round';
        const queue = sequence
          ? (latestRecordedRound ? clips.filter(clip => clip.roundId === latestRecordedRound.id).reverse().map(clip => clip.id) : [])
          : clips.filter(clip => clip.id === data?.id).map(clip => clip.id);
        if (!obsReady || !peerReady || playback || endingPlayback || !queue.length || (sequence && !peerRoundReplay))
          throw new Error('请先配置 OBS，并等待副机录好可播放的片段');
        const current = { sequence, queue, modern: peerTransport };
        playback = current;
        try {
          if (current.modern) await playTimeline(current, queue);
          else await playClip(current, queue.shift(), true);
        } catch (issue) { if (playback === current) await endMain(true); throw issue; }
      } else if (action === 'stop' && role === 'main') await endMain(true);
      else throw new Error('此设备不支持该回放操作');
    } catch (issue) { fail(issue); throw issue; }
    finally { busy = ''; changed(); }
    return state();
  }, async close() {
    shuttingDown = true;
    clearInterval(identityTimer); clearTimeout(syncTimer);
    service.replayEvents?.off('settings', onSettings); service.replayEvents?.off('frame', onFrame);
    if (role === 'main') await endMain(true);
    else {
      await restore();
      player?.close();
      for (const entry of cachedReplays.values()) dropCache(entry);
      if (armedSince) await worker.call('pause-capture').catch(fail);
    }
    for (const timer of [...timers]) clearTimer(timer);
    assetCache.clear(); assetEpoch++; syncEpoch++;
    closeNetwork(); worker.close();
  } };
}
module.exports = { createReplayController, replayTiming };
