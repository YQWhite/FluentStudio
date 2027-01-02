import { canvasCssAssetReferences } from "./canvas-node-css.mjs";

export const preflightLabels = {
  pass: "已通过",
  warn: "需确认",
  fail: "需处理",
  skip: "未使用",
};
export function summarizePreflight(items) {
  const counts = { pass: 0, warn: 0, fail: 0, skip: 0 };
  for (const item of items) counts[item.status]++;
  return {
    ...counts,
    status: counts.fail ? "fail" : counts.warn ? "warn" : "pass",
  };
}

// Only return local resources used by this configuration, never pool archives or credentials.
export function collectPreflightAssets(settings, match) {
  const assets = new Map();
  const add = (value, target = "canvas") => {
    if (
      typeof value !== "string" ||
      value.length > 2000 ||
      !/^\/(assets|uploads)\/[\w./% -]+\.(png|jpe?g|webp|gif|avif|bmp|svg|ico|ttf|otf|woff2?|wav|mp3|ogg|flac|m4a)$/i.test(
        value,
      )
    )
      return;
    try {
      if (
        decodeURIComponent(value)
          .split(/[\\/]/)
          .some((part) => part === ".." || part === ".")
      )
        return;
    } catch {
      return;
    }
    const extension = value.split(".").at(-1).toLowerCase();
    assets.set(value, {
      path: value,
      kind: /^(ttf|otf|woff2?)$/.test(extension)
        ? "font"
        : /^(wav|mp3|ogg|flac|m4a)$/.test(extension)
          ? "audio"
          : "image",
      target,
    });
  };
  const walk = (value, target, depth = 0) => {
    if (depth > 30) return;
    if (typeof value === "string") {
      add(value, target);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((child) => walk(child, target, depth + 1));
      return;
    }
    if (value && typeof value === "object")
      for (const [key, child] of Object.entries(value)) {
        if (key === "css" && typeof child === "string") {
          try {
            canvasCssAssetReferences(child).forEach((ref) => add(ref, target));
          } catch {}
        } else walk(child, target, depth + 1);
      }
  };
  walk(settings.teams, "match");
  walk(settings.broadcast, "overview");
  if (settings.sponsors?.enabled) walk(settings.sponsors.items, "match");
  if (settings.media?.enabled) {
    if (settings.media.pause.enabled) walk(settings.media.pause, "overview");
    if (settings.media.roundWin.enabled)
      walk(settings.media.roundWin, "overview");
    walk(settings.media.rules, "overview");
  }
  if (
    (settings.visible?.rosters !== false &&
      !(
        settings.focus?.hideDefaultAvatar &&
        settings.focus?.hideRosterDefaultAvatars
      )) ||
    (settings.focus?.showAvatar !== false && !settings.focus?.hideDefaultAvatar)
  ) {
    add(
      settings.focus?.defaultAvatarCT || "/assets/logos/player_CT_default.png",
      "overview",
    );
    add(
      settings.focus?.defaultAvatarT || "/assets/logos/player_T_default.png",
      "overview",
    );
  }
  const ids = new Set([
    ...(match.players || []).map((player) => player.id),
    ...["A", "B"].flatMap((slot) => settings.teams[slot].roster || []),
  ]);
  for (const id of ids) {
    const profile = settings.library.players.find(
      (player) => player.steamId === id,
    );
    add(settings.players[id]?.avatar || profile?.avatar, "customize");
    if (settings.focus?.showPortrait !== false)
      add(profile?.portrait, "customize");
  }
  walk(settings.canvas, "canvas");
  for (const field of settings.studio?.fields || [])
    if (field.type === "image")
      add(settings.studio.values[field.id] ?? field.defaultValue, "canvas");
  return [...assets.values()];
}

