import express from "express";
import http from "node:http";
import { listenLoopback } from './listen-loopback.mjs';
import { Server } from "socket.io";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import {
  defaults,
  emptyMatch,
  merge,
  normalizeGsi,
  validateSettings,
} from "../shared/model.mjs";
import { demoFrame, demoDisconnect, killfeedCycle, killfeedPlays } from "./demo.mjs";
import { demoTeams } from "../shared/demo-players.mjs";
import { isFinishedMap, MatchResultsTracker } from "../shared/match-results.mjs";
import { createAutoResultsSwitch, demoResultsFrame } from "./post-match.mjs";
import { createFinishedMapStore, snapshotFinishedMap } from './finished-map.mjs';
import { createFinishedMapChannel } from './finished-map-channel.mjs';
import { createSettingsValidation } from './settings-validation.mjs';
import { archiveRequest, sendArchive } from './archive-response.mjs';
import { createLocalWriteGuard } from './local-write-guard.mjs';
import { migrateSettings, SETTINGS_SCHEMA_VERSION } from "../shared/settings-migrations.mjs";
import { excludeGsiCoaches, gsiFromMatch, publicGsi } from "../shared/gsi-fields.mjs";
import { decodeFontUpload } from "./font-upload.mjs";
import { inspectAudioFile } from './audio-file.mjs';
import { storeFileUpload, inspectImageFile, validateClientBackground } from './file-upload.mjs';
import { createMatchPauseTracker } from '../shared/match-pause.mjs';
import { createRoundDisplayTracker, hasMapScores } from '../shared/round-display.mjs';
import { createMediaLease } from './media-lease.mjs';
import { updatePlayerCustomization } from "../shared/customization.mjs";
import { TeamSideResolver } from "../shared/match-rules.mjs";
import { BombClock } from "../shared/bomb-clock.mjs";
import { MapSeriesSync, stabilizeVeto } from "../shared/map-series.mjs";
import { BombCarrierResolver } from "../shared/bomb-carrier.mjs";
import { UtilityClock, grenadeOwner } from "../shared/radar-utility.mjs";
import { normalizeKill } from "./events.mjs";
import { createDisconnectTracker } from "./disconnects.mjs";
import { captureLayout, currentLayoutLibrary, captureActiveLayout, validateLayoutLibrary, applyLayoutConfiguration } from '../shared/layout-library.mjs';
import { exportLayoutPackage, importLayoutPackage } from './layout-package.mjs';
import { createWorkCopyContext } from './work-copy-context.mjs';
import { exportConfigurationPackage, importConfigurationPackage, validateReplaySettings } from './config-package.mjs';
import { applyStudioValues } from '../shared/studio-fields.mjs';
import { directorPatch, directorSnapshot } from './lan-director.mjs';
import { createLanGameLog } from './lan-game.mjs';
import { receiveBroadcastEvents } from './broadcast-events.cjs';
import { attachObserverEngine } from './observer/director.mjs';
import { observerHlaeToken } from './observer/hlae-bridge.mjs';
import { validateObserverConfiguration } from './observer/configuration.mjs';
import { normalizeLaunchOptions } from '../electron/hlae-launch.cjs';
import { voiceActivity } from '../shared/voice.mjs';
import { createListenIn } from './listen-in.mjs';
import { createChatDisplay } from './chat-display.mjs';
import { followChatLog, parseChatLine } from './game-chat-log.mjs';
import { createDataSource } from './data-source.mjs';
import { createResultPush } from './result-push.mjs';
import { createRealtimePush } from './realtime-push.mjs';
import { createTournamentManager } from './tournaments.mjs';
import { createHudOutput } from './hud-output.mjs';
import { buildPreflight } from '../shared/preflight.mjs';
import {
  validateLibrary,
  importPlayers,
  applyTeam,
  bindRoster,
  syncRosterBindings,
} from "../shared/library.mjs";

