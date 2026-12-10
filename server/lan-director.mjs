import { stockProgramScenes } from "../shared/program-scenes.mjs";

export const directorLayers = ["scoreboard", "rosters", "radar", "focus", "series", "announcement", "killfeed"];

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

export function directorSnapshot(settings, { outputActive, readOnly }) {
  const { visible, broadcast, sponsors, announcement } = settings;
  return {
    outputActive,
    readOnly,
    visible: Object.fromEntries(directorLayers.map(layer => [layer, visible[layer] === true])),
    scenes: [...stockProgramScenes, ...broadcast.customScenes].map(({ id, name }) => ({ id, name })),
    scene: broadcast.scene,
    autoResults: broadcast.autoResults,
    sponsors: {
      enabled: sponsors.enabled,
      interval: sponsors.interval,
      names: sponsors.items.length ? sponsors.items.map(({ name }) => name) : broadcast.sponsorLogo ? ["合作伙伴"] : [],
    },
    announcement: { title: announcement.title, subtitle: announcement.subtitle, visible: announcement.visible },
  };
}

// 返回供设置合并的局部补丁。发布公告同时打开公告图层，保存草稿只更新文案。
export function directorPatch(settings, command) {
  const { action, layer, id, enabled, interval, title, subtitle } = command ?? {};
  switch (action) {
    case "visibility":
      if (!directorLayers.includes(layer) || typeof enabled !== "boolean") invalid("图层设置无效");
      return { visible: { [layer]: enabled } };
    case "scene":
      if (![...stockProgramScenes, ...settings.broadcast.customScenes].some(scene => scene.id === id)) invalid("播出场景不存在");
      return { broadcast: { scene: id } };
    case "auto-results":
      if (typeof enabled !== "boolean") invalid("自动切换设置无效");
      return { broadcast: { autoResults: enabled } };
    case "sponsors":
      if (typeof enabled !== "boolean") invalid("赞助商显示设置无效");
      return { sponsors: { enabled } };
    case "sponsor-interval":
      if (!Number.isFinite(interval) || interval < 3 || interval > 120) invalid("轮播间隔应在 3 至 120 秒之间");
      return { sponsors: { interval } };
    case "announcement-save":
    case "announcement-publish": {
      if (typeof title !== "string" || title.length > 120 || typeof subtitle !== "string" || subtitle.length > 160)
        invalid("公告标题或副标题超过长度限制");
      if (action === "announcement-save") return { announcement: { title, subtitle } };
      if (!title.trim() && !subtitle.trim()) invalid("请先填写公告内容");
      return { announcement: { title, subtitle, visible: true }, visible: { announcement: true } };
    }
    case "announcement-hide":
      return { announcement: { visible: false } };
    default:
      invalid("未知导播操作");
  }
}