export function buildPreflight({
  settings,
  match,
  status,
  hudEnabled,
  authorized = true,
  signedIn = true,
  events = {},
  observer,
  source,
  result,
  realtime,
  hasAllPlayers = false,
  matchId = "",
  now = Date.now(),
}) {
  const items = [];
  const add = (id, title, state, detail, target = "setup") =>
    items.push({ id, title, status: state, detail, target });
  const live =
    status.mode === "live" &&
    status.lastGsi > 0 &&
    now >= status.lastGsi &&
    now - status.lastGsi < 6000;
  add("local", "本地服务", "pass", "本地服务已连接。");
  add(
    "configuration",
    "配置兼容性",
    status.settingsReadOnly ? "fail" : "pass",
    status.settingsReadOnly
      ? "配置只读，请检查版本或配置文件。"
      : "配置可正常读取。",
  );
  add(
    "mode",
    "数据来源",
    status.mode === "live" ? "pass" : "fail",
    status.mode === "live"
      ? "使用实时GSI数据。"
      : "正在使用模拟数据，开播前请切换为实时GSI。",
    "overview",
  );
  add(
    "gsi",
    "GSI连接",
    live ? "pass" : "fail",
    live
      ? "最近6秒内已收到GSI数据。"
      : "未收到最新GSI数据，请进入观战并检查GSI配置。",
  );
  add(
    "players",
    "选手数据",
    live && hasAllPlayers && match.players.length ? "pass" : "warn",
    live && hasAllPlayers && match.players.length
      ? "已收到选手列表。"
      : "选手数据不完整，请进入OB/GOTV观战。",
  );
  add(
    "hud",
    "HUD 输出",
    hudEnabled ? "pass" : "warn",
    hudEnabled
      ? "已开启HUD输出。"
      : "HUD输出已关闭；仅使用自动导播时可忽略。",
    "overview",
  );
  add(
    "scene",
    "播出场景",
    settings.broadcast.scene === "game" ? "pass" : "warn",
    settings.broadcast.scene === "game"
      ? "当前场景：比赛HUD。"
      : "当前不是比赛HUD，开赛前请切换场景。",
    "overview",
  );
  add(
    "match",
    "比赛ID",
    matchId ? "pass" : "warn",
    matchId
      ? `比赛ID：${matchId}`
      : "未加载比赛ID，仅影响网站推送。",
    "tournament",
  );
  const eventRequired =
    !!settings.visible.killfeed || !!realtime?.config.kills.enabled;
  add(
    "events",
    "击杀事件",
    events.connected ? "pass" : eventRequired ? "fail" : "skip",
    events.connected
      ? "事件通道已连接。"
      : eventRequired
        ? "事件通道未连接，请检查HLAE与广播配置。"
        : "未启用击杀相关功能。",
  );
  const auto = observer?.enabled;
  add(
    "observer",
    "自动导播",
    auto ? (observer.connected ? "pass" : "fail") : "skip",
    auto
      ? observer.connected
        ? "自动导播已开启，HLAE已连接。"
        : "自动导播已开启，HLAE未连接。"
      : "未开启自动导播或运镜。",
    "observer",
  );
  add(
    "source",
    "比赛配置拉取",
    !source?.config.enabled
      ? "skip"
      : source.phase === "error"
        ? "warn"
        : source.lastSuccess
          ? "pass"
          : "warn",
    !source?.config.enabled
      ? "未开启自动拉取，已加载的配置仍可使用。"
      : source.phase === "error"
        ? "拉取失败，请在软件设置中查看错误。"
        : source.lastSuccess
          ? "已有拉取成功记录，本次检查未访问网站。"
          : "暂无成功记录，请手动拉取并核对比赛。",
  );
  for (const [id, title, enabled, url, effectiveId, failed, delivered] of [
    [
      "result",
      "完赛数据推送",
      result?.config.enabled,
      result?.config.url,
      result?.effectiveMatchId,
      !!result?.captureError ||
        result?.reports?.some(
          (report) =>
            report.matchId === result.effectiveMatchId &&
            report.phase === "error",
        ),
      result?.reports?.some(
        (report) =>
          report.matchId === result.effectiveMatchId && report.phase === "sent",
      ),
    ],
    [
      "gsi-push",
      "实时 GSI 推送",
      realtime?.config.gsi.enabled,
      realtime?.config.gsi.url,
      realtime?.effectiveMatchId,
      !!realtime?.captureError || realtime?.gsi.phase === "error",
      realtime?.gsi.phase === "sent",
    ],
    [
      "kill-push",
      "击杀数据推送",
      realtime?.config.kills.enabled,
      realtime?.config.kills.url,
      realtime?.effectiveMatchId,
      !!realtime?.captureError ||
        realtime?.kills.phase === "error" ||
        realtime?.kills.failed > 0,
      realtime?.kills.phase === "sent",
    ],
  ]) {
    const mismatch = !!matchId && !!effectiveId && matchId !== effectiveId;
    const state = !enabled
      ? "skip"
      : !url || !effectiveId || mismatch
        ? "fail"
        : failed || !delivered
          ? "warn"
          : "pass";
    const detail = !enabled
      ? "未开启推送。"
      : !url || !effectiveId
        ? "缺少推送地址或比赛ID。"
        : mismatch
          ? "推送比赛ID与当前比赛不一致，请核对。"
          : failed
            ? "采集或推送失败，请在软件设置中查看错误。"
            : delivered
              ? "当前比赛已有推送成功记录。"
              : "推送配置完整，暂无成功记录。";
    add(id, title, state, detail);
  }
  return {
    checkedAt: now,
    items,
    assets: collectPreflightAssets(settings, match),
    summary: summarizePreflight(items),
  };
}