export function gsiConfig(port, token) {
  return `"Fluent Observer"\n{\n  "uri" "http://127.0.0.1:${port}/gsi"\n  "timeout" "5.0"\n  "buffer" "0.01"\n  "throttle" "0.05"\n  "heartbeat" "5.0"\n  "auth" { "token" "${token}" }\n  "data"\n  {\n${["provider", "map", "round", "player_id", "player_state", "player_weapons", "player_match_stats", "player_position", "allplayers_id", "allplayers_state", "allplayers_match_stats", "allplayers_weapons", "allplayers_position", "phase_countdowns", "allgrenades", "bomb"].map((k) => `    "${k}" "1"`).join("\n")}\n  }\n}\n`;
}
export async function startServer({
  asrStorage,
  getChatLogPath,
  port = 3199,
  dataDir = path.resolve(".local"),
  distDir = path.resolve("dist"),
  accountBridge = null,
  controlOrigin = null,
  replayOnly = false,
  withConfigurationPackage = task => task(),
  readReplayPackageSettings,
  applyReplayPackageSettings,
  readLegacyHlaeOptions,
  observerResourcesDir,
  getWorkspaceContext = () => null,
  onConfigurationChanged = () => {},
  onAssetsRestored = () => {},
} = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const settingsPath = path.join(dataDir, "settings.json");
  const tokenPath = path.join(dataDir, "gsi-token");
  const token = fs.existsSync(tokenPath)
    ? fs.readFileSync(tokenPath, "utf8").trim()
    : crypto.randomBytes(24).toString("hex");
  fs.writeFileSync(tokenPath, token);
  let settings = { ...structuredClone(defaults), schemaVersion: SETTINGS_SCHEMA_VERSION };
  let configurationExtras = {};
  let observerConfigOwner = "";
  let settingsReadOnly = false;
  let settingsCompatibility = { schemaVersion: SETTINGS_SCHEMA_VERSION, readOnly: false, backup: null, issues: [] };
  if (fs.existsSync(settingsPath)) {
    try {
      const { configurationExtras: extras, _observerConfigOwner, ...saved } = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      observerConfigOwner = typeof _observerConfigOwner === 'string' ? _observerConfigOwner : "";
      configurationExtras = validateConfigurationExtras(extras) || {};
      const migration = migrateSettings(saved);
      settings = migration.settings;
      settingsReadOnly = migration.readOnly;
      settingsCompatibility = { schemaVersion: settings.schemaVersion, readOnly: migration.readOnly, backup: null, issues: migration.issues };
      if (migration.changed && !migration.readOnly) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backup = `settings.backup-${stamp}-${crypto.randomBytes(3).toString('hex')}.json`;
        fs.copyFileSync(settingsPath, path.join(dataDir, backup), fs.constants.COPYFILE_EXCL);
        const temporary = `${settingsPath}.migration.tmp`;
        fs.writeFileSync(temporary, JSON.stringify({ ...settings, ...(extras && { configurationExtras }),
          ...(observerConfigOwner && { _observerConfigOwner: observerConfigOwner }) }, null, 2));
        fs.renameSync(temporary, settingsPath);
        settingsCompatibility.backup = backup;
      }
    } catch (e) {
      settingsReadOnly = true;
      settingsCompatibility = { schemaVersion: SETTINGS_SCHEMA_VERSION, readOnly: true, backup: null, issues: [{ path: '', reason: `无法读取配置文件，已保留原文件并禁止覆盖：${e.message}` }] };
      console.error("无法读取配置文件，原文件已保护为只读模式:", e.message);
    }
  }
  settings = { ...settings, veto: stabilizeVeto(settings) };
  const settingsValidation = createSettingsValidation();
  settingsValidation.remember(settings);
  const getCoachIds = () => new Set(settings.library.players.filter(player => player.isCoach === true).map(player => player.steamId));
  let coachIds = getCoachIds();
  let mode = "live",
    frame = emptyMatch(),
    lastGsi = 0,
    packets = 0,
    tick = 0,
    scenario = "normal";
  const teamResolver = new TeamSideResolver();
  const pauseTracker = createMatchPauseTracker();
  const roundDisplay = createRoundDisplayTracker();
  const bombClock = new BombClock();
  const carrierResolver = new BombCarrierResolver();
  const utilityClock = new UtilityClock();
  const mapSeriesSync = new MapSeriesSync();
  const demoSeriesSync = new MapSeriesSync({ allowCompleted: true });
  const resultsTracker = new MatchResultsTracker();
  const finishedMaps = createFinishedMapStore(dataDir);
  const finishedMapChannel = createFinishedMapChannel();
  let publishedFinishedMapVersion = Symbol('not-published');
  const autoResults = createAutoResultsSwitch(() => settings, () => {
    try { persist({ ...settings, broadcast: { ...settings.broadcast, scene: 'results' } }); }
    catch (error) { console.error('无法自动切换到赛后结算界面:', error.message); }
  }, () => !settingsReadOnly);
  let demoSeries = null;
  let demoFinishedFrame = null;
  let rawGsi = {};
  let liveMatchStarted = false;
  let voiceBots = [], voiceState = {}, voiceGsiPlayers = [];
  function updateVoice(bots = voiceBots) {
    voiceBots = bots;
    const next = voiceActivity(voiceBots, settings);
    if (JSON.stringify(next) !== JSON.stringify(voiceState)) { voiceState = next; publishOutput('voice', next); }
  }
  const replayEvents = new EventEmitter();
  const lanGame = replayOnly ? null : createLanGameLog();
  const programSettings = () => mode === 'demo' ? { ...settings, teams: demoTeams(settings.teams) } : settings;
  function simulationFrame(at) {
    const config = programSettings();
    return scenario === 'results' ? demoResultsFrame(at, config) : demoFrame(at, scenario, config.teams, config.matchRules);
  }
  const readLanGame = () => lanGame?.snapshot(frame, programSettings(), status(), true);
  // 先用当前帧更新道具生命周期，再补齐存活道具的归属与计时，最后统一解析炸弹和队伍阵营。
  const enrich = (next) => {
    utilityClock.push(next, Date.now());
    const tracked = {
      ...next,
      grenades: next.grenades
        .filter((grenade) => utilityClock.liveIds.has(grenade.id))
        .map((grenade) => {
          const identity = utilityClock.identities.get(grenade.id);
          return {
            ...grenade,
            owner: identity?.owner || grenadeOwner(grenade.owner),
            ownerSide: identity?.side || null,
            lifetime: identity?.lifetime ?? grenade.lifetime,
            effecttime: identity?.effecttime ?? grenade.effecttime,
          };
        }),
    };
    return teamResolver.resolve(
      programSettings(),
      bombClock.apply(carrierResolver.apply(tracked)),
    );
  };
  frame = withFinishedMap(enrich(frame));
  const started = Date.now();
  let events = [];
  const app = express();
  const server = http.createServer(app);
  const allowedOrigin = (value) =>
    !value ||
    value === controlOrigin ||
    /^http:\/\/(127\.0\.0\.1|localhost):(3199|5173)$/.test(value) ||
    value === `http://127.0.0.1:${server.address()?.port}`;
  const io = new Server(server, {
    cors: { origin: (origin, cb) => cb(null, allowedOrigin(origin)) },
    allowRequest: (req, cb) => cb(null, allowedOrigin(req.headers.origin)),
  });
  function publishOutput(event, value) {
    if (event === 'match') {
      const snapshot = finishedMapChannel.snapshot();
      if (snapshot.version === value.finishedMapVersion && publishedFinishedMapVersion !== snapshot.version) {
        io.to('control').emit('finished-map', snapshot);
        if (hudOutput.snapshot().enabled) io.to('output').emit('finished-map', snapshot);
        publishedFinishedMapVersion = snapshot.version;
      }
    }
    io.to('control').emit(event, value);
    if (hudOutput.snapshot().enabled) io.to('output').emit(event, value);
  }
  const hudOutput = createHudOutput(dataDir, value => {
    io.emit('hud-output', value);
    if (value.enabled) {
      publishOutputSnapshot(io.to('output'));
    } else { diagnosticSources.clear(); }
  });
  const listenIn = replayOnly ? null : createListenIn({
    asrStorage,
    directory: path.join(dataDir, 'listen-in'),
    identity: () => accountBridge?.snapshot()?.user?.id || 'local',
    settings: () => settings, match: () => frame,
    publish: value => publishOutput('listenin', value),
    canOutput: () => true,
  });
  const chatOwner = () => accountBridge?.snapshot()?.user?.id || 'local';
  const chatLive = () => mode === 'live' && lastGsi > 0 && Date.now() - lastGsi < 6000;
  const waitingChat = [];
  function receiveChat(value, source) {
    if (mode !== 'live' || !chatDisplay) return;
    const event = source === 'log' ? parseChatLine(value, frame.players) : value;
    if (chatLive() && event && chatDisplay.add(event, source)) return;
    if (waitingChat.length >= 64) waitingChat.shift();
    waitingChat.push({ value, source, at: Date.now(), owner: chatOwner() });
  }
  function flushChat() {
    if (!waitingChat.length) return;
    const now = Date.now(), owner = chatOwner();
    for (const entry of waitingChat.splice(0)) {
      if (entry.owner !== owner || entry.at < now - 4000 || mode !== 'live') continue;
      const event = entry.source === 'log' ? parseChatLine(entry.value, frame.players) : entry.value;
      if (!event || !chatDisplay.add(event, entry.source)) waitingChat.push(entry);
    }
  }
  const chatDisplay = replayOnly ? null : createChatDisplay({
    settings: () => settings, match: () => frame,
    identity: chatOwner,
    sources: () => ({ mode, gsi: chatLive(), hlae: closeBroadcastEvents.snapshot().connected, log: chatLog?.status() || 'missing' }),
    canOutput: () => true,
    publish: value => publishOutput('chat-display', value),
  });
  let diagnosticsActive = false, diagnosticGsiAt = null, diagnosticGsiGap = null, diagnosticGsiWork = null;
  const diagnosticSources = new Map();
  function setDiagnosticsActive(active) {
    diagnosticsActive = active;
    diagnosticGsiAt = diagnosticGsiGap = diagnosticGsiWork = null;
    diagnosticSources.clear();
    io.to('output').emit('diagnostics:active', active);
  }
  // 仅汇总仍在上报的来源，优先选有帧率数据的 OBS 采样。
  function readDiagnostics() {
    const now = performance.now();
    const sources = [...diagnosticSources.values()].filter(source => now - source.at <= 1600);
    const source = sources.find(item => item.kind === 'obs' && item.fps !== null)
      || sources.find(item => item.kind === 'obs') || sources.find(item => item.kind === 'browser') || sources[0];
    return {
      live: mode === 'live' && lastGsi > 0 && Date.now() - lastGsi < 6000 && !!source,
      source, sourceCount: sources.length, sequence: packets, gsiGap: diagnosticGsiGap,
      gsiWork: diagnosticGsiWork, gsiAge: diagnosticGsiAt === null ? null : now - diagnosticGsiAt,
    };
  }
  function appendFeed(event) {
    events = [...events, event].slice(-5);
    publishOutput("events", events);
  }
  function showDisconnect({ id, name, team }) {
    const time = Date.now();
    appendFeed({ type: 'disconnect', id: 'disconnect-' + crypto.randomUUID(),
      player: { id, name, team }, time, expiresAt: time + 6500 });
  }
  const disconnects = createDisconnectTracker(showDisconnect);
  function addKill(input, source = 'manual') {
    const event = normalizeKill(input, frame, { mode });
    if (events.some((e) => e.id === event.id)) return event;
    if (mode === 'live') {
      resultPush?.event(event, frame, source);
      realtimePush?.event(event, frame, settings, source);
    }
    lanGame?.exact(event, programSettings());
    appendFeed(event);
    return event;
  }
  const closeBroadcastEvents = receiveBroadcastEvents(server, token, (event) => {
    if (!replayOnly && mode === 'live') {
      if (event.type === 'player_chat') { receiveChat(event, 'hlae'); return; }
      if (event.type === 'player_disconnect') {
        if (!coachIds.has(event.steamId)) disconnects.confirm(event.steamId);
        return;
      }
      // Optional assist data should not discard an otherwise valid kill.
      if (event.assistSteamId && !frame.players.some(player => player.id === event.assistSteamId)) delete event.assistSteamId;
      addKill(event, 'hlae');
    }
  });
  const chatLog = chatDisplay && getChatLogPath ? followChatLog({ getPath: getChatLogPath,
    onLine: line => receiveChat(line, 'log') }) : null;
  const localWrites = createLocalWriteGuard(() => workCopies.snapshot());
  app.use(localWrites.capture);
  app.use('/api/tournaments', express.json({ limit: '12mb' }));
  app.use(express.json({ limit: "2mb" }));
  app.use(localWrites.verify);
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (accountBridge && !["127.0.0.1", "localhost"].includes(req.hostname))
      return res.status(403).json({ error: "无效的本机服务地址" });
    if (req.method !== "GET" && !allowedOrigin(req.headers.origin))
      return res.status(403).json({ error: "仅允许本地控制台操作" });
    if (replayOnly && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.path !== '/gsi' &&
        !['/api/account/logout', '/api/account/start'].includes(req.path))
      return res.status(403).json({ error: "副机读取主机配置并自动同步" });
    next();
  });
  if (accountBridge) accountBridge.mount(app, io);
  else app.get("/api/account", (_req, res) => res.json({ development: true, user: null, cloudConfigured: false }));
  const observerIdentity = () => accountBridge ? accountBridge.snapshot()?.user?.id || 'local' : 'development';
  const canAccessObserver = () => !replayOnly && !!observerResourcesDir && !!observerIdentity();
  const observer = !replayOnly && observerResourcesDir ? attachObserverEngine({
    app, io, server, resourcesDir: observerResourcesDir, rootDir: path.join(dataDir, 'observer'),
    canAccess: canAccessObserver, identity: observerIdentity, token,
    accountIdentity: () => accountBridge?.snapshot()?.user?.id || 'local',
    getConfiguration: () => configurationExtras.observer,
    getConfigurationOwner: () => observerConfigOwner,
    saveConfiguration: (observer, owner) => storeConfigurationExtras({ ...configurationExtras, observer }, owner),
    canWrite: () => !settingsReadOnly,
  }) : null;
  function validateDirectorRadar(input) {
    if (input === null) return null;
    if (!input || !Number.isInteger(input.playerSize) || input.playerSize < 12 || input.playerSize > 42 ||
        !Number.isInteger(input.iconSize) || input.iconSize < 10 || input.iconSize > 40 ||
        typeof input.highlightHeldUtility !== 'boolean' || typeof input.showTrajectories !== 'boolean')
      throw new Error('导播地图设置无效');
    const { playerSize, iconSize, highlightHeldUtility, showTrajectories } = input;
    return { playerSize, iconSize, highlightHeldUtility, showTrajectories };
  }
  const readLanObserver = () => {
    const snapshot = observer?.readPocketStatus();
    if (!snapshot) return { available: false };
    const player = snapshot.mode === 'live' && snapshot.live && status().connected && mode === 'live'
      ? frame.players.find(player => player.id === frame.observed) : null;
    const observed = player ? settings.players?.[player.id]?.name || player.name : null;
    return { available: true, ...snapshot, observed };
  };
  const applyLanObserverSwitch = command => {
    if (!observer) throw Object.assign(new Error("自动导播资源尚未就绪"), { status: 403 });
    observer.applyPocketSwitch(command);
    return readLanObserver();
  };
  app.use((req, res, next) => {
    if (settingsReadOnly && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && /^\/api\/(settings|library|customization|config|data-source|result-push|tournaments)(\/|$)/.test(req.path)) return res.status(409).json({ error: '配置与当前版本不兼容，已设为只读。', code: 'SETTINGS_READ_ONLY' });
    if (req.path === '/api/settings' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && Number(req.body?.schemaVersion || 0) > SETTINGS_SCHEMA_VERSION) return res.status(409).json({ error: '配置文件与当前版本不符，无法导入。', code: 'SETTINGS_VERSION_TOO_NEW' });
    next();
  });
  const status = () => ({
    mode,
    connected: mode === "demo" || (lastGsi > 0 && Date.now() - lastGsi < 6000),
    lastGsi,
    packets,
    clients: io.engine.clientsCount,
    uptime: Math.round((Date.now() - started) / 1000),
    gsiPort: server.address()?.port || port,
    settingsReadOnly,
    settingsSchemaVersion: settingsCompatibility.schemaVersion,
    settingsCompatibility,
  });
  function validateConfigurationExtras(input) {
    if (input === undefined) return undefined;
    if (!input || input.version !== 1 || typeof input !== 'object' || Array.isArray(input))
      throw new Error('无法读取完整配置扩展项');
    const result = { version: 1 };
    if (input.directorRadar !== undefined) result.directorRadar = validateDirectorRadar(input.directorRadar);
    if (input.observer !== undefined) result.observer = validateObserverConfiguration(input.observer);
    if (input.replay !== undefined) result.replay = validateReplaySettings(input.replay);
    if (input.hlae !== undefined) result.hlae = normalizeLaunchOptions(input.hlae);
    if (input.clientBackground !== undefined) result.clientBackground = validateClientBackground(input.clientBackground);
    return result;
  }
  function saveSettingsFile(value, extras, owner = observerConfigOwner) {
    const bytes = JSON.stringify({ ...value, ...(extras.version && { configurationExtras: extras }),
      ...(owner && { _observerConfigOwner: owner }) }, null, 2);
    const temporary = `${settingsPath}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, bytes, { flag: 'wx' });
      fs.renameSync(temporary, settingsPath);
    } finally { fs.rmSync(temporary, { force: true }); }
  }
  function storeConfigurationExtras(value, owner = observerConfigOwner) {
    if (settingsReadOnly) throw new Error('当前配置为只读模式');
    const next = validateConfigurationExtras({ ...value, version: 1 });
    saveSettingsFile(settings, next, owner);
    configurationExtras = next;
    observerConfigOwner = owner;
    try { onConfigurationChanged(); } catch {}
    io.to('control').emit('client-background', configurationExtras.clientBackground ?? null);
  }
  // 先捕获当前布局并落盘，再更新内存和教练名单，供同步事件的订阅方读取。
  function writeSettings(next, extras = configurationExtras, owner = observerConfigOwner) {
    if (settingsReadOnly) throw Object.assign(new Error('当前配置为只读模式，已阻止覆盖原文件。'), { status: 409 });
    next = settingsValidation.capture({ ...next, schemaVersion: SETTINGS_SCHEMA_VERSION }, settings);
    next = settingsValidation.validate(next);
    saveSettingsFile(next, extras, owner);
    settings = settingsValidation.remember(next);
    configurationExtras = extras;
    observerConfigOwner = owner;
    try { onConfigurationChanged(); } catch {}
    io.to('control').emit('client-background', configurationExtras.clientBackground ?? null);
    coachIds = getCoachIds();
    replayEvents.emit('settings');
    updateVoice();
  }
  // 演示比分只更新独立的模拟系列赛。直播比分只在有新对局数据时用于更新 BP。
  function syncSeries(next, { observe = true, scoresPresent = true } = {}) {
    const { mapSeries: previous, ...clean } = next;
    if (!settings.mapScoreSync) return clean;
    if (mode === "demo") {
      demoSeries =
        demoSeriesSync.update(
          { ...settings, veto: demoSeries || settings.veto },
          clean,
        ) || demoSeries;
      return demoSeries ? { ...clean, mapSeries: demoSeries } : clean;
    }
    const baseline = settingsReadOnly ? previous || frame.mapSeries || settings.veto : settings.veto;
    const veto = observe
      ? mapSeriesSync.update({ ...settings, veto: baseline }, scoresPresent ? clean : { ...clean, score: null })
      : null;
    if (veto && !settingsReadOnly) {
      writeSettings({ ...settings, veto });
      io.emit("settings", settings);
    }
    return { ...clean, mapSeries: veto || baseline };
  }
  function withFinishedMap(next) {
    const report = mode === 'demo' ? demoFinishedFrame : finishedMaps.latest;
    return finishedMapChannel.frame(next, report);
  }
  function persist(next, extras, owner) {
    const previousCoaches = coachIds;
    writeSettings({ ...next, veto: stabilizeVeto(next, settings) }, extras, owner);
    autoResults.settingsChanged();
    demoSeries = null;
    demoSeriesSync.reset();
    if (mode === "live" && [...coachIds].some(id => !previousCoaches.has(id))) {
      frame = {
        ...frame,
        players: frame.players.filter(player => !coachIds.has(player.id)),
        observed: coachIds.has(frame.observed) ? "" : frame.observed,
      };
      rawGsi = excludeGsiCoaches(rawGsi, coachIds);
      publishOutput("gsi", rawGsi);
    }
    // A settings edit or workspace import must not apply a cached GSI frame
    // to the newly written BP configuration.
    frame = withFinishedMap(syncSeries(enrich(frame), { observe: false }));
    io.to('control').to('editor').emit('settings', settings);
    io.to('output').emit('settings', programSettings());
    publishOutput("match", frame);
    return settings;
  }
  app.get("/api/health", (_req, res) => res.json(status()));
  app.get("/api/state", (_req, res) =>
    res.json({ settings, match: finishedMapChannel.fullFrame(frame), status: status(), gsi: rawGsi }),
  );
  app.get("/api/settings", (_req, res) => res.json(settings));
  app.get('/api/hud-output', (_req, res) => res.set('Cache-Control', 'no-store').json(hudOutput.snapshot()));
  app.put('/api/hud-output', (req, res, next) => {
    try { res.json(hudOutput.configure(req.body)); } catch (error) { next(error); }
  });
  if (listenIn) {
    app.get('/api/listenin', (_req, res) => res.set('Cache-Control', 'no-store').json(listenIn.state()));
    app.post('/api/listenin', async (req, res, next) => {
      try { res.json(await listenIn.command(req.body || {})); } catch (error) { next(error); }
    });
    app.post('/api/listenin/lease', (req, res, next) => {
      try { res.json(listenIn.claim(req.body)); } catch (error) { next(error); }
    });
    app.get('/api/listenin/audio/:file', (req, res, next) => {
      try { res.set('Cache-Control', 'no-store').type('.wav').sendFile(listenIn.audio(req.params.file), { dotfiles: 'allow' }); } catch (error) { next(error); }
    });
  }
  if (chatDisplay) {
    app.get('/api/chat-display', (_req, res) => res.set('Cache-Control', 'no-store').json(chatDisplay.state()));
    app.post('/api/chat-display', (req, res, next) => {
      try { res.json(chatDisplay.command(req.body)); } catch (error) { next(error); }
    });
  }
  const readDirectorRadar = () => configurationExtras.directorRadar || null;
  function saveDirectorRadar(input) {
    const directorRadar = validateDirectorRadar(input);
    if (!directorRadar) throw new Error('导播地图设置无效');
    storeConfigurationExtras({ ...configurationExtras, directorRadar });
    return directorRadar;
  }
  app.get("/api/director-radar", (_req, res) => res.json({ options: readDirectorRadar() }));
  app.put("/api/director-radar", (req, res) => {
    res.json({ options: saveDirectorRadar(req.body) });
  });
  if (lanGame && !accountBridge) app.get("/api/lan-game-local", (_req, res) =>
    res.json({ ...readLanGame(), radarOptions: readDirectorRadar() }));
  if (!replayOnly && !accountBridge) {
    app.get("/api/lan-observer-local", (_req, res) => res.json(readLanObserver()));
    app.post("/api/lan-observer-local", (req, res, next) => {
      try { res.json(applyLanObserverSwitch(req.body)); }
      catch (error) { next(error); }
    });
  }
  app.get("/api/settings/compatibility", (_req, res) => res.json(settingsCompatibility));
  // Optional exact event provider. GSI health deltas are never used to guess an attacker.
  app.post("/api/events", (req, res) => {
    try {
      res.json(addKill(req.body));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  app.put("/api/library", (req, res) => {
    try {
      const library = validateLibrary(req.body);
      persist(merge(settings, syncRosterBindings(settings, library)));
      res.json(library);
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  app.post("/api/customization/player", (req, res) => {
    try {
      const patch = updatePlayerCustomization(settings, req.body, frame.players);
      // Full document replacement is needed when deleting a legacy override.
      persist({ ...settings, library: patch.library, players: patch.players });
      res.json(settings.library);
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  app.post("/api/library/import-current", (_req, res) => {
    if (mode === "demo")
      return res.status(409).json({
        error:
          "模拟数据不会写入真实选手池。",
      });
    try {
      const result = importPlayers(
        settings.library,
        frame.players,
        settings.players,
      );
      persist({ ...settings, library: result.library });
      res.json(result);
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  app.post("/api/library/apply", (req, res) => {
    try {
      if (!["A", "B"].includes(req.body.slot))
        throw new Error("请选择队伍 A 或 B");
      const patch = applyTeam(settings.library, req.body.id, req.body.slot);
      res.json(persist(merge(settings, patch)));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  app.post("/api/library/bind-roster", (req, res) => {
    try {
      const patch = bindRoster(
        settings,
        req.body.slot,
        req.body.roster,
        `team-${crypto.randomUUID()}`,
      );
      res.json(persist(merge(settings, patch)));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  const uploadDir = path.join(dataDir, "uploads");
  fs.mkdirSync(uploadDir, { recursive: true });
  const tournaments = replayOnly ? null : createTournamentManager({ directory: path.join(dataDir, 'tournaments'), uploadDir,
    getSettings: () => settings, applySettings: persist,
    identity: () => accountBridge?.snapshot()?.user?.id || 'local',
    scope: () => getWorkspaceContext()?.active ? getWorkspaceContext().workspace?.id || '' : '',
    canWrite: () => !settingsReadOnly && !getWorkspaceContext()?.switching && getWorkspaceContext()?.phase !== 'switching',
    matchActive: () => mode === 'live' && liveMatchStarted,
    onLoad: () => {
      resultsTracker.reset(); mapSeriesSync.reset(); demoSeriesSync.reset(); teamResolver.reset(); finishedMaps.resetTracking();
      resultPush?.reset(); realtimePush?.reset(); autoResults.reset(); demoFinishedFrame = null; demoSeries = null;
      disconnects.reset();
      events = []; publishOutput('events', events); rawGsi = {}; lastGsi = 0;
      frame = withFinishedMap(enrich(mode === 'demo' ? simulationFrame(0) : emptyMatch()));
      publishOutput('gsi', rawGsi); publishOutput('match', frame);
    },
  });
  if (tournaments) {
    const tournamentAction = action => async (req, res, next) => { try { res.json(await action(req)); } catch (issue) { next(issue); } };
    app.get('/api/tournaments', (_req,res) => res.set('Cache-Control','no-store').json(tournaments.snapshot()));
    app.post('/api/tournaments/import', tournamentAction(req => tournaments.importDocument(req.body)));
    app.put('/api/tournaments/:id', tournamentAction(req => { if (req.body?.tournament?.id !== req.params.id) throw new Error('锦标赛 ID 不匹配'); return tournaments.save(req.body.tournament, req.body.expectedUpdatedAt, { mode: req.body.mode, originalId: req.body.originalId }); }));
    app.delete('/api/tournaments/:id', tournamentAction(req => tournaments.remove(req.params.id)));
    app.post('/api/tournaments/:id/load', tournamentAction(req => tournaments.load(req.params.id, req.body.matchId, { force: req.body.force === true, reload: req.body.reload === true })));
    app.post('/api/tournaments/unload', tournamentAction(() => tournaments.unload()));
    app.post('/api/tournaments/:id/generate', tournamentAction(req => tournaments.generate(req.params.id, req.body)));
    app.post('/api/tournaments/:id/result', tournamentAction(req => tournaments.manualResult(req.params.id, req.body)));
    app.post('/api/tournaments/:id/map-result', tournamentAction(req => tournaments.recordMap(req.params.id, req.body.matchId, req.body)));
  }
  const dataSource = replayOnly ? null : createDataSource({ directory: path.join(dataDir, 'data-sources'), uploadDir,
    getSettings: () => settings, applySettings: persist,
    matchActive: () => mode === 'live' && liveMatchStarted,
    identity: () => accountBridge?.snapshot()?.user?.id || 'local',
    canWrite: () => !settingsReadOnly && !getWorkspaceContext()?.switching && getWorkspaceContext()?.phase !== 'switching',
    importTournament: (input, options) => tournaments.importDocument(input, { ...options, preserveResults: true }),
    followTournament: (id, matchId) => tournaments.follow(id, matchId),
    beforeMatchApply: matchId => { const current = tournaments.binding(); if (mode === 'live' && liveMatchStarted && current?.matchId && (current.tournamentId || current.matchId !== matchId)) throw new Error('比赛期间禁止切换比赛配置'); },
    onMatchLoaded: (matchId, url) => tournaments.standaloneLoaded(matchId, url),
    scope: () => getWorkspaceContext()?.active ? getWorkspaceContext().workspace?.id || '' : '',
  });
  if (dataSource) {
    app.get('/api/data-source', (_req, res) => res.set('Cache-Control', 'no-store').json(dataSource.snapshot()));
    app.put('/api/data-source', (req, res, next) => { try { res.json(dataSource.configure(req.body)); } catch (error) { next(error); } });
    app.post('/api/data-source/pull', async (_req, res, next) => { try { res.json(await dataSource.pull()); } catch (error) { next(error); } });
    app.post('/api/data-source/avatar', async (req, res, next) => { try { res.json(await dataSource.avatar(req.body || {})); } catch (error) { next(error); } });
  }
  const getPushMatch = () => {
    const loaded = tournaments?.binding();
    if (loaded) return loaded;
    const source = dataSource?.snapshot();
    if (source?.config.sourceType === 'tournament') return { matchId: '', tournamentId: source.config.tournamentId, signature: JSON.stringify(['tournament', source.config.url, source.config.tournamentId]) };
    return { matchId: source?.matchId || source?.config.matchId || '',
      signature: JSON.stringify([source?.config.url || '', source?.config.matchId || '']) };
  };
  const resultPush = replayOnly ? null : createResultPush({ directory: path.join(dataDir, 'result-push'),
    identity: () => accountBridge?.snapshot()?.user?.id || 'local',
    canWrite: () => !settingsReadOnly && !getWorkspaceContext()?.switching && getWorkspaceContext()?.phase !== 'switching',
    getPulledMatch: getPushMatch,
    onReport: (report, binding) => tournaments?.onReport(report, binding),
  });
  if (resultPush) {
    app.get('/api/result-push', (_req, res) => res.set('Cache-Control', 'no-store').json(resultPush.snapshot()));
    app.put('/api/result-push', (req, res, next) => { try { res.json(resultPush.configure(req.body)); } catch (error) { next(error); } });
    app.post('/api/result-push/send', async (req, res, next) => { try { res.json(await resultPush.send(req.body?.reportId)); } catch (error) { next(error); } });
    app.get('/api/result-push/reports/:id', (req, res, next) => {
      try { res.set('Cache-Control', 'no-store').attachment('FluentStudio-MatchResult.json').json(resultPush.report(req.params.id)); }
      catch (error) { next(error); }
    });
  }
  const realtimePush = replayOnly ? null : createRealtimePush({ directory: path.join(dataDir, 'realtime-push'),
    identity: () => accountBridge?.snapshot()?.user?.id || 'local',
    canWrite: () => !settingsReadOnly && !getWorkspaceContext()?.switching && getWorkspaceContext()?.phase !== 'switching',
    getPulledMatch: getPushMatch,
  });
  if (realtimePush) {
    app.get('/api/realtime-push', (_req,res) => res.set('Cache-Control','no-store').json(realtimePush.snapshot()));
    app.put('/api/realtime-push', (req,res,next) => { try { res.json(realtimePush.configure(req.body)); } catch(error) { next(error); } });
    app.post('/api/realtime-push/retry-kills', (_req,res,next) => { try { res.json(realtimePush.retryKills()); } catch(error) { next(error); } });
  }
  const workCopies = createWorkCopyContext({
    onInvalidate: token => io.to('control').emit('work-copy-invalidated', { token }),
    readScope: () => {
      const context = getWorkspaceContext() || {};
      return { ...context, userId: accountBridge ? accountBridge.snapshot()?.user?.id || null : context.userId || 'development',
        workspaceId: context.workspaceId || context.workspace?.id || null };
    },
    readLibrary: () => currentLayoutLibrary(settings),
  });
  const layoutList = () => workCopies.library();
  const layoutItem = id => { const item = layoutList().items.find(item => item.id === id); if (!item) throw new Error('布局不存在'); return item; };
  const storeLayouts = library => { const clean = validateLayoutLibrary(library, validateSettings); persist({ ...settings, layoutLibrary: clean }); return layoutList(); };
  app.get('/api/preflight', (_req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store').json(buildPreflight({ settings, match: frame, status: status(),
        hudEnabled: hudOutput.snapshot().enabled, authorized: true,
        signedIn: !accountBridge || !!accountBridge.snapshot()?.user, events: closeBroadcastEvents.snapshot(),
        observer: observer?.readPreflightStatus(), source: dataSource?.snapshot(), result: resultPush?.snapshot(),
        realtime: realtimePush?.snapshot(), hasAllPlayers: Object.keys(rawGsi.allplayers || {}).length > 0, matchId: getPushMatch().matchId }));
    } catch (error) { next(error); }
  });
  const layoutAction = handler => async (req, res) => { try { if (settingsReadOnly) throw Object.assign(new Error('当前配置为只读，无法修改布局'), { status: 409 }); res.json(await handler(req)); } catch (error) { res.status(error.status || 400).json({ error: error.message, ...(error.code && { code: error.code }) }); } };
  app.get('/api/layouts', (_req, res) => res.set('Cache-Control', 'no-store').json(layoutList()));
  app.post('/api/layouts', layoutAction(req => {
    const library = req.body.expectedWorkCopy ? workCopies.assertCurrent(req.body, undefined, false) : layoutList();
    if (library.workCopy.switching) throw Object.assign(new Error('正在切换工作副本'), { status: 409, code: 'WORK_COPY_SWITCHING' });
    const now = Date.now();
    let configuration = req.body.sourceId ? structuredClone(layoutItem(req.body.sourceId).configuration) : captureLayout(settings);
    if (req.body.recoveryConfiguration) {
      workCopies.assertCurrent(req.body, undefined, false);
      const source = req.body.sourceScope;
      if (!source || source.userId !== library.workCopy.userId || source.workspaceId !== library.workCopy.workspaceId) throw Object.assign(new Error('请返回创建草稿时的账号和工作空间后再次保存。'), { status: 409, code: 'DRAFT_OWNER_CONFLICT' });
      configuration = captureLayout(req.body.recoveryConfiguration);
    }
    const item = { id: 'layout-' + crypto.randomUUID(), name: String(req.body.name || '新布局').trim(), createdAt: now, updatedAt: now, configuration };
    library.items.push(item); return { ...storeLayouts(library), createdId: item.id };
  }));
  app.post('/api/layouts/:id/save', layoutAction(req => {
    const library = workCopies.assertCurrent(req.body, req.params.id), item = library.items.find(item => item.id === req.params.id);
    const previousValues = item.configuration.studio?.values || {};
    item.configuration = merge(item.configuration, req.body.configuration || {});
    if(req.body.configuration?.media?.version===1)item.configuration.media=req.body.configuration.media;
    if (req.body.configuration?.studio && Object.hasOwn(req.body.configuration.studio,'fields')) item.configuration.studio = req.body.configuration.studio;
    if (req.body.configuration?.studio?.values) {
      const submitted = req.body.configuration.studio;
      const values = Object.hasOwn(submitted, 'fields') ? Object.fromEntries(Object.entries(submitted.values).filter(([id, value]) => !Object.is(value, previousValues[id]))) : submitted.values;
      item.configuration = applyStudioValues(item.configuration, values);
    }
    if (req.body.canvas) item.configuration.canvas = req.body.canvas;
    item.updatedAt = Date.now();
    if (req.body.name !== undefined) item.name = String(req.body.name).trim();
    const clean = validateLayoutLibrary(library, validateSettings);
    if (library.activeId === item.id) persist({ ...applyLayoutConfiguration(settings, item.configuration), layoutLibrary: clean });
    else storeLayouts(library);
    return layoutList();
  }));
  app.post('/api/layouts/:id/activate', layoutAction(req => {
    const library = req.body.expectedWorkCopy ? workCopies.assertCurrent(req.body, req.params.id) : layoutList(), item = layoutItem(req.params.id); library.activeId = item.id;
    persist({ ...applyLayoutConfiguration(settings, item.configuration), layoutLibrary: validateLayoutLibrary(library, validateSettings) }); return layoutList();
  }));
  app.delete('/api/layouts/:id', layoutAction(req => {
    const library = req.body?.expectedWorkCopy ? workCopies.assertCurrent(req.body, req.params.id) : layoutList(); if (library.activeId === req.params.id) throw new Error('请先启用另一套布局，再删除当前布局');
    if (!library.items.some(item => item.id === req.params.id)) throw new Error('布局不存在');
    library.items = library.items.filter(item => item.id !== req.params.id); return storeLayouts(library);
  }));
  app.get('/api/layouts/export', async (req, res) => {
    await sendArchive(req, res, async signal => {
      const library = layoutList(), byId = new Map(library.items.map(item => [item.id, item]));
      const expectedWorkCopy = library.workCopy.token;
      workCopies.assertCurrent({ expectedWorkCopy }, undefined, false);
      const requested = typeof req.query.ids === 'string' ? req.query.ids.split(',') : [library.activeId];
      const layouts = [...new Set(requested)].map(id => { const item = byId.get(id); if (!item) throw new Error('布局不存在'); return item; });
      const artifact = await exportLayoutPackage({ layouts, fileOutput: true, signal, readAsset: async reference => {
        if (reference.startsWith('/uploads/')) { const file = path.resolve(uploadDir, reference.slice(9)), root = fs.realpathSync(uploadDir); if (!file.startsWith(path.resolve(uploadDir) + path.sep) || !fs.realpathSync(file).startsWith(root + path.sep) || fs.lstatSync(file).isSymbolicLink()) throw new Error('无效素材路径'); return { filename: file }; }
        const resident = accountBridge?.readLocalAsset(reference); if (resident) return resident;
        for (const base of [distDir, path.resolve('public')]) { const file = path.resolve(base, '.' + reference); if (file.startsWith(path.resolve(base) + path.sep) && fs.existsSync(file) && fs.realpathSync(file).startsWith(fs.realpathSync(base) + path.sep) && !fs.lstatSync(file).isSymbolicLink()) return { filename: file }; }
        return null;
      } });
      try { workCopies.assertCurrent({ expectedWorkCopy }, undefined, false); return artifact; }
      catch (error) { await artifact.dispose(); throw error; }
    }, 'FluentStudio-Layouts.fluentlayout');
  });
  app.post('/api/layouts/import', express.raw({ type: 'application/octet-stream', limit: '256mb' }), layoutAction(async req => {
    localWrites.assert(req);
    return runConfigPackage(async () => {
    localWrites.assert(req);
    const request = archiveRequest(req, req.res);
    try {
    const library = layoutList(), expectedWorkCopy = library.workCopy.token;
    workCopies.assertCurrent({ expectedWorkCopy }, undefined, false);
    if (library.items.length >= 30) throw new Error('最多保存 30 套布局');
    const imported = await importLayoutPackage(req.body, { validateConfiguration: validateSettings, uploadDir, baseSettings: settings, signal: request.signal });
    workCopies.assertCurrent({ expectedWorkCopy }, undefined, false);
    const now = Date.now(), additions = imported.map(item => ({ ...item, id: 'layout-' + crypto.randomUUID(), createdAt: now, updatedAt: now }));
    if (library.items.length + additions.length > 30) throw new Error('布局上限为 30 套。请先删除部分布局。');
    library.items.push(...additions); return { ...storeLayouts(library), importedIds: additions.map(item => item.id) };
    } finally { request.dispose(); }
    });
  }));
  let configPackageQueue = Promise.resolve();
  // 完整包导入和导出串行执行，避免备份或替换素材时另一项任务读到中间状态。
  function runConfigPackage(task) {
    const pending = configPackageQueue.then(() => withConfigurationPackage(task));
    configPackageQueue = pending.catch(() => {});
    return pending;
  }
  app.get('/api/config/export', async (req, res) => {
    await sendArchive(req, res, signal => runConfigPackage(async () => {
        if (settingsReadOnly) throw new Error('当前配置为只读，无法导出完整快照');
        const snapshot = await readCompleteConfiguration();
        const replaySettings = await readReplayPackageSettings?.();
        return exportConfigurationPackage({ settings: snapshot, uploadDir, validateConfiguration: validateCompleteSettings, replaySettings, fileOutput: true, signal });
      }), 'FluentStudio-Configuration.fluentconfig', 'application/octet-stream');
  });
  app.post('/api/config/import', express.raw({ type: 'application/octet-stream', limit: '256mb' }), async (req, res) => {
    try { localWrites.assert(req); } catch (error) { return res.status(error.status || 409).json({ error: error.message, code: error.code }); }
    let finishReplacement = () => {};
    const request = archiveRequest(req, res);
    try {
      if (!Buffer.isBuffer(req.body)) throw new Error('请上传完整配置包');
      const result = await runConfigPackage(() => {
        localWrites.assert(req);
        finishReplacement = workCopies.beginReplacement();
        return importConfigurationPackage(req.body, {
        uploadDir,
        dataDir,
        signal: request.signal,
        readSettings: readCompleteConfiguration,
        applySettings: input => applyCompleteConfiguration(input, { preserveMissing: true, replayFromManifest: true, invalidateDataSource: true }),
        readReplaySettings: readReplayPackageSettings,
        applyReplaySettings: applyReplayPackageSettings,
        validateConfiguration: input => {
          if (Number(input?.schemaVersion || 0) > SETTINGS_SCHEMA_VERSION) throw new Error('配置包版本较新，请先更新软件。');
          const migration = migrateSettings(input);
          if (migration.readOnly) throw new Error('配置包版本较新，请先更新软件。');
          return validateCompleteSettings(migration.settings);
        },
        });
      });
      res.json({ ok: true, backupName: result.backupName });
    } catch (error) { res.status(error.status || 400).json({ error: error.message, ...(error.code && { code: error.code }) }); }
    finally { request.dispose(); finishReplacement(); }
  });
  app.use(
    "/uploads",
    express.static(uploadDir, { immutable: true, maxAge: "1y", setHeaders(res, filename) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (filename.endsWith('.svg')) res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    } }),
  );
  app.post("/api/assets", (req, res) => {
    try {
      const match =
        /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(
          req.body.data || "",
        );
      if (!match) throw new Error("仅支持 PNG、JPEG、WebP 格式");
      const bytes = Buffer.from(match[2], "base64");
      if (bytes.length > 1024 * 1024 || bytes.length < 12)
        throw new Error("图片应小于 1 MB");
      const magic =
        match[1] === "png"
          ? bytes
              .subarray(0, 8)
              .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
          : match[1] === "jpeg"
            ? bytes[0] === 255 && bytes[1] === 216
            : bytes.toString("ascii", 0, 4) === "RIFF" &&
              bytes.toString("ascii", 8, 12) === "WEBP";
      if (!magic) throw new Error("图片文件内容与格式不一致");
      const name =
        crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 24) +
        "." +
        (match[1] === "jpeg" ? "jpg" : match[1]);
      fs.writeFileSync(path.join(uploadDir, name), bytes);
      try { onConfigurationChanged(); } catch {}
      res.json({ path: `/uploads/${name}` });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  app.post("/api/fonts", (req, res) => {
    try {
      const font = decodeFontUpload(req.body.dataUrl);
      fs.writeFileSync(path.join(uploadDir, font.name), font.bytes);
      try { onConfigurationChanged(); } catch {}
      res.json({ path: `/uploads/${font.name}`, family: font.family });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  app.post('/api/audio', async (req,res) => {
    try {
      if (!req.is(['application/octet-stream','audio/*'])) throw new Error('音频上传失败。');
      const uploaded = await storeFileUpload(req, uploadDir, source => inspectAudioFile(source, req.query.name === undefined ? '' : req.query.name));
      localWrites.assert(req);
      try { onConfigurationChanged(); } catch {}
      res.json(uploaded);
    } catch (error) { res.status(error.status || 400).json({ error: error.message, ...(error.code && { code: error.code }) }); }
  });
  app.post('/api/client-background', async (req,res) => {
    try {
      if (settingsReadOnly) throw new Error('当前配置为只读模式');
      if (!req.is(['application/octet-stream','image/*'])) throw new Error('背景图片上传失败。');
      const result = await storeFileUpload(req, uploadDir, inspectImageFile);
      localWrites.assert(req);
      if (req.query.migrate !== '1' || configurationExtras.clientBackground === undefined) storeConfigurationExtras({ ...configurationExtras, clientBackground: result.path });
      res.json({ ...result, path: configurationExtras.clientBackground });
    } catch (error) { res.status(error.status || 400).json({ error: error.message, ...(error.code && { code: error.code }) }); }
  });
  app.delete('/api/client-background', (_req,res) => {
    try { storeConfigurationExtras({ ...configurationExtras, clientBackground: '' }); res.json({ ok:true }); }
    catch (error) { res.status(400).json({ error:error.message }); }
  });
  const mediaLease=createMediaLease();
  app.post('/api/media/lease',(req,res)=>{try{res.json(mediaLease.claim(req.body.clientId,req.body.output));}catch(error){res.status(400).json({error:error.message});}});
  app.post('/api/media/release',(req,res)=>{try{res.json(mediaLease.release(req.body.clientId));}catch(error){res.status(400).json({error:error.message});}});
  app.patch("/api/settings", (req, res) => {
    try {
      const writable = Object.fromEntries(Object.entries(req.body).filter(([key]) => Object.hasOwn(defaults, key)));
      let candidate = merge(settings, writable);
      // Canvas edits are complete documents: reset/delete must remove old overrides.
      if (Object.hasOwn(req.body, "canvas")) candidate.canvas = req.body.canvas;
      if(req.body.media?.version===1)candidate.media=req.body.media;
      if (req.body.studio && Object.hasOwn(req.body.studio, 'fields')) candidate.studio = req.body.studio;
      if (req.body.studio?.values) {
        const submitted = req.body.studio;
        const previousValues = settings.studio?.values || {};
        const values = Object.hasOwn(submitted, 'fields') ? Object.fromEntries(Object.entries(submitted.values).filter(([id, value]) => !Object.is(value, previousValues[id]))) : submitted.values;
        candidate = applyStudioValues(candidate, values);
      }
      res.json(persist(candidate));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  app.post("/api/mode", (req, res) => {
    if (!["live", "demo"].includes(req.body.mode))
      return res.status(400).json({ error: "无效的数据源" });
    mode = req.body.mode;
    io.to('output').emit('settings', programSettings());
    disconnects.reset();
    events = [];
    chatDisplay?.reset();
    waitingChat.length = 0;
    lanGame?.reset();
    publishOutput("events", events);
    tick = 0;
    teamResolver.reset();
    pauseTracker.reset();
    roundDisplay.reset();
    bombClock.reset();
    carrierResolver.reset();
    utilityClock.reset();
    mapSeriesSync.reset();
    demoSeriesSync.reset();
    demoSeries = null;
    resultsTracker.reset();
    finishedMaps.resetTracking();
    resultPush?.reset();
    realtimePush?.reset();
    demoFinishedFrame = null;
    autoResults.reset();
    const next = syncSeries(
      enrich(
        mode === "demo" ? simulationFrame(0) : emptyMatch(),
      ),
    );
    if (mode === 'demo' && isFinishedMap(next)) demoFinishedFrame = snapshotFinishedMap(next, programSettings());
    frame = withFinishedMap(next);
    if (mode === 'demo' && scenario === 'results') autoResults.observe(frame);
    if (mode === "live") lastGsi = 0;
    rawGsi = mode === "demo" ? gsiFromMatch(frame) : {};
    liveMatchStarted = false;
    publishOutput("gsi", rawGsi);
    publishOutput("match", frame);
    io.to('control').to('output').emit("status", status());
    res.json(status());
  });
  app.post("/api/demo", (req, res) => {
    if (
      ![
        "normal",
        "bomb",
        "plant",
        "pause",
        "technical",
        "stress",
        "motion",
        "overtime",
        "round",
        "defuse",
        "results",
        "clutch-layouts",
        "killfeed",
      ].includes(req.body.scenario)
    )
      return res.status(400).json({ error: "无效的场景" });
    if (mode === 'demo' && events.length) {
      events = [];
      publishOutput('events', events);
    }
    scenario = req.body.scenario;
    tick = 0;
    autoResults.reset();
    res.json({ scenario });
  });
  app.get("/api/gsi-config", (_req, res) =>
    res
      .type("text/plain")
      .attachment("gamestate_integration_fluent.cfg")
      .send(gsiConfig(server.address().port, token)),
  );
  // 每帧先更新赛果与系列赛，再把同一份比赛状态交给手机端、播出端和回放订阅方。
  app.post("/gsi", (req, res) => {
    if (req.body.auth?.token !== token)
      return res.status(401).json({ error: "GSI token 无效，请重新导出配置" });
    if (!req.body.provider || typeof req.body.provider !== "object")
      return res.status(400).json({ error: "无效的 GSI 数据" });
    if (mode === "demo") return res.json({ ok: true, ignored: "demo mode" });
    if (tournaments && !tournaments.acceptFrame(req.body)) return res.json({ ok: true, ignored: 'previous fixture gameover' });
    if (req.body.map?.phase === 'live') liveMatchStarted = true;
    else if (['warmup', 'gameover', 'intermission'].includes(req.body.map?.phase)) liveMatchStarted = false;
    const diagnosticStart = diagnosticsActive ? performance.now() : null;
    if (diagnosticStart !== null) {
      diagnosticGsiGap = diagnosticGsiAt === null ? null : diagnosticStart - diagnosticGsiAt;
      diagnosticGsiAt = diagnosticStart;
    }
    voiceGsiPlayers = Object.entries(req.body.allplayers || {}).filter(([id]) => /^7656119\d{10}$/.test(id)).slice(0, 128)
      .map(([id, player]) => ({ steamId: id, name: String(player?.name || '').slice(0, 100), side: player?.team === 'CT' ? 'CT' : player?.team === 'T' ? 'T' : null }));
    const gsi = excludeGsiCoaches(req.body, coachIds);
    const next = enrich(pauseTracker.resolve(normalizeGsi(gsi), gsi));
    if (!replayOnly) disconnects.observe(next, req.body.allplayers, coachIds);
    if (observer && canAccessObserver()) {
      try { observer.ingestGsi(gsi, next.phase); }
      catch (error) { if (packets % 100 === 0) console.error('AI 导播未能读取本次 GSI', error.message); }
    }
    const results = resultsTracker.update(next, settings, next.receivedAt, gsi);
    const scoresPresent = hasMapScores(req.body.map);
    const current = syncSeries({ ...next, winStreak: resultsTracker.winStreak(settings), ...(results && { results }) }, { scoresPresent, observe: !replayOnly });
    if (!replayOnly) resultPush?.observe(current, settings, gsi);
    if (!replayOnly) finishedMaps.observe(current, settings);
    const roundDisplayScore = roundDisplay.update(settings, current, req.body.map, scoresPresent);
    frame = withFinishedMap(roundDisplayScore ? { ...current, roundDisplayScore } : current);
    lanGame?.update(frame, settings, gsi.map?.round_wins, frame.receivedAt, gsi.allplayers);
    if (!replayOnly) autoResults.observe(frame);
    rawGsi = publicGsi(gsi);
    realtimePush?.observe(frame, settings, gsi);
    publishOutput("gsi", rawGsi);
    lastGsi = Date.now();
    flushChat();
    packets++;
    publishOutput("match", frame);
    replayEvents.emit('frame', frame);
    if (diagnosticStart !== null) diagnosticGsiWork = performance.now() - diagnosticStart;
    res.json({ ok: true });
  });
  app.use(express.static(distDir));
  app.get(["/", "/overlay", "/preview", "/observer-hud"], (_req, res) =>
    fs.existsSync(path.join(distDir, "index.html"))
      ? res.sendFile(path.join(distDir, "index.html"))
      : res.status(503).send("请先运行 npm run build，或使用 npm run dev"),
  );
  app.use((err, _req, res, _next) => {
    res.status(err.status || 400).json({ error: err.message, ...(err.code && { code: err.code }) });
  });
  io.on("connection", (socket) => {
    const scope = socket.handshake.auth?.scope;
    socket.emit('hud-output', hudOutput.snapshot());
    if (scope === 'hud-state') return;
    socket.join(scope === 'editor' ? 'editor' : scope === 'control' ? 'control' : 'output');
    if (scope === 'control') socket.emit('client-background', configurationExtras.clientBackground ?? null);
    socket.emit("settings", scope === 'control' || scope === 'editor' ? settings : programSettings());
    if (scope === 'editor') return; // The iframe owns one coherent match/status/GSI simulation clock.
    if (scope !== 'control') {
      socket.emit('diagnostics:active', diagnosticsActive);
      socket.on('diagnostics:sample', sample => {
        if (!diagnosticsActive || mode !== 'live') return;
        const now = performance.now();
        if (now - (diagnosticSources.get(socket.id)?.at ?? -Infinity) < 150) return;
        if (!sample || !['obs', 'browser', 'native'].includes(sample.kind)) return;
        const metric = (value, max) => Number.isFinite(value) && value >= 0 && value <= max ? Math.round(value * 10) / 10 : null;
        diagnosticSources.set(socket.id, {
          at: now, kind: sample.kind, fps: metric(sample.fps, 240), drawMs: metric(sample.drawMs, 10000),
          rafGap: metric(sample.rafGap, 10000), rafFps: metric(sample.rafFps, 240),
        });
      });
      socket.on('disconnect', () => diagnosticSources.delete(socket.id));
    }
    if (scope === 'control' || hudOutput.snapshot().enabled) publishOutputSnapshot(socket);
    socket.emit("status", status());
  });
  function publishOutputSnapshot(socket) {
    socket.emit('finished-map', finishedMapChannel.snapshot());
    socket.emit('match', frame);
    socket.emit('gsi', rawGsi);
    socket.emit('events', events);
    socket.emit('status', status());
    socket.emit('voice', voiceState);
    socket.emit('listenin', listenIn?.program?.() || null);
    socket.emit('chat-display', chatDisplay?.program?.() || null);
  }
  const demoTimer = setInterval(() => {
    if (mode === "demo") {
      tick++;
      const dropped = scenario === 'killfeed' && tick % killfeedCycle === demoDisconnect.tick
        ? frame.players.find(p => p.id === demoDisconnect.playerId) : undefined;
      const simulated = syncSeries(enrich(simulationFrame(tick)));
      if (isFinishedMap(simulated)) demoFinishedFrame = snapshotFinishedMap(simulated, programSettings());
      frame = withFinishedMap(simulated);
      lanGame?.update(frame, programSettings());
      autoResults.observe(frame);
      rawGsi = gsiFromMatch(frame);
      publishOutput("gsi", rawGsi);
      publishOutput("match", frame);
      if (scenario === 'killfeed') {
        const play = killfeedPlays.find(item => item.tick === tick % killfeedCycle);
        if (play) addKill({ ...play, id: `demo-kill-${tick}` });
        if (dropped) showDisconnect(dropped);
      }
      if (scenario === "motion" && tick % 300 === 50)
        addKill({
          id: `demo-${Math.floor(tick / 300)}`,
          attackerSteamId: "demo-1",
          victimSteamId: "demo-2",
          weapon: "awp",
          headshot: true,
        });
    }
  }, 100);
  const healthTimer = setInterval(() => {
    io.to('control').emit('status', status());
    if (hudOutput.snapshot().enabled) io.to('output').emit('status', status());
    const alive = events.filter((e) => e.expiresAt > Date.now());
    if (alive.length !== events.length) {
      events = alive;
      publishOutput("events", events);
    }
  }, 1000);
  try {
    await listenLoopback(server, port);
  } catch (e) {
    clearInterval(demoTimer);
    clearInterval(healthTimer);
    dataSource?.close();
    tournaments?.close();
    resultPush?.close();
    realtimePush?.close();
    observer?.close();
    throw e;
  }
  return {
    port: server.address().port,
    server,
    io,
    canAccessObserver,
    getObserverAssets: () => {
      if (!observer || !canAccessObserver()) return null;
      const gameAssets = path.join(observerResourcesDir, 'hlae');
      const script = fs.readFileSync(path.join(gameAssets, 'fluent_observer_hlae.mjs'), 'utf8');
      const endpoint = `ws://127.0.0.1:${server.address().port}/observer-hlae?token=${observerHlaeToken(token, observerIdentity())}`;
      if (!script.includes('__FLUENT_OBSERVER_WS_URL__')) throw new Error('AI 导播脚本缺少本机连接配置');
      return {
        script: script.replace('__FLUENT_OBSERVER_WS_URL__', JSON.stringify(endpoint)),
        cfg: fs.readFileSync(path.join(gameAssets, 'fluent_campath_recorder.cfg')),
      };
    },
    ...(replayOnly ? {} : {
      getDirectorState: () => directorSnapshot(settings, { outputActive: true, readOnly: settingsReadOnly }),
      applyDirectorCommand: command => persist(merge(settings, directorPatch(settings, command))),
      readLanGame,
      readDirectorRadar, saveDirectorRadar,
      readLanObserver, applyLanObserverSwitch,
      readLanMap: async reference => {
        if (/^\/uploads\/[a-f0-9]{24,64}\.(png|jpe?g|webp|svg)$/i.test(reference)) {
          try { return await fs.promises.readFile(path.join(uploadDir, path.basename(reference))); }
          catch (error) { if (error.code === 'ENOENT') return null; throw error; }
        }
        if (accountBridge) return accountBridge.readLocalAsset(reference);
        try { return await fs.promises.readFile(path.join(distDir, reference)); }
        catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      },
    }),
    setDiagnosticsActive,
    readDiagnostics,
    replayEvents,
    applyReplaySettings: input => {
      if (!replayOnly) throw new Error('仅副机可应用回放配置');
      const current = migrateSettings(merge(defaults, input)).settings;
      validateSettings(current);
      settings = current;
      coachIds = getCoachIds();
      frame = enrich(frame);
      io.emit('settings', settings);
      publishOutput('match', frame);
    },
    setReplayAuthorized: active => accountBridge?.setReplayPair?.(active),
    getSettings: () => settings,
    readConfigurationDiagnostics: () => settingsValidation.diagnostics(),
    setVoiceBots: updateVoice,
    listenIn,
    chatDisplay,
    dataSource,
    tournaments,
    resultPush,
    realtimePush,
    hudOutput,
    getVoicePlayers: () => mode === 'live' && lastGsi > 0 && Date.now() - lastGsi < 15000 ? voiceGsiPlayers : [],
    readCompleteConfiguration,
    applyCompleteConfiguration,
    invalidateWorkCopy: () => workCopies.invalidate(),
    beginWorkCopyReplacement: () => workCopies.beginReplacement(),
    getDefaultCompleteConfiguration: () => ({ ...structuredClone(defaults), schemaVersion: SETTINGS_SCHEMA_VERSION,
      configurationExtras: { version: 1, observer: null, hlae: '', replay: { gotvDelay: 5, pre: 3, post: 2, retentionRounds: 2 } } }),
    readHlaeOptions: () => configurationExtras.hlae,
    saveHlaeOptions: hlae => storeConfigurationExtras({ ...configurationExtras, hlae }),
    getDefaultUserConfiguration: () => ({ ...structuredClone(defaults), schemaVersion: SETTINGS_SCHEMA_VERSION }),
    importUserConfiguration,
    getGsiConfig: () => gsiConfig(server.address().port, token),
    hasRecentLiveInput: () => mode === 'live' && lastGsi > 0 && Date.now() - lastGsi < 30000,
    close: async () => {
      try {
        closeBroadcastEvents();
        observer?.close();
        autoResults.reset();
        clearInterval(demoTimer);
        clearInterval(healthTimer);
        listenIn?.close();
        chatLog?.close();
        waitingChat.length = 0;
        chatDisplay?.close();
        dataSource?.close();
        tournaments?.close();
        resultPush?.close();
        realtimePush?.close();
      } finally {
        try { await accountBridge?.close(); }
        finally { await new Promise((resolve) => io.close(resolve)); }
      }
    },
  };

  function importUserConfiguration(input) {
    const finishReplacement = workCopies.beginReplacement();
    try {
    const { configurationExtras: _extras, ...main } = input;
    const migration = migrateSettings(main);
    if (migration.readOnly) throw Object.assign(new Error('配置包版本较新，请先更新软件。'), { status: 409 });
    validateSettings(migration.settings);
    dataSource?.suspend();
    resultPush?.suspend();
    realtimePush?.suspend();
    const imported = persist(migration.settings);
    dataSource?.invalidate();
    try { onAssetsRestored(); } catch {}
    mapSeriesSync.reset({ requireLive: frame.phase !== "waiting" });
    roundDisplay.reset();
    return imported;
    } finally { finishReplacement(); }
  }

  function validateCompleteSettings(input) {
    const { configurationExtras: extras, ...main } = input;
    const complete = validateConfigurationExtras(extras);
    return { ...validateSettings(main), ...(complete && { configurationExtras: complete }) };
  }

  // 快照需要合并正在使用的导播、回放和 HLAE 设置，其中部分数据可能仍来自旧版存储。
  async function readCompleteConfiguration() {
    if (settingsReadOnly) throw new Error('当前配置为只读模式，无法读取完整快照');
    const ai = observer ? observer.readConfiguration() : configurationExtras.observer;
    const replay = await readReplayPackageSettings?.();
    const hlae = configurationExtras.hlae ?? await readLegacyHlaeOptions?.();
    const { observer: ignoredObserver, ...otherExtras } = configurationExtras;
    const extras = { ...otherExtras, version: 1, ...(replay && { replay }), ...(hlae !== undefined && { hlae }),
      ...(ai !== undefined && { observer: ai }) };
    return { ...settings, configurationExtras: extras };
  }

  // 兼容缺少扩展字段的旧配置包，并保留本机显示器选择。先应用回放设置，主配置应用失败时恢复旧回放设置。
  async function applyCompleteConfiguration(input, { preserveMissing = false, replayFromManifest = false, invalidateDataSource = false } = {}) {
    const finishReplacement = workCopies.beginReplacement();
    try {
    if (settingsReadOnly) throw new Error('当前配置为只读模式');
    const { configurationExtras: incoming, ...main } = input;
    const migration = migrateSettings(main);
    if (migration.readOnly) throw new Error('配置包版本较新，请先更新软件。');
    validateSettings(migration.settings);
    const received = validateConfigurationExtras(incoming);
    const previousReplay = await readReplayPackageSettings?.();
    const existingHlae = configurationExtras.hlae ?? (preserveMissing ? await readLegacyHlaeOptions?.() : undefined);
    const extras = preserveMissing
      ? { ...configurationExtras, ...(previousReplay && { replay: previousReplay }),
          ...(existingHlae !== undefined && { hlae: existingHlae }), ...received, version: 1 }
      : received || { version: 1, observer: null, hlae: '' };
    if (!preserveMissing) {
      extras.observer ??= null;
      extras.hlae ??= '';
      extras.directorRadar ??= null;
      extras.clientBackground ??= '';
    }
    if (replayFromManifest && !received?.replay && previousReplay) extras.replay = previousReplay;
    const nextReplay = extras.replay || (!preserveMissing && previousReplay ? { gotvDelay: 5, pre: 3, post: 2, retentionRounds: 2 } : undefined);
    if (migration.settings.output && settings.output) migration.settings.output.displayId = settings.output.displayId;
    let replayChanged = false;
    try {
      if (applyReplayPackageSettings && previousReplay && nextReplay &&
          Object.keys(nextReplay).some(key => previousReplay[key] !== nextReplay[key])) {
        await applyReplayPackageSettings(nextReplay);
        replayChanged = true;
      }
      const persisted = persist(migration.settings, extras, accountBridge?.snapshot()?.user?.id || observerIdentity() || "");
      if (invalidateDataSource) dataSource?.invalidate();
      try { onAssetsRestored(); } catch {}
      mapSeriesSync.reset({ requireLive: frame.phase !== 'waiting' });
      roundDisplay.reset();
      return persisted;
    } catch (error) {
      if (replayChanged) await applyReplayPackageSettings(previousReplay);
      throw error;
    }
    } finally { finishReplacement(); }
  }
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const instance = await startServer({
    port: Number(process.env.FLUENT_PORT || 3199),
    observerResourcesDir: path.resolve('observer-assets'),
  });
  console.log(`Fluent Observer http://127.0.0.1:${instance.port}`);
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, async () => {
      await instance.close();
      process.exit(0);
    });
}
// love u,thank u.
