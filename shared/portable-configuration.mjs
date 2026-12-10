const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ROOT_SECRET_KEYS = new Set(['auth', 'authtoken', 'token', 'accesstoken', 'refreshtoken', 'password', 'credentials', 'credential', 'smtp', 'smtphost', 'smtpuser', 'smtppassword', 'gsitoken', 'gsiauthtoken', 'gsisecret', 'gsikey', 'apikey', 'secretaccesskey', 'accesskeyid', 'privatekey', 'session', 'sessionid', 'machineid', 'deviceid', 'account', 'accountid', 'accounttoken', 'accountkey', 'loginid', 'email', 'cache']);
const CREDENTIAL_CONTAINERS = new Set(['auth', 'credentials', 'credential', 'session', 'accountcredentials', 'accountsession']);
const SECRET_KEY_PATTERN = /(?:token|password|passwd|secret|credential|apikey|smtp)/;
const EXACT_SECRET_KEYS = new Set(['auth', 'authorization', 'cookie', 'session', 'sessionid', 'bearer', 'privatekey', 'accesskey']);
const LOCAL_CONFIGURATION_KEYS = new Set(['gsi', 'replaycontrol', 'obs', 'obswebsocket', 'workspacecontext', 'cloudsyncstate', 'workspacesyncstate', 'diagnostics', 'performancediagnostics', 'observerconfigowner']);
const normalizedKey = key => key.toLowerCase().replace(/[^a-z0-9]/g, '');

function copyUserValues(value, depth = 0) {
  if (depth > 80) throw new Error('配置嵌套过深');
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => copyUserValues(item, depth + 1));
  const result = {};
  for (const [key, item] of Object.entries(value)) if (!FORBIDDEN_OBJECT_KEYS.has(key)) result[key] = copyUserValues(item, depth + 1);
  return result;
}

// 清理不应随配置保存的凭据，保留 Studio 自定义字段里同名的用户值。
export function sanitize(value, depth = 0, pathParts = []) {
  if (depth > 80) throw new Error('配置嵌套过深');
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item, index) => sanitize(item, depth + 1, [...pathParts, String(index)]));
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    const normalized = normalizedKey(key);
    if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
    // Studio value maps hold user-authored values; the field key may happen to say "password" or "token".
    if (key === 'values' && pathParts.at(-1) === 'studio') { result[key] = copyUserValues(item, depth + 1); continue; }
    if (CREDENTIAL_CONTAINERS.has(normalized) || EXACT_SECRET_KEYS.has(normalized) || SECRET_KEY_PATTERN.test(normalized) || (!pathParts.length && ROOT_SECRET_KEYS.has(normalized))) continue;
    result[key] = sanitize(item, depth + 1, [...pathParts, key]);
  }
  return result;
}

function portableCameraUrl(value) {
  if (typeof value !== 'string' || !value) return value;
  let url;
  try { url = new URL(value); } catch { return value; }
  // Keep a public viewer address. A private or authenticated feed must be set up on the destination.
  const loopback = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(url.hostname)
    || url.hostname.endsWith('.localhost') || url.hostname.startsWith('127.');
  const hasAccessParameters = [...url.searchParams.keys(), ...new URLSearchParams(url.hash.slice(1)).keys()]
    .some(key => EXACT_SECRET_KEYS.has(normalizedKey(key)) || SECRET_KEY_PATTERN.test(normalizedKey(key))
      || /^(?:pass|pwd|key|signature|sig|push|streamkey)$/.test(normalizedKey(key)));
  return url.username || url.password || loopback || hasAccessParameters ? '' : value;
}

// 个人同步与配置导出共用这一步，剥离账号状态、本机设备和私有摄像头地址。
export function portableSettings(value, pathParts = []) {
  if (Array.isArray(value)) return value.map((item, index) => portableSettings(item, [...pathParts, String(index)]));
  if (!value || typeof value !== 'object') return value;
  const configurationRoot = !pathParts.length ||
    (pathParts.length === 4 && pathParts[0] === 'layoutLibrary' && pathParts[1] === 'items' && pathParts[3] === 'configuration');
  const outputSettings = pathParts.at(-1) === 'output';
  const result = {};
  for (const [key, child] of Object.entries(value)) {
    if (configurationRoot && (ROOT_SECRET_KEYS.has(normalizedKey(key)) ||
      LOCAL_CONFIGURATION_KEYS.has(normalizedKey(key)) || /^_fluentMigrationPreserved_*$/.test(key))) continue;
    if (outputSettings && key === 'displayId') result[key] = '';
    else if (key === 'cameraUrl') result[key] = portableCameraUrl(child);
    else result[key] = portableSettings(child, [...pathParts, key]);
  }
  return result;
}

