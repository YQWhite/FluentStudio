import { resultPushUrl } from './result-push.mjs';

export const realtimePushDefaults = Object.freeze({
  usePulledMatchId: true, matchId: '', token: '', timeoutSeconds: 10,
  gsi: Object.freeze({ enabled: false, url: '', intervalSeconds: 3 }),
  kills: Object.freeze({ enabled: false, url: '', retryOnFailure: true }),
});

const record = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Object.keys(value).every(key => keys.includes(key) && Object.hasOwn(Object.getOwnPropertyDescriptor(value,key), 'value'));

/** @typedef {{usePulledMatchId:boolean,matchId:string,token:string,timeoutSeconds:number,gsi:{enabled:boolean,url:string,intervalSeconds:number},kills:{enabled:boolean,url:string,retryOnFailure:boolean}} RealtimePushConfig */
/** @returns {RealtimePushConfig} */
export function validateRealtimePush(input) {
  if (!record(input, Object.keys(realtimePushDefaults)) ||
      input.gsi !== undefined && !record(input.gsi, Object.keys(realtimePushDefaults.gsi)) ||
      input.kills !== undefined && !record(input.kills, Object.keys(realtimePushDefaults.kills))) throw new Error('实时推送设置无效');
  const next = { ...realtimePushDefaults, ...input,
    gsi: { ...realtimePushDefaults.gsi, ...input.gsi }, kills: { ...realtimePushDefaults.kills, ...input.kills } };
  if (typeof next.usePulledMatchId !== 'boolean' || typeof next.gsi.enabled !== 'boolean' ||
      typeof next.kills.enabled !== 'boolean' || typeof next.kills.retryOnFailure !== 'boolean' ||
      typeof next.matchId !== 'string' || next.matchId.length > 160 || /[\u0000-\u001f\u007f]/.test(next.matchId) ||
      typeof next.token !== 'string' || next.token.length > 2048 || /[\r\n]/.test(next.token)) throw new Error('请设置有效的实时推送开关、比赛 ID 和鉴权令牌');
  if (!Number.isInteger(next.gsi.intervalSeconds) || next.gsi.intervalSeconds < 1 || next.gsi.intervalSeconds > 3600 ||
      !Number.isInteger(next.timeoutSeconds) || next.timeoutSeconds < 5 || next.timeoutSeconds > 120)
    throw new Error('GSI 推送间隔应为 1–3600 秒，请求超时应为 5–120 秒');
  for (const key of ['gsi','kills']) {
    const channel = next[key];
    if (typeof channel.url !== 'string' || channel.url.length > 4096) throw new Error('实时推送地址无效');
    if (channel.url) resultPushUrl(channel.url, 'match-id');
    else if (channel.enabled) throw new Error('请填写已启用项目的实时推送地址');
  }
  next.matchId = next.matchId.trim();
  if ((next.gsi.enabled || next.kills.enabled) && !next.usePulledMatchId && !next.matchId) throw new Error('实时推送需要有效的比赛 ID');
  return next;
}

// Only Valve game-state sections leave the director; no local auth, history or application settings.
export function realtimeGsi(raw) {
  return structuredClone(Object.fromEntries(['provider','map','round','player','allplayers','phase_countdowns','allgrenades','bomb']
    .filter(key => Object.hasOwn(raw || {},key)).map(key => [key,raw[key]])));
}
