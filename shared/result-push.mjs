export const resultPushDefaults = {
  enabled: false, url: '', matchId: '', usePulledMatchId: true, token: '', retryOnFailure: true, timeoutSeconds: 20,
};

export function validateResultPush(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !Object.hasOwn(resultPushDefaults, key))) throw new Error('完赛推送设置无效');
  const next = { ...resultPushDefaults, ...input };
  if (['enabled', 'usePulledMatchId', 'retryOnFailure'].some(key => typeof next[key] !== 'boolean') ||
      typeof next.matchId !== 'string' || next.matchId.length > 160 || /[\u0000-\u001f\u007f]/.test(next.matchId) ||
      typeof next.token !== 'string' || next.token.length > 2048 || /[\r\n]/.test(next.token) ||
      !Number.isInteger(next.timeoutSeconds) || next.timeoutSeconds < 5 || next.timeoutSeconds > 120)
    throw new Error('请设置有效的比赛 ID、鉴权令牌和 5–120 秒超时');
  if (typeof next.url !== 'string' || next.url.length > 4096) throw new Error('完赛推送地址无效');
  if (next.url) resultPushUrl(next.url, 'match-id');
  else if (next.enabled) throw new Error('请先填写完赛推送地址');
  if (next.enabled && !next.usePulledMatchId && !next.matchId.trim()) throw new Error('自动推送需要有效的比赛 ID');
  return next;
}

export function resultPushUrl(template, matchId) {
  if (typeof template !== 'string' || /[\u0000-\u0020\u007f]/.test(template)) throw new Error('推送地址不能包含空格');
  const replaced = template.replaceAll('{matchId}', encodeURIComponent(matchId));
  if (/[{}]/.test(replaced)) throw new Error('推送地址只支持 {matchId} 占位符');
  let url;
  try { url = new URL(replaced); } catch { throw new Error('请填写有效的 HTTP / HTTPS 推送地址'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash)
    throw new Error('推送地址只支持不含账号密码和片段的 HTTP / HTTPS 链接');
  return url.href;
}
