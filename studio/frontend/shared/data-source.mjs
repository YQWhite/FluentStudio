const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const dataSourceDefaults = { enabled: false, pauseOnMatchStart: false, url: '', intervalSeconds: 60, timeZone: 'local', matchId: '', avatarJsonUrl: '', avatarJsonPath: 'avatar', sourceType: 'match', tournamentId: '', followBroadcastMatch: false, token: '' };
export const dataSourcePlaceholders = [
  ['date', '日期 · 2026-12-13'], ['dateCompact', '紧凑日期 · 20261213'],
  ['time', '时间 · 15:04:05'], ['timeCompact', '紧凑时间 · 150405'],
  ['datetime', '日期时间 · 2026-12-13T15:04:05'], ['year', '四位年份'], ['month', '两位月份'], ['day', '两位日期'],
  ['hour', '两位小时'], ['minute', '两位分钟'], ['second', '两位秒数'], ['weekday', '星期 · 周一 1 至周日 7'],
  ['timestamp', 'Unix 时间戳 · 秒'], ['timestampMs', 'Unix 时间戳 · 毫秒'], ['isoUtc', 'UTC / ISO 8601'],
  ['matchId', '设置中的比赛 ID'], ['steamId', '当前选手 SteamID · 头像链接专用'],
  ['tournamentId', '锦标赛 ID'],
];
export function placeholderValues({ now = new Date(), timeZone = 'local', matchId = '', steamId = '', tournamentId = '' } = {}) {
  const date = new Date(now);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { ...(timeZone !== 'local' && { timeZone }),
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date).map(part => [part.type, part.value]));
  const { year, month, day, hour, minute, second } = parts;
  return { year, month, day, hour, minute, second, date: `${year}-${month}-${day}`, dateCompact: `${year}${month}${day}`,
    time: `${hour}:${minute}:${second}`, timeCompact: `${hour}${minute}${second}`, datetime: `${year}-${month}-${day}T${hour}:${minute}:${second}`,
    weekday: String(new Date(`${year}-${month}-${day}T12:00:00Z`).getUTCDay() || 7),
    timestamp: String(Math.floor(date.getTime() / 1000)), timestampMs: String(date.getTime()), isoUtc: date.toISOString(), matchId, steamId, tournamentId };
}
export function expandSourceUrl(template, context = {}) {
  if (typeof template !== 'string' || template.length > 4096 || /[\u0000-\u0020\u007f]/.test(template)) throw new Error('拉取地址应为有效的 HTTP / HTTPS 链接，不能包含空格');
  const values = placeholderValues(context);
  const expanded = template.replace(/\{([^{}]+)\}/g, (_, key) => {
    if (!Object.hasOwn(values, key)) throw new Error(`不支持的占位符：{${key}}`);
    if (values[key] === '' && context.requireValues !== false) throw new Error(`请先填写 {${key}} 对应的值`);
    return encodeURIComponent(values[key]);
  });
  if (/[{}]/.test(expanded)) throw new Error('占位符格式无效，请使用 {date} 这样的格式');
  const url = new URL(expanded);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error('拉取地址只支持不含账号密码和片段的 HTTP / HTTPS 链接');
  return url.href;
}
export function validateAvatarJsonPath(value) {
  if (typeof value !== 'string' || value.length > 200 || (value && !/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(value)) ||
      value.split('.').some(key => ['__proto__', 'prototype', 'constructor'].includes(key))) throw new Error('头像字段路径请使用 avatar 或 data.avatar，留空表示 JSON 本身为链接字符串');
  return value;
}
export function validateAvatarSource(url, field = 'avatar') {
  if (typeof url !== 'string') throw new Error('头像 JSON 链接无效');
  if (url) expandSourceUrl(url, { requireValues: false });
  validateAvatarJsonPath(field);
}
export function validateDataSource(input) {
  if (!object(input) || Object.keys(input).some(key => !Object.hasOwn(dataSourceDefaults, key))) throw new Error('数据拉取设置格式无效');
  const next = { ...dataSourceDefaults, ...input };
  if (typeof next.token !== 'string' || next.token.length > 4096 || /[\u0000-\u001f\u007f]/.test(next.token)) throw new Error('拉取接口令牌无效');
  if (!['match','tournament'].includes(next.sourceType) || typeof next.tournamentId !== 'string' || next.tournamentId.length > 160 || /[\u0000-\u001f]/.test(next.tournamentId) || typeof next.followBroadcastMatch !== 'boolean') throw new Error('锦标赛拉取设置无效');
  if (typeof next.url !== 'string' || typeof next.enabled !== 'boolean' || typeof next.pauseOnMatchStart !== 'boolean' || !Number.isInteger(next.intervalSeconds) || next.intervalSeconds < 5 || next.intervalSeconds > 3600 ||
      typeof next.matchId !== 'string' || next.matchId.length > 160 || /[\u0000-\u001f]/.test(next.matchId) || typeof next.timeZone !== 'string') throw new Error('请设置有效的比赛 ID 和 5–3600 秒的拉取间隔');
  try { placeholderValues({ timeZone: next.timeZone }); } catch { throw new Error('时区无效，请选择本机时区、UTC 或 IANA 时区名称'); }
  if (next.url) expandSourceUrl(next.url, { ...next, requireValues: false });
  else if (next.enabled) throw new Error('请先填写比赛 JSON 拉取地址');
  validateAvatarSource(next.avatarJsonUrl, next.avatarJsonPath);
  return next;
}
export function readAvatarJson(document, field = 'avatar') {
  validateAvatarJsonPath(field);
  let value = document;
  if (field) for (const key of field.split('.')) {
    if ((!object(value) && !Array.isArray(value)) || !Object.hasOwn(value, key)) throw new Error(`头像 JSON 缺少字段：${field}`);
    value = value[key];
  }
  if (typeof value !== 'string' || !value) throw new Error('头像 JSON 的指定字段需要返回图片直链字符串');
  return value;
}