export function desktopPreflight({
  available,
  scan,
  replay,
  scope = {},
  errors = {},
}) {
  const items = [];
  const add = (id, title, status, detail, target = "setup") =>
    items.push({ id, title, status, detail, target });
  add(
    "installation",
    "CS2 广播配置",
    !available ? "warn" : scan?.status === "installed" ? "pass" : "warn",
    !available
      ? "请在客户端检查游戏目录与广播配置。"
      : scan?.status === "installed"
        ? "GSI与广播配置已安装。"
        : "未确认游戏配置，请在软件设置中扫描并安装。",
  );
  const useReplay = !!scope.replay || !!replay?.enabled || !!replay?.paired;
  const useObs = !!scope.obs || useReplay;
  add(
    "obs",
    "OBS WebSocket 控制",
    !useObs
      ? "skip"
      : !available || errors.replay
        ? "warn"
        : replay?.obsConnected
          ? "pass"
          : "fail",
    !useObs
      ? "未使用OBS控制，不影响浏览器源捕获。"
      : !available || errors.replay
        ? "无法读取OBS状态，请在客户端的击杀回放页检查。"
        : replay?.obsConnected
          ? "OBS WebSocket已连接。"
          : "OBS WebSocket未连接，请检查OBS与回放设置。",
    "replay",
  );
  const compatibility = replay?.network?.compatibility;
  const ready =
    replay?.paired &&
    replay?.synchronized &&
    replay?.obsReady &&
    replay?.peerReady;
  const failed =
    compatibility?.compatible === false ||
    replay?.obsRestartRequired ||
    !!replay?.error ||
    !ready;
  add(
    "replay",
    "回放连接",
    !useReplay
      ? "skip"
      : !available || errors.replay
        ? "warn"
        : failed
          ? "fail"
          : compatibility?.compatible === null
            ? "warn"
            : "pass",
    !useReplay
      ? "未使用击杀回放。"
      : !available || errors.replay
        ? "无法读取回放状态，请在客户端检查。"
        : compatibility?.compatible === false
          ? "主副机不兼容，请按回放页提示更新。"
          : replay?.obsRestartRequired
            ? "OBS组件已安装，请重启OBS。"
            : !ready || replay?.error
              ? "回放未就绪，请检查配对、配置同步、OBS与副机录制。"
              : compatibility?.compatible === null
                ? "回放已就绪，等待兼容性检查。"
                : "配对、配置同步、OBS与副机均已就绪。",
    "replay",
  );
  return items;
}
