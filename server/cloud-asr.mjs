import fs from 'node:fs';
import path from 'node:path';
import { wav } from './listen-in.mjs';

function normalize(input, previous) {
  const provider = input.provider;
  if (!['openai', 'deepseek'].includes(provider)) throw new Error('请选择识别服务');
  const deepseek = provider === 'deepseek';
  let url;
  try { url = new URL(String(input.url).trim()); } catch { throw new Error('请填写有效的识别接口地址'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash)
    throw new Error('请使用 HTTPS 地址，不要在网址里填写密钥或参数');
  const suffix = deepseek ? '/tools/asr' : '/audio/transcriptions';
  const base = url.pathname.replace(/\/+$/, '');
  url.pathname = base.endsWith(suffix) ? base : (base || '/v1') + suffix;
  const model = deepseek ? '' : String(input.model || '').trim();
  if (!deepseek && (!model || model.length > 160)) throw new Error('请填写语音转写模型名称');
  const key = String(input.key || '').trim() ||
    (previous?.url === url.href && previous.provider === provider ? previous.key : '');
  if ((!key && !local) || !/^[!-~]{0,2048}$/.test(key)) throw new Error('请为这个接口填写 API Key');
  return { provider, url: url.href, model, key };
}

// The encrypted file is outside data/ and is never part of sync or exports.
// Only the main window can edit it. Never return credentials to a renderer.
export function createAsrSettings({ directory, storage }, owner) {
  const file = path.join(directory, owner + '.bin');
  let config, unreadable = false, test;
  if (fs.existsSync(file)) {
    try {
      const value = JSON.parse(storage.decryptString(fs.readFileSync(file)));
      config = { ...normalize(value), active: value.active === true };
    } catch { unreadable = true; }
  }
  const status = () => ({ provider: config?.provider || 'deepseek', url: config?.url || 'https://api.deepseek.com/v1/tools/asr',
    model: config?.model || '', active: !!config?.active, hasKey: !!config?.key, unreadable });
  return {
    active: () => config?.active ? config : null,
    close() { test?.abort(); },
    async command(input) {
      if (input.operation === 'read') return status();
      test?.abort();
      if (input.operation === 'clear') {
        fs.rmSync(file, { force: true });
        config = undefined; unreadable = false;
        return status();
      }
      if (input.operation === 'test') {
        const candidate = normalize(input, config);
        test = new AbortController();
        await transcribeCloud(candidate, wav(Buffer.alloc(32000), 16000), 'auto', test.signal);
        return status();
      }
      if (!['activate', 'local'].includes(input.operation)) throw new Error('识别选项无效');
      if (input.operation === 'local' && !config) return status();
      const next = input.operation === 'local' ? { ...config, active: false } : { ...normalize(input, config), active: true };
      if (!storage.isEncryptionAvailable()) throw new Error('系统无法安全保存密钥');
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(file + '.tmp', storage.encryptString(JSON.stringify(next)));
      fs.renameSync(file + '.tmp', file);
      config = next; unreadable = false;
      return status();
    },
  };
}

export async function transcribeCloud(config, wave, language, signal, fetchImpl = fetch) {
  const form = new FormData();
  form.set('file', new Blob([wave], { type: 'audio/wav' }), 'speech.wav');
  if (config.provider === 'openai') {
    form.set('model', config.model);
    if (language === 'zh' || language === 'en') form.set('language', language);
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
  let response;
  try {
    response = await fetchImpl(config.url, { method: 'POST', redirect: 'error', signal: deadline, body: form,
      headers: config.key ? { Authorization: 'Bearer ' + config.key } : {} });
  } catch { throw new Error('无法连接识别服务，请检查地址和网络'); }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if ([401, 403].includes(response.status)) throw new Error('识别服务拒绝访问，请检查 API Key 和权限');
    if (response.status === 429) throw new Error('识别请求过多，请稍后重试');
    throw new Error('识别服务请求失败，HTTP ' + response.status);
  }
  let data;
  try {
    const chunks = [];
    let total = 0;
    for await (const bytes of response.body) {
      if ((total += bytes.length) > 256 * 1024) throw new Error();
      chunks.push(bytes);
    }
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof data.text !== 'string') throw new Error();
  } catch { throw new Error('接口没有返回有效的转写结果'); }
  const duration = (wave.length - 44) / 32;
  const segments = Array.isArray(data.segments) ? data.segments.slice(0, 100).map(s => ({
    start: Math.max(0, Math.round(s?.start * 1000)), end: Math.min(duration, Math.round(s?.end * 1000)),
    text: String(s?.text || '').trim().slice(0, 500),
  })).filter(s => s.end > s.start && s.text) : [];
  return segments.length || !data.text.trim() ? segments : [{ start: 0, end: duration, text: data.text.trim().slice(0, 1000) }];
}
