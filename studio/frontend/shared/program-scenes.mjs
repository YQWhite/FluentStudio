export const stockProgramScenes = Object.freeze([
  { id: 'game', name: '比赛 HUD' },
  { id: 'veto', name: '地图 BP 展示' },
  { id: 'results', name: '赛后结算' },
  { id: 'lineup', name: '阵容介绍' },
  { id: 'break', name: '比赛待机' },
]);

export const programTransitionDefaults = Object.freeze({ style: 'stinger', durationMs: 1200, color: '#10171d', accent: '#c1f0c8', logo: '' });
export const isCustomProgramScene = (id) => typeof id === 'string' && /^scene_[a-z0-9-]{1,48}$/.test(id);

export function validateProgramScenes(broadcast, safeAsset) {
  const seen = new Set(stockProgramScenes.map(({ id }) => id));
  if (!Array.isArray(broadcast.customScenes) || broadcast.customScenes.length > 12) throw new Error('最多支持 12 个自定义场景');
  for (const scene of broadcast.customScenes) {
    if (!scene || !isCustomProgramScene(scene.id) || seen.has(scene.id) || typeof scene.name !== 'string' || !scene.name.trim() || scene.name.length > 32 || /[\x00-\x1f]/.test(scene.name)) throw new Error('自定义场景名称或标识无效');
    seen.add(scene.id);
  }
  if (!seen.has(broadcast.scene)) throw new Error('播出场景不存在');
  const t = broadcast.transition;
  if (!t || !['stinger', 'fade', 'cut'].includes(t.style) || !Number.isInteger(t.durationMs) || t.durationMs < 400 || t.durationMs > 3000 || !/^#[\da-f]{6}$/i.test(t.color) || !/^#[\da-f]{6}$/i.test(t.accent) || (t.logo !== '' && !safeAsset(t.logo))) throw new Error('转场参数无效');
  if (typeof broadcast.autoResults !== 'boolean') throw new Error('赛后自动切换设置无效');
  if (typeof broadcast.economyCurve !== 'boolean') throw new Error('经济走势设置无效');
  if (typeof broadcast.overtimePersistent !== 'boolean' || !Number.isInteger(broadcast.overtimeIntroSeconds) ||
      broadcast.overtimeIntroSeconds < 1 || broadcast.overtimeIntroSeconds > 60) throw new Error('加时提示设置无效');
}
