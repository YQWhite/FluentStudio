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
  add("local", "本地服务", "pass", "已读取本机服务状态。");
  add(
    "account",
    "账户与 UI 授权",
    authorized ? "pass" : "fail",
    authorized
      ? "当前可以输出节目画面。"
      : signedIn
        ? "UI 尚未启用或授权不可用，请检查顶部账户状态。"
        : "请先登录账号，再手动启用 UI。",
    "account",
  );
  add(
    "configuration",
    "配置兼容性",
    status.settingsReadOnly ? "fail" : "pass",
    status.settingsReadOnly
      ? "当前配置受只读保护，请到软件设置检查版本或配置问题。"
      : "当前配置可以正常读取。",
  );
  add(
    "mode",
    "实战数据模式",
    status.mode === "live" ? "pass" : "fail",
    status.mode === "live"
      ? "当前使用实时 GSI。"
      : "当前使用模拟数据，开播前请切换到实时数据。",
    "overview",
  );
  add(
    "gsi",
    "游戏 GSI 连接",
    live ? "pass" : "fail",
    live
      ? "最近 6 秒内已收到真实游戏数据。"
      : "未收到新鲜的真实 GSI，请启动游戏、进入观战并检查 GSI 配置。",
  );
  add(
    "players",
    "观战选手数据",
    live && hasAllPlayers && match.players.length ? "pass" : "warn",
    live && hasAllPlayers && match.players.length
      ? "已收到观战选手列表。"
      : "尚未收到完整选手列表，请进入 OB / GOTV 观战。",
  );
  add(
    "hud",
    "HUD 输出",
    hudEnabled ? "pass" : "warn",
    hudEnabled
      ? "HUD 输出开关已开启。"
      : "HUD 输出已关闭；若本场只使用自动导播，可以保留此设置。",
    "overview",
  );
  add(
    "scene",
    "当前播出场景",
    settings.broadcast.scene === "game" ? "pass" : "warn",
    settings.broadcast.scene === "game"
      ? "当前为比赛 HUD 场景。"
      : "当前为其他播出场景，请在开赛时切换到比赛 HUD。",
    "overview",
  );
  add(
    "match",
    "当前比赛标识",
    matchId ? "pass" : "warn",
    matchId
      ? `当前比赛 ID：${matchId}`
      : "尚未加载比赛 ID；仅本地播出可继续，网站推送需要有效的比赛 ID。",
    "tournament",
  );
  const eventRequired =
    !!settings.visible.killfeed || !!realtime?.config.kills.enabled;
  add(
    "events",
    "游戏击杀事件连接",
    events.connected ? "pass" : eventRequired ? "fail" : "skip",
    events.connected
      ? "游戏事件通道已连接，等待击杀属于正常状态。"
      : eventRequired
        ? "已启用击杀相关功能，但游戏事件通道未连接；请检查 HLAE 与广播配置。"
        : "未启用需要击杀事件的功能。",
  );
  const auto = observer?.enabled;
  add(
    "observer",
    "自动导播连接",
    auto ? (observer.connected ? "pass" : "fail") : "skip",
    auto
      ? observer.connected
        ? "自动导播已开启，HLAE 已连接。"
        : "自动导播已开启，但 HLAE 未连接。"
      : "自动导播与自动运镜未开启。",
    "observer",
  );
  add(
    "source",
    "网站比赛配置拉取",
    !source?.config.enabled
      ? "skip"
      : source.phase === "error"
        ? "warn"
        : source.lastSuccess
          ? "pass"
          : "warn",
    !source?.config.enabled
      ? "未开启自动拉取；已手动加载的数据可继续使用。"
      : source.phase === "error"
        ? "最近一次拉取失败，请到软件设置查看错误；本次检查不会主动拉取。"
        : source.lastSuccess
          ? "已有成功拉取记录；本次检查未访问网站接口。"
          : "尚无成功拉取记录，请先手动拉取并核对比赛。",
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
      ? "此项推送未开启。"
      : !url || !effectiveId
        ? "已开启推送，但地址或比赛 ID 缺失。"
        : mismatch
          ? "推送比赛 ID 与当前已加载比赛不同，请核对，避免数据串场。"
          : failed
            ? "存在采集或投递失败记录，请到软件设置查看并处理。"
            : delivered
              ? "当前比赛已有成功投递记录；本次检查未发送测试数据。"
              : "配置已就绪，尚无可确认的成功投递记录；本次检查未发送测试数据。";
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
      ? "请在桌面客户端检查游戏安装目录与广播配置。"
      : scan?.status === "installed"
        ? "已找到安装完成的 GSI 与广播配置。"
        : "游戏配置尚未确认，请到软件设置重新扫描并安装配置。",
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
      ? "本场未要求 OBS WebSocket 控制；浏览器源捕获不依赖此连接。"
      : !available || errors.replay
        ? "无法读取 OBS 状态，请在桌面客户端的击杀回放页检查。"
        : replay?.obsConnected
          ? "本机 OBS WebSocket 已连接。"
          : "本机 OBS WebSocket 未连接，请检查 OBS 与击杀回放设置。",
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
    "击杀回放链路",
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
      ? "本场未使用击杀回放。"
      : !available || errors.replay
        ? "无法确认回放链路，请在桌面客户端检查。"
        : compatibility?.compatible === false
          ? "服务器判定两端不兼容，请按回放页提示更新。"
          : replay?.obsRestartRequired
            ? "OBS 组件安装后需要重启 OBS。"
            : !ready || replay?.error
              ? "回放链路尚未就绪，请检查配对、配置同步、OBS 与副机录制状态。"
              : compatibility?.compatible === null
                ? "回放链路已就绪，服务器兼容性确认仍在等待。"
                : "配对、配置同步、本机 OBS 与副机均已就绪。",
    "replay",
  );
  return items;
}
