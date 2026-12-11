import { EventEmitter } from "node:events";
import { createHash, timingSafeEqual } from "node:crypto";
import { WebSocketServer } from "ws";

export function observerHlaeToken(token, identity) {
  return createHash('sha256').update(JSON.stringify(['fluent-observer-hlae-v1', token, identity])).digest('hex');
}

const epochCommands = new Set(['set_chain_hint', 'spec_player', 'play_cinematic', 'update_cinematic_params', 'stop_cinematic']);

export class HlaeBridge extends EventEmitter {
  constructor({
    server, token, canAccess, identity,
    onTelemetry,
    onGameEvent,
    onSavePreset,
    onCinematicEnded,
    onRecorderMenuAction,
    onManualSpecPress,
  }) {
    super();
    this.server = server;
    this.token = token;
    this.canAccess = canAccess;
    this.identity = identity;
    this.onTelemetry = onTelemetry;
    this.onGameEvent = onGameEvent;
    this.onSavePreset = onSavePreset;
    this.onCinematicEnded = onCinematicEnded;
    this.onRecorderMenuAction = onRecorderMenuAction;
    this.onManualSpecPress = onManualSpecPress;
    this.clients = new Set();
    this.observerSlots = null;
    this.waypoints = [
      { x: -1780, y: 1120, z: 220, rX: 18, rY: 72, rZ: 0, fov: 96 },
      { x: -1620, y: 1460, z: 165, rX: 14, rY: 85, rZ: 0, fov: 88 },
      { x: -1490, y: 1850, z: 140, rX: 12, rY: 110, rZ: 0, fov: 82 },
    ];
    this.state = {
      connected: false,
      clientInfo: null,
      lastMessageAt: 0,
      lastTelemetryAt: 0,
      cinematicActive: false,
      cinematicIsManual: false,
      cinematicClipId: null,
      hasQueuedNext: false,
      autoObserve: false,
      autoCinematic: false,
      manualSuppressEnabled: false,
      manualSuppressMs: 1000,
      manualSuppressUntil: 0,
      manualSuppressSlot: 0,
      cinematicTakeoverUntil: 0,
      recordingMode: false,
      pathRecActive: false,
      lastView: null,
      lastNotice: null,
      lastObservedSteamId: null,
      lastObservedSlot: null,
      lastSpecSentAt: 0,
      recorderMenu: {
        menuOpen: true,
        selectedRow: 0,
        targetZoneId: "",
        lockTargetAfterSave: true,
        autoClearAfterSave: true,
        durationSec: 5.5,
        lookAtMode: "blend",
        cameraWeight: 50,
        triggerType: "zone_entry",
        stopOnPlayerExit: false,
      },
    };
    this.wss = null;
  }

