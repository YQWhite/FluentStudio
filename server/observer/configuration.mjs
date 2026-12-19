const object = value => value && typeof value === 'object' && !Array.isArray(value);
const modelName = /^[\w.-]{1,180}\.json$/i;
const validScalar = value => typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value);
const vector = (list, size) => Array.isArray(list) && list.length === size && list.every(Number.isFinite);
const matrix = (list, rows, columns) =>
  Array.isArray(list) && list.length === rows && list.every(row => vector(row, columns));
const linear = (layer, from, to) => object(layer) && vector(layer.b, to) && matrix(layer.w, to, from);
const norm = (layer, size) => object(layer) && vector(layer.b, size) && vector(layer.w, size);

// 按模型架构逐层核对权重形状和有限数值，确保载入后的推理维度一致。
function validModel(model) {
  if (!object(model) || model.format !== 'fluent-kill-transformer-v1' || !object(model.arch) || !object(model.weights)) return false;
  const { num_features: features, d_model: width, nhead: heads, num_layers: depth, d_ff: hidden } = model.arch;
  if (features !== 20 || ![width, heads, depth, hidden].every(value => Number.isSafeInteger(value) && value > 0 && value <= 256) ||
      width % heads !== 0 || depth > 12) return false;
  const w = model.weights;
  const headWidth = w.head_fc1?.b?.length;
  return Number.isInteger(headWidth) && headWidth > 0 && headWidth <= 256 &&
    linear(w.in_proj, features, width) && matrix(w.team_emb, 3, width) && norm(w.in_norm, width) &&
    linear(w.head_fc1, width, headWidth) && linear(w.head_fc2, headWidth, 1) &&
    Array.isArray(w.blocks) && w.blocks.length === depth && w.blocks.every(block =>
      object(block) && norm(block.norm1, width) && norm(block.norm2, width) &&
      ['q_proj', 'k_proj', 'v_proj', 'out_proj'].every(key => linear(block[key], width, width)) &&
      linear(block.ff1, width, hidden) && linear(block.ff2, hidden, width));
}

// 校验可移植的导播配置与可选模型。录制器只保留随配置迁移的偏好字段。
export function validateObserverConfiguration(input) {
  if (input === null) return null;
  const invalid = () => { throw new Error('AI 导播配置数据无效或来自较新版本'); };
  if (!object(input) || input.version !== 1) invalid();
  const { cinematics, strategy, recorder, customModel } = input;
  if (!object(cinematics) || cinematics.schemaVersion !== 4 ||
      !object(cinematics.settings) || !Object.values(cinematics.settings).every(validScalar) ||
      !Array.isArray(cinematics.cinematics) || cinematics.cinematics.length > 250) invalid();
  const ids = new Set();
  for (const zone of cinematics.cinematics) {
    if (!object(zone) || typeof zone.id !== 'string' || !zone.id || ids.has(zone.id) ||
        !Array.isArray(zone.cameras) || zone.cameras.length > 64) invalid();
    ids.add(zone.id);
    for (const camera of zone.cameras) {
      if (!object(camera) || !object(camera.camera) || !Array.isArray(camera.waypoints) ||
          camera.waypoints.length > 2500 || camera.waypoints.some(point => !object(point))) invalid();
    }
  }
  if (!object(strategy) || !Object.entries(strategy).every(([key, value]) =>
    key === 'featureWeights' ? object(value) && Object.values(value).every(Number.isFinite) :
      typeof value === 'boolean' || Number.isFinite(value))) invalid();
  if (typeof input.onboarded !== 'boolean' || typeof input.cinematicEnabled !== 'boolean' ||
      (recorder !== undefined && (!object(recorder) || !Object.values(recorder).every(validScalar)))) invalid();
  if (customModel != null) {
    const { filename, model } = customModel;
    if (!object(customModel) || typeof filename !== 'string' || !modelName.test(filename) ||
        !validModel(model) || Buffer.byteLength(JSON.stringify(model)) > 8 * 1024 * 1024) invalid();
  }
  const portableRecorder = recorder && Object.fromEntries(
    ['lockTargetAfterSave', 'autoClearAfterSave', 'durationSec', 'lookAtMode', 'cameraWeight', 'triggerType', 'stopOnPlayerExit']
      .filter(key => Object.hasOwn(recorder, key)).map(key => [key, recorder[key]]),
  );
  return { version: 1, cinematics, strategy, onboarded: input.onboarded, cinematicEnabled: input.cinematicEnabled,
    ...(typeof input.campacksLibraryDecision === 'string' && { campacksLibraryDecision: input.campacksLibraryDecision }),
    ...(portableRecorder && { recorder: portableRecorder }), ...(customModel !== undefined && { customModel }) };
}
