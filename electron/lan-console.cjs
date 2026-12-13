const { createLanConsole } = require("../server/lan-console.cjs");
const { directorPatch, directorSnapshot } = require("../server/lan-director.mjs");

const replayIntentRetention = 10 * 60_000;
const replayIntentLimit = 2048;
const replayOperationError = "回放操作未完成，请在桌面检查回放状态";

function createDesktopLanConsole({ uiDir, readUi, getService, localBackend, getAccount, getReplay, getUpdatePhase }) {
  let starting, stopping;
  const replayIntents = new Map();
  async function localRequest(route, options) {
    const response = await fetch(localBackend + route, { ...options, signal: AbortSignal.timeout(3000) });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error || "桌面服务暂不可用"), { status: response.status });
    return result;
  }

  function readReplay() {
    return replaySnapshot(getReplay()?.state());
  }

  function replaySnapshot(state) {
    if (!state) return null;
    const { paired, configured, synchronized, syncedAt, obsConnected, gsiConnected, recording, peerReady,
      obsReady, busy, playing, waiting, latestRecordedRound, transport, clips, config } = state;
    return {
      paired, configured, synchronized, syncedAt, obsConnected, gsiConnected, recording, peerReady,
      obsReady, busy, playing, waiting, latestRecordedRound, transport,
      clips: clips.map(({ id, player, round, time, confirmed, milliseconds, count }) => ({
        id, player, round, time, confirmed, milliseconds, count,
      })),
      error: state.error ? "回放服务报告异常，请在桌面检查详情" : "",
      host: "", ndiName: "",
      config: { ...config, ndiName: "" },
    };
  }

  function replayPayload({ action, id, rate }) {
    switch (action) {
      case "play-last-round":
      case "stop":
        return {};
      case "play":
        if (typeof id !== "string" || !id || id.length > 128)
          throw Object.assign(new Error("回放片段已不可用"), { status: 400 });
        return { id };
      case "speed":
        if (!Number.isFinite(rate) || rate < 0.25 || rate > 2)
          throw Object.assign(new Error("回放速度无效"), { status: 400 });
        return { rate };
      default:
        throw Object.assign(new Error("未知回放操作"), { status: 400 });
    }
  }

  function startReplayOperation(action, payload, deferred) {
    const controller = getReplay();
    if (!controller) throw new Error("本地回放服务尚未启动");
    if (action !== "stop" && getUpdatePhase() === "installing")
      throw new Error("软件正在安装更新，请在重启后操作");

    const state = controller.state();
    if (!state.configured) throw new Error("请在桌面登录并完成启动授权");
    const isStop = action === "stop";
    const isPlay = action === "play" || action === "play-last-round";
    const activeStart = starting?.controller === controller ? starting : undefined;
    const activeStop = stopping?.controller === controller ? stopping : undefined;
    if (isStop) {
      if (activeStop) return activeStop;
      if (!state.playing && !activeStart) return { status: "succeeded", finishedAt: Date.now() };
      if (activeStart) activeStart.cancelled = true;
    } else if (isPlay) {
      if (action === "play" && !state.clips.some(clip => clip.id === payload.id))
        throw Object.assign(new Error("回放片段已不可用"), { status: 400 });
      if (state.busy || state.playing || activeStart || activeStop)
        throw new Error("请等待当前回放操作完成");
      if (!state.paired || !state.obsReady || !state.peerReady ||
          (action === "play-last-round" && !state.latestRecordedRound))
        throw new Error("请先配置 OBS，并等待副机录好可播放的片段");
    }

    const { promise: done, resolve } = Promise.withResolvers();
    const operation = { controller, status: "pending", done };
    if (isPlay) starting = operation;
    if (isStop) stopping = operation;
    async function run() {
      try {
        if (operation.cancelled) {
          operation.status = "cancelled";
          return;
        }
        if (getReplay() !== controller || (action !== "stop" && getUpdatePhase() === "installing"))
          throw new Error(replayOperationError);
        const beforeStop = isStop ? controller.state() : undefined;
        // An accepted stop can also cancel a start that has yet to reach the controller.
        if (!beforeStop || beforeStop.playing) {
          const previousError = beforeStop?.error;
          const result = await controller.invoke(action, payload);
          if (isStop && (result?.playing || (result?.error && result.error !== previousError)))
            throw new Error(replayOperationError);
        }
        operation.status = operation.cancelled ? "cancelled" : "succeeded";
      } catch {
        operation.status = operation.cancelled ? "cancelled" : "failed";
        if (!operation.cancelled) operation.error = replayOperationError;
      } finally {
        operation.finishedAt = Date.now();
        if (starting === operation) starting = undefined;
        if (stopping === operation) stopping = undefined;
        resolve();
      }
    }
    // Let HTTP send the receipt before starting peer preparation or OBS work.
    if (deferred) setImmediate(run);
    else void run();
    return operation;
  }

  // 携带意图编号的请求可重试或轮询。同编号同操作返回原回执，避免重复启动回放。
  async function invokeReplay(command) {
    const { action, intentId } = command ?? {};
    if (intentId === undefined && action !== "intent-status") {
      const operation = startReplayOperation(action, replayPayload(command ?? {}), false);
      if (action === "speed") {
        await operation.done;
        if (operation.status === "failed") throw new Error(operation.error);
      }
      return readReplay();
    }
    if (typeof intentId !== "string" || !/^[a-f0-9]{32}$/.test(intentId))
      throw Object.assign(new Error("回放请求编号无效"), { status: 400 });

    const existing = replayIntents.get(intentId);
    if (action === "intent-status") return receipt(existing?.operation);
    const payload = replayPayload(command);
    const signature = JSON.stringify([action, payload]);
    if (existing) {
      if (existing.signature !== signature)
        throw Object.assign(new Error("回放请求编号已用于其他操作"), { status: 409 });
      return receipt(existing.operation);
    }

    const cutoff = Date.now() - replayIntentRetention;
    for (const [key, { operation }] of replayIntents) {
      if (operation.finishedAt < cutoff) replayIntents.delete(key);
    }
    if (replayIntents.size >= replayIntentLimit)
      throw Object.assign(new Error("回放请求过多，请稍后再试"), { status: 429 });
    let operation;
    try {
      operation = startReplayOperation(action, payload, true);
    } catch (issue) {
      operation = { status: "failed", error: issue.message, finishedAt: Date.now() };
    }
    replayIntents.set(intentId, { signature, operation });
    return receipt(operation);

    function receipt(operation) {
      return { intentId, status: operation?.status ?? "unknown", error: operation?.error };
    }
  }

  async function readGameAsset(reference) {
    const service = getService();
    if (service?.readLanMap) return service.readLanMap(reference);
    if (!localBackend) return null;
    const response = await fetch(localBackend + reference, { signal: AbortSignal.timeout(3000) });
    return response.ok ? Buffer.from(await response.arrayBuffer()) : null;
  }
  return createLanConsole({
    uiDir,
    readUi,
    owner: () => {
      const account = getAccount();
      return account ? account.snapshot().user?.id : "local";
    },
    async readDirector() {
      const service = getService();
      if (service?.getDirectorState) return service.getDirectorState();
      // The development host owns the loopback backend during npm run dev.
      if (!localBackend) throw new Error("桌面服务暂不可用");
      const { settings, status } = await localRequest("/api/state");
      return directorSnapshot(settings, { outputActive: true, readOnly: status.settingsReadOnly });
    },
    async writeDirector(command) {
      const service = getService();
      if (service?.applyDirectorCommand) {
        service.applyDirectorCommand(command);
        return;
      }
      if (!localBackend) throw new Error("桌面服务暂不可用");
      const settings = await localRequest("/api/settings");
      const patch = directorPatch(settings, command);
      await localRequest("/api/settings", {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
      });
    },
    readReplay,
    async readListenIn() {
      const service = getService();
      if (service?.listenIn) return service.listenIn.state();
      if (!localBackend) throw new Error("桌面服务暂不可用");
      return localRequest("/api/listenin");
    },
    async writeListenIn(command) {
      const service = getService();
      if (service?.listenIn) return service.listenIn.command(command);
      if (!localBackend) throw new Error("桌面服务暂不可用");
      return localRequest("/api/listenin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command) });
    },
    async readChatDisplay() {
      const service = getService();
      if (service?.chatDisplay) return service.chatDisplay.state();
      if (!localBackend) throw new Error('桌面服务暂不可用');
      return localRequest('/api/chat-display');
    },
    async writeChatDisplay(command) {
      const service = getService();
      if (service?.chatDisplay) return service.chatDisplay.command(command);
      if (!localBackend) throw new Error('桌面服务暂不可用');
      return localRequest('/api/chat-display', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) });
    },
    async readListenAudio(file) {
      const service = getService();
      if (service?.listenIn) return service.listenIn.audio(file);
      if (localBackend && /^[a-f0-9-]{36}\.wav$/.test(file)) {
        const response = await fetch(localBackend + '/api/listenin/audio/' + file, { signal: AbortSignal.timeout(5000) });
        if (response.ok) return Buffer.from(await response.arrayBuffer());
      }
      return null;
    },
    invokeReplay,
    async readGame() {
      const service = getService();
      if (service?.readLanGame) return { ...service.readLanGame(), radarOptions: service.readDirectorRadar?.() || null };
      if (localBackend) return localRequest("/api/lan-game-local");
      throw new Error("比赛数据服务暂不可用");
    },
    async writeRadar(options) {
      const service = getService();
      if (service?.saveDirectorRadar) return service.saveDirectorRadar(options);
      if (localBackend) return (await localRequest("/api/director-radar", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(options),
      })).options;
      throw new Error("导播地图设置暂不可用");
    },
    async readObserver() {
      const service = getService();
      if (service?.readLanObserver) return service.readLanObserver();
      if (localBackend) return localRequest("/api/lan-observer-local");
      throw new Error("AI 导播服务暂不可用");
    },
    async writeObserver(command) {
      const service = getService();
      if (service?.applyLanObserverSwitch) return service.applyLanObserverSwitch(command);
      if (localBackend) return localRequest("/api/lan-observer-local", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command),
      });
      throw new Error("AI 导播服务暂不可用");
    },
    readGameAsset,
    readGameMap: name => readGameAsset(`/assets/logos/radars/${name}/radar.png`),
  });
}

module.exports = { createDesktopLanConsole };