  // 连接建立和断开时同步镜头状态。手动选人会推进连接的镜头序号，供后续命令识别先后顺序。
  start() {
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024, perMessageDeflate: false });
    this.upgrade = (request, socket, head) => {
      if (!request.url?.startsWith('/observer-hlae')) return;
      let endpoint;
      try { endpoint = new URL(request.url, 'http://127.0.0.1'); }
      catch { socket.destroy(); return; }
      const account = this.identity();
      const provided = Buffer.from(endpoint.searchParams.get('token') || '');
      const expected = Buffer.from(observerHlaeToken(this.token, account));
      if (endpoint.pathname !== '/observer-hlae' || request.socket.remoteAddress !== '127.0.0.1' ||
          request.headers.origin || !account || !this.canAccess() || this.clients.size >= 1 ||
          provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(request, socket, head, ws => this.wss.emit('connection', ws, account));
    };
    this.server.on('upgrade', this.upgrade);
    this.wss.on("connection", (ws, account) => {
      ws.on('error', () => {});
      ws.observerAccount = account;
      ws.cameraEpoch = 0;
      this.clients.add(ws);
      if (this.observerSlots && Date.now() - this.observerSlots.at < 5000)
        this.send("observer_slots", this.observerSlots.slots);
      this.state.connected = true;
      this.state.lastMessageAt = Date.now();
      this.emit("status", this.getStatus());

      let allowance = 240;
      let rateStarted = Date.now();
      ws.on("message", (raw, binary) => {
        if (!this.canAccess() || this.identity() !== account) return ws.close(1008);
        const now = Date.now();
        if (now - rateStarted >= 1000) { rateStarted = now; allowance = 240; }
        if (binary || --allowance < 0) return;
        this.state.lastMessageAt = Date.now();
        try {
          const msg = JSON.parse(raw.toString("utf-8"));
          if (msg?.type === 'hello') {
            if (Number.isSafeInteger(msg.data?.cameraEpoch) && msg.data.cameraEpoch >= 0) ws.cameraEpoch = msg.data.cameraEpoch;
            const remaining = Math.min(this.state.manualSuppressMs, Number(msg.data?.manualSuppressUntilMs) - now);
            const slot = msg.data?.manualSuppressSlot;
            if (this.state.manualSuppressEnabled && remaining > 0 && Number.isInteger(slot) && slot >= 0 && slot <= 10) {
              this.state.manualSuppressUntil = now + remaining;
              this.state.manualSuppressSlot = slot;
            }
          } else if (msg?.type === 'manual_spec_press') {
            const epoch = msg.data?.cameraEpoch;
            if (!Number.isSafeInteger(epoch) || epoch <= ws.cameraEpoch) return;
            ws.cameraEpoch = epoch;
          }
          this.handleIncoming(msg);
        } catch (err) {
          this.emit("log", `HLAE parse error: ${err.message}`);
        }
      });

      ws.on("close", () => {
        this.clients.delete(ws);
        if (this.clients.size === 0) {
          this.state.connected = false;
          this.state.cinematicActive = false;
          this.state.cinematicIsManual = false;
          this.state.cinematicClipId = null;
          this.state.hasQueuedNext = false;
          this.state.recordingMode = false;
          this.state.pathRecActive = false;
          this.state.manualSuppressUntil = 0;
          this.state.manualSuppressSlot = 0;
          this.state.cinematicTakeoverUntil = 0;
        }
        this.emit("status", this.getStatus());
      });
    });
    this.wss.on("error", (err) => {
      this.emit("log", `HLAE WS error: ${err.message}`);
    });
  }

  disconnectClients() {
    for (const socket of this.clients) socket.close(1008);
  }

  close() {
    this.server.off('upgrade', this.upgrade);
    for (const socket of this.clients) socket.terminate();
    this.wss.close();
  }

  // 遥测只更新有上报的字段。轨迹结束但等待下一段时，先保留播放状态交给导播决策。
  handleIncoming(msg) {
    switch (msg.type) {
      case "hello":
        this.state.clientInfo = msg.data || { client: "hlae" };
        this.state.lastObservedSteamId = null;
        this.state.hasQueuedNext = false;
        this.emit("hello", this.state.clientInfo);
        this.emit("status", this.getStatus());
        break;
      case "telemetry":
        this.state.lastTelemetryAt = Date.now();
        if (msg.data?.cinematicActive !== undefined) {
          this.state.cinematicActive = Boolean(msg.data.cinematicActive);
          if (!this.state.cinematicActive) {
            this.state.cinematicIsManual = false;
            this.state.cinematicClipId = null;
          } else {
            if (msg.data?.isManual !== undefined) {
              this.state.cinematicIsManual = Boolean(msg.data.isManual);
            }
            if (msg.data?.clipId !== undefined) {
              this.state.cinematicClipId = msg.data.clipId || null;
            }
          }
        }
        if (msg.data?.recordingMode !== undefined) {
          this.state.recordingMode = Boolean(msg.data.recordingMode);
        }
        if (msg.data?.pathRecActive !== undefined) {
          this.state.pathRecActive = Boolean(msg.data.pathRecActive);
        }
        if (msg.data?.view) {
          this.state.lastView = msg.data.view;
        }
        this.onTelemetry?.(msg.data);
        break;
      case "recorder_state": {
        const d = msg.data || {};
        let statusChanged = false;
        if (d.recordingMode !== undefined && Boolean(d.recordingMode) !== this.state.recordingMode) {
          this.state.recordingMode = Boolean(d.recordingMode);
          statusChanged = true;
        }
        if (d.pathRecActive !== undefined && Boolean(d.pathRecActive) !== this.state.pathRecActive) {
          this.state.pathRecActive = Boolean(d.pathRecActive);
          statusChanged = true;
        }
        if (d.view) {
          this.state.lastView = d.view;
        }
        if (d.message) {
          this.pushNotice({
            action: d.action || "recorder_event",
            message: d.message,
            key: d.key || "",
            tone: d.tone || "info",
            at: d.at || Date.now(),
          });
        } else if (statusChanged) {
          this.emit("status", this.getStatus());
        }
        break;
      }
      case "game_event":
        this.onGameEvent?.(msg.data);
        break;
      case "waypoints_updated":
        if (Array.isArray(msg.data)) {
          this.waypoints = msg.data;
          this.emit("waypoints", this.waypoints);
        }
        break;
      case "cinematic_started":
        this.state.cinematicActive = true;
        this.state.cinematicClipId = msg.data?.clipId || this.state.cinematicClipId || "custom";
        this.state.cinematicIsManual =
          msg.data?.isManual !== undefined
            ? Boolean(msg.data.isManual)
            : this.state.cinematicClipId === "in_game_preview";
        this.emit("status", this.getStatus());
        break;
      case "cinematic_finished":
        this.state.cinematicActive = Boolean(msg.data?.waitingForChain);
        if (!this.state.cinematicActive) {
          this.state.cinematicIsManual = false;
          this.state.cinematicClipId = null;
        }
        this.emit("status", this.getStatus());
        this.onCinematicEnded?.(msg.data);
        break;
      case "save_preset_request":
        if (msg.data?.waypoints?.length >= 2) {
          this.waypoints = msg.data.waypoints;
          this.onSavePreset?.(msg.data);
        }
        break;
      case "recorder_menu_action":
        this.onRecorderMenuAction?.(msg.data || {});
        break;
      case "manual_spec_press": {
        const d = msg.data || {};
        const slot = Number(d.slot);
        if (!Number.isInteger(slot) || slot < 0 || slot > 10 || this.state.recordingMode) return;
        const takeOverCinematic = slot > 0 && (this.state.autoCinematic ||
          (this.state.cinematicActive && !this.state.cinematicIsManual));
        if (!this.state.manualSuppressEnabled && !takeOverCinematic) break;
        this.state.lastObservedSteamId = null;
        const until = Date.now() + this.state.manualSuppressMs;
        if (this.state.manualSuppressEnabled) {
          this.state.manualSuppressUntil = until;
          this.state.manualSuppressSlot = slot;
        }
        if (takeOverCinematic) this.state.cinematicTakeoverUntil = until;
        this.onManualSpecPress?.(d);
        break;
      }
    }
  }

  send(type, data) {
    let sent = false;
    for (const ws of this.clients) {
      const setting = type === 'set_director_mode' && !data.autoObserve && !data.autoCinematic && !data.manualSuppressEnabled;
      const stop = type === 'stop_cinematic' && data.returnToPov === false;
      if (ws.readyState === 1 && (setting || stop || (this.canAccess() && this.identity() === ws.observerAccount))) {
        ws.send(JSON.stringify({ type, data, ...(epochCommands.has(type) && { cameraEpoch: ws.cameraEpoch }) }));
        sent = true;
      }
    }
    return sent;
  }

  updateObserverSlots(players, now = Date.now()) {
    const slots = Array(10).fill(null);
    for (const [id, player] of Object.entries(players || {})) {
      const slot = player?.observer_slot;
      if (/^7656119\d{10}$/.test(id) && (player?.team === "CT" || player?.team === "T") &&
          Number.isInteger(slot) && slot >= 0 && slot < 10) slots[slot] = id;
    }
    const previous = this.observerSlots;
    if (previous && now - previous.at < 1500 && slots.every((id, i) => previous.slots[i] === id)) return;
    this.observerSlots = { at: now, slots };
    this.send("observer_slots", slots);
  }

  specPlayer(observed) {
    if (!observed || !observed.steamid) return false;
    if (observed.alive === false) return false;
    const now = Date.now();
    if (this.state.manualSuppressEnabled && now < (this.state.manualSuppressUntil || 0)) {
      return false;
    }
    // Deduplicate by steamid + 1000ms minimum spacing to prevent any oscillation
    if (this.state.lastObservedSteamId === observed.steamid) return false;
    const isUrgentSwitch =
      observed.reason === "POST_DEATH_SWITCH" ||
      observed.reason === "TARGET_ELIMINATED" ||
      observed.reason === "INITIAL_LOCK" ||
      observed.reason === "UTILITY_BREAK_LIVE_FIGHT" ||
      observed.reason === "POST_COMBAT_BREAK_LIVE_FIGHT" ||
      observed.reason === "DUEL_ASYMMETRIC_FLIP";
    if (!isUrgentSwitch && now - this.state.lastSpecSentAt < 1000) return false;

    this.state.lastObservedSteamId = observed.steamid;
    this.state.lastObservedSlot = observed.slot;
    this.state.lastSpecSentAt = now;
    return this.send("spec_player", {
      steamid: observed.steamid,
      slot: observed.slot,
      name: observed.name,
    });
  }

  setWaypoints(waypoints) {
    this.waypoints = waypoints;
    this.send("set_waypoints", waypoints);
    this.emit("waypoints", this.waypoints);
    return this.waypoints;
  }

  captureWaypointFromGame(fov) {
    return this.send("capture_waypoint", { fov });
  }

  // 手动试飞可独立于自动运镜开关。仅在 HLAE 命令已发出时标记本地为播放中。
  playCinematic(payload) {
    const isManual = Boolean(payload.isManual);
    if (!isManual && (!this.state.autoCinematic || this.isAutomaticCinematicSuppressed())) return false;
    if (Array.isArray(payload.waypoints) && payload.waypoints.length >= 2) {
      this.waypoints = payload.waypoints;
    }
    const clipId = payload.clipId || "custom";
    const msgData = {
      clipId,
      name: payload.name || "Cinematic",
      waypoints: payload.waypoints || this.waypoints,
      camera: payload.camera || {},
      targetSteamIds: payload.targetSteamIds || [],
      triggerCenter: payload.triggerCenter || null,
      holdAtEndUntilStop: Boolean(payload.holdAtEndUntilStop),
      useWallClock: Boolean(payload.useWallClock),
      isManual,
    };
    if (typeof payload.returnToPov === "boolean") {
      msgData.returnToPov = payload.returnToPov;
    }
    const sent = this.send("play_cinematic", msgData);
    if (sent) {
      this.state.cinematicActive = true;
      this.state.cinematicIsManual = isManual;
      this.state.cinematicClipId = clipId;
    }
    return sent;
  }

  updateCinematicParams(cameraPatch) {
    return this.send("update_cinematic_params", cameraPatch);
  }

  setAutoObserve(enabled) {
    this.state.autoObserve = Boolean(enabled);
    return this.send("set_auto_observe", { enabled: this.state.autoObserve });
  }

  setDirectorMode({ autoObserve, autoCinematic, manualSuppressEnabled }) {
    this.state.autoObserve = Boolean(autoObserve);
    this.state.autoCinematic = Boolean(autoCinematic);
    if (manualSuppressEnabled !== undefined) {
      this.state.manualSuppressEnabled = Boolean(manualSuppressEnabled);
      if (!this.state.manualSuppressEnabled) {
        this.state.manualSuppressUntil = 0;
        this.state.manualSuppressSlot = 0;
      }
    }
    return this.send("set_director_mode", {
      autoObserve: this.state.autoObserve,
      autoCinematic: this.state.autoCinematic,
      manualSuppressEnabled: this.state.manualSuppressEnabled,
      manualSuppressMs: this.state.manualSuppressMs,
      configMode: !this.state.autoObserve && !this.state.autoCinematic,
    });
  }

  isManuallySuppressed(now = Date.now()) {
    return this.state.manualSuppressEnabled && now < this.state.manualSuppressUntil;
  }

  isAutomaticCinematicSuppressed(now = Date.now()) {
    return this.isManuallySuppressed(now) || now < this.state.cinematicTakeoverUntil;
  }

  syncRecorderPrefs() {
    const menu = this.state.recorderMenu || {};
    return this.send("set_recorder_prefs", {
      durationSec: Number(menu.durationSec ?? 5.5),
      lookAtMode: menu.lookAtMode || "blend",
    });
  }

  setRecordingMode(enabled) {
    this.state.recordingMode = Boolean(enabled);
    if (!this.state.recordingMode) {
      this.state.pathRecActive = false;
    }
    const sent = this.send("set_recording_mode", { enabled: this.state.recordingMode });
    this.emit("status", this.getStatus());
    return sent;
  }

  pushNotice({ action = "info", message = "", key = "", tone = "info", at = Date.now() }) {
    if (!message) return null;
    const notice = { action, message, key, tone, at };
    this.state.lastNotice = notice;
    this.emit("notice", notice);
    this.emit("status", this.getStatus());
    return notice;
  }

  setChainHint(hasQueuedNext) {
    const next = Boolean(hasQueuedNext);
    if (this.state.hasQueuedNext === next) return false;
    this.state.hasQueuedNext = next;
    return this.send("set_chain_hint", { hasQueuedNext: next });
  }

  // 交回指定选手时同步切人去重状态，避免下一次导播评估重复发送相同目标。
  stopCinematic(nextTarget = null, options = {}) {
    this.state.cinematicActive = false;
    this.state.cinematicIsManual = false;
    this.state.cinematicClipId = null;
    this.state.hasQueuedNext = false;
    if (nextTarget?.steamid) {
      this.state.lastObservedSteamId = nextTarget.steamid;
      this.state.lastObservedSlot = nextTarget.slot;
      this.state.lastSpecSentAt = Date.now();
    }
    const payload = { nextTarget };
    if (typeof options?.returnToPov === "boolean") {
      payload.returnToPov = options.returnToPov;
    }
    return this.send("stop_cinematic", payload);
  }

  getStatus() {
    return {
      ...this.state,
      recorderMenu: { ...(this.state.recorderMenu || {}) },
      port: this.server.address()?.port,
      wsUrl: `ws://127.0.0.1:${this.server.address()?.port}/observer-hlae`,
      clientsCount: this.clients.size,
      waypoints: this.waypoints,
    };
  }
}
