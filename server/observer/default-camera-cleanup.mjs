import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { LEGACY_TEST_CINEMATICS } from './legacy-test-cinematics.mjs';
import { normalizeZone } from './cinematic-predictor.mjs';

export const DEFAULT_CAMERA_CLEANUP_VERSION = 'default-test-cameras-20261220';
const templates = new Map(LEGACY_TEST_CINEMATICS.map(zone => [zone.id, normalizeZone(zone)]));

// 同 ID 但改过名称、机位、触发条件或开关的点位均保留。来源标签不能单独作为删除依据。
export function removableDefaultTestIds(zones) {
  const removable = new Set(zones.filter(zone => {
    const template = templates.get(zone.id);
    return template && isDeepStrictEqual(normalizeZone(zone), template);
  }).map(zone => zone.id));
  // 保留用户镜头正在引用的默认点位，避免改变自定义衔接或抑制规则。
  let changed;
  do {
    changed = false;
    for (const zone of zones) {
      if (removable.has(zone.id)) continue;
      const targets = [...(zone.chainRules || []).map(rule => rule.targetZoneId),
        ...(zone.suppressionRules || []).flatMap(rule => rule.targetZoneIds || [])];
      for (const id of targets) if (removable.delete(id)) changed = true;
    }
  } while (changed);
  return removable;
}

// 主界面通用接口：不要求旗舰版，不开放其他 AI 导播操作。选择按本机账号保存。
export function attachDefaultCameraCleanup({ app, directory, identity, canWrite, readConfiguration, saveConfiguration }) {
  const filename = path.join(directory, 'default-test-camera-decisions.json');
  let decisions = new Map();
  try { decisions = new Map(Object.entries(JSON.parse(fs.readFileSync(filename, 'utf8')))); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  function status() {
    const account = identity() || '';
    const configuration = account ? readConfiguration() : null;
    const zones = configuration?.cinematics?.cinematics || [];
    return { version: DEFAULT_CAMERA_CLEANUP_VERSION, account,
      available: Boolean(account && decisions.get(account) !== DEFAULT_CAMERA_CLEANUP_VERSION),
      count: removableDefaultTestIds(zones).size, readOnly: !canWrite() };
  }
  app.get('/api/camera-test-cleanup', (_req, res) => res.json(status()));
  app.post('/api/camera-test-cleanup', (req, res) => {
    try {
      const { choice, version, account } = req.body || {};
      if (!account || account !== identity()) throw Object.assign(new Error('账号已切换，请重新确认清理选择。'), { status: 409 });
      if (!['delete', 'keep'].includes(choice) || version !== DEFAULT_CAMERA_CLEANUP_VERSION)
        throw Object.assign(new Error('清理选择无效，请刷新后重试。'), { status: 400 });
      if (choice === 'delete' && !canWrite()) throw Object.assign(new Error('当前配置为只读，请等待配置载入后重试。'), { status: 409 });
      if (decisions.get(account) === version) return res.json({ ...status(), removed: 0 });
      let removed = 0;
      if (choice === 'delete') {
        // 点击确认时重新读取，云同步或导入后的新配置也需逐项重新核对。
        const configuration = readConfiguration();
        const zones = configuration?.cinematics?.cinematics || [];
        const ids = removableDefaultTestIds(zones);
        if (ids.size) {
          saveConfiguration({ ...configuration, cinematics: { ...configuration.cinematics,
            cinematics: zones.filter(zone => !ids.has(zone.id)) } });
          removed = ids.size;
        }
      }
      const updated = new Map(decisions).set(account, version);
      const temporary = `${filename}.${randomUUID()}.tmp`;
      try {
        fs.writeFileSync(temporary, JSON.stringify(Object.fromEntries(updated)), { flag: 'wx', mode: 0o600 });
        fs.renameSync(temporary, filename);
      } finally { fs.rmSync(temporary, { force: true }); }
      decisions = updated;
      return res.json({ ...status(), removed });
    } catch (error) { res.status(error.status || 400).json({ error: error.message }); }
  });
}
