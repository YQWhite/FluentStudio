const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const labels = { personal: '个人版', professional: '专业版', developer: '开发者版', flagship: '旗舰版' };
let useSso = false, onlySso = false;
const views = { overview: '运行概览', users: '账号与权益', cdks: '兑换码中心', policy: '用量与计时策略', usage: '使用记录', mail: '邮件投递', releases: '主机 LTS 版本发布', 'replay-releases': '副机 Replay 版本发布', announcement: '客户端公告', gifts: '节日礼物', diagnostics: '性能诊断', audit: '操作审计', security: '账户安全' };
const releaseViews = { releases: { channel: 'lts', label: '主机 LTS' }, 'replay-releases': { channel: 'replay', label: '副机 Replay' } };
let csrf = '', currentView = 'overview', offset = 0, total = 0, search = '', userRows = [], pendingSetup = null, releaseRows = [], giftSearch = '', giftUsers = [], selectedGiftUsers = new Set(), announcementRows = [], announcementSelected = '', announcementCreating = false;
let viewController;
const cdkStates = { unused: '可兑换', redeemed: '已兑换', expired: '已过期', revoked: '已撤销' };
const cdkStatusColors = { unused: '', redeemed: 'dim', expired: 'warn', revoked: 'red' };
const cdkKinds = { time: '使用时长', role: '身份组', combo: '身份组 + 时长' };
const cdkFilters = { mode: 'batches', batch: '', search: '', status: '', kind: '', batchOffset: 0 };
const usageFilters = { source: '', state: '' };
const cdkNumber = new Intl.NumberFormat('zh-CN');
const date = (value) => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—';
const duration = (value) => { const n = Math.floor(Number(value) || 0); return `${String(Math.floor(n / 3600)).padStart(2, '0')}:${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; };
const selected = (a, b) => a === b ? ' selected' : '';
function toast(message, error = false) { const el = $('#toast'); el.textContent = message; el.className = `toast${error ? ' error' : ''}`; clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.add('hidden'), 5500); }
async function api(url, { method = 'GET', body, signal } = {}) {
  const response = await fetch(url, { method, signal, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await response.json();
  if (!response.ok) { if (response.status === 401 && csrf) { csrf = ''; showLogin(); } throw new Error(data.error || '请求失败'); }
  return data;
}
function formData(form) { return Object.fromEntries(new FormData(form)); }
function field(label, name, value = '', type = 'text', extra = '') { return `<label>${esc(label)}<input type="${type}" name="${name}" value="${esc(value)}" ${extra}></label>`; }
function heading(title, detail, actions = '') { return `<div class="page-heading"><div><h1>${esc(title)}</h1><p>${esc(detail)}</p></div>${actions}</div>`; }
function pagination() { return `<div class="pagination"><span>${total ? offset + 1 : 0}–${Math.min(offset + 25, total)} / ${total}</span><button class="button secondary small" data-action="prev"${offset === 0 ? ' disabled' : ''}>上一页</button><button class="button secondary small" data-action="next"${offset + 25 >= total ? ' disabled' : ''}>下一页</button></div>`; }
function table(headers, rows) { if (!Array.isArray(rows)) throw new TypeError(`Admin table rows must be an array, received ${typeof rows}: ${JSON.stringify(rows).slice(0, 200)}`); return `<div class="table-wrap"><table><thead><tr>${headers.map((x) => `<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.join('') : `<tr><td colspan="${headers.length}" class="empty">暂无记录</td></tr>`}</tbody></table></div>`; }
function panel(title, content, actions = '') { return `<section class="panel"><div class="panel-heading"><h2>${esc(title)}</h2>${actions}</div>${content}</section>`; }
let announcementPreviewTimer, announcementPreviewController;
function scheduleAnnouncementPreview() {
  clearTimeout(announcementPreviewTimer);
  announcementPreviewController?.abort();
  const form = $('#announcement-form'), frame = $('#announcement-preview-frame'), error = $('#announcement-preview-error');
  if (!form || !frame) return;
  error.hidden = true;
  const body = form.elements.body.value;
  frame.hidden = !body.trim();
  if (frame.hidden) return;
  const controller = new AbortController(); announcementPreviewController = controller;
  announcementPreviewTimer = setTimeout(async () => {
    try {
      const rendered = await api('/api/announcements/preview', { method: 'POST', body: { body, format: form.elements.format.value, css: form.elements.css.value }, signal: controller.signal });
      if (!controller.signal.aborted && form.isConnected) frame.contentWindow.postMessage({ type: 'announcement-preview', ...rendered }, '*');
    } catch (issue) {
      if (controller.signal.aborted || !form.isConnected) return;
      error.textContent = issue.message; error.hidden = false;
    }
  }, 250);
}
function releasePage(view, data) {
  const { channel, label } = releaseViews[view];
  releaseRows = data.releases.filter((release) => release.channel === channel);
  const command = `node cli.mjs publish-release 安装程序.exe --version 2.5.1 --notes-file 更新说明.txt${channel === 'replay' ? ' --channel replay' : ''}`;
  const storageNote = data.storageConfigured
    ? `发布包存储已配置。通过服务器发布命令上传 Windows x64 安装程序（EXE），然后在这里管理${label}版本。`
    : '尚未配置发布包存储。请在服务器受保护环境文件中填写 S3 连接信息，再重启服务。';
  const rows = releaseRows.map((release) => {
    const { id, version, platform, arch, enabled, active, publishedAt, size, sha256, packageFormat, notes } = release;
    const status = enabled ? active ? `当前${label}` : '已就绪' : '已停用';
    const statusClass = enabled ? active ? '' : 'dim' : 'red';
    return `<tr>
      <td><strong>${esc(version)}</strong><small>${channel} / ${esc(platform)} / ${esc(arch)}</small></td>
      <td><span class="badge ${statusClass}">${status}</span></td>
      <td>${date(publishedAt)}</td>
      <td><strong>${packageFormat === 'installer' ? 'EXE 安装程序' : 'ZIP（兼容格式）'} · ${(size / 1024 / 1024).toFixed(1)} MiB</strong><small>SHA-256 ${esc(sha256.slice(0, 14))}…</small></td>
      <td class="release-notes">${esc(notes || '未填写更新说明')}</td>
      <td><div class="release-actions">
        ${enabled && !active ? `<button class="button secondary small" data-action="activate-release" data-id="${esc(id)}">设为当前${label}</button>` : ''}
        <button class="button secondary small" data-action="edit-release-notes" data-id="${esc(id)}">编辑说明</button>
        <button class="button ${enabled ? 'danger' : 'secondary'} small" data-action="toggle-release" data-id="${esc(id)}" data-enabled="${!enabled}">${enabled ? '停用' : '启用'}</button>
      </div></td>
    </tr>`;
  });
  return heading(views[view], '安装包经过私有对象存储上传与 SHA-256 校验，客户端校验签名后下载。')
    + `<p class="note${data.storageConfigured ? '' : ' warning'}">${storageNote}</p>`
    + panel(`Windows x64 · ${label} 发布记录`, table(['版本', '状态', '发布时间', '安装包', '更新说明', '操作'], rows))
    + `<p class="muted">发布命令：<code>${esc(command)}</code>。安装包保持固定；更新说明修改后会重新签名清单。选择旧记录可恢复当前通道指向，已安装更高版本的客户端会保留其版本。</p>`;
}
function giftsPage(data) {
  const results = giftUsers.map(user => `<label class="gift-user"><input type="checkbox" data-gift-user="${esc(user.id)}"${selectedGiftUsers.has(user.id) ? ' checked' : ''}><span><strong>${esc(user.nickname)}</strong><small>${esc(user.loginId)} · ${esc(user.email)}</small></span></label>`).join('');
  const grants = data.grants.map(item => `<tr><td><strong>${esc(item.nickname)}</strong><small>${esc(item.loginId)} · ${esc(item.email)}</small></td><td>${date(item.createdAt)}</td><td><span class="badge ${item.acknowledgedAt ? '' : 'dim'}">${item.acknowledgedAt ? item.choice === 'opened' ? '已拆开' : '已跳过' : '待展示'}</span>${item.acknowledgedAt ? `<small><br>${date(item.acknowledgedAt)}</small>` : ''}</td></tr>`);
  const searchPanel = `<form id="gift-user-search" class="gift-search"><label>搜索账号<input name="search" maxlength="100" value="${esc(giftSearch)}" placeholder="登录 ID、邮箱或昵称"></label><button class="button secondary">搜索</button></form><div class="gift-user-results">${giftSearch ? results || '<p class="empty">没有匹配账号。</p>' : '<p class="empty">搜索后选择账号。</p>'}</div><div class="form-actions"><span id="gift-selected-count" class="muted">已选择 ${selectedGiftUsers.size} 个账号</span><button type="button" class="button" data-action="send-personal-gifts"${selectedGiftUsers.size ? '' : ' disabled'}>发放给所选账号</button></div>`;
  return heading('节日礼物', '管理全体发放开关，或搜索账号单独发放。账号完成拆开或跳过后，本次发放即记为已处理。')
    + `<div class="grid-2">${panel('全体发放', `<div class="panel-body"><form id="gift-broadcast-form"><label class="announcement-enable"><input type="checkbox" name="enabled"${data.broadcastEnabled ? ' checked' : ''}> 向所有已登录账号发放</label><p class="muted">当前默认关闭。每次从关闭切换到开启都会创建一轮新的全体发放。</p><div class="form-actions"><button class="button">保存开关</button></div></form></div>`)}${panel('单独发放', `<div class="panel-body">${searchPanel}</div>`)}</div>`
    + panel('最近单独发放', table(['账号', '发放时间', '处理状态'], grants));
}
function editReleaseNotes(id) {
  const release = releaseRows.find(row => row.id === id); if (!release) return;
  modal(`编辑 ${release.version} 更新说明`, `<form id="release-notes-form" data-id="${esc(id)}" data-expected="${esc(release.notes || '')}"><label>客户端更新说明<textarea name="notes" maxlength="12000" rows="12">${esc(release.notes || '')}</textarea></label><p class="muted">保存后服务端会重新签名更新清单，最多 12000 字。</p><div class="form-actions"><button type="button" class="button secondary" data-action="close-modal">取消</button><button class="button">保存更新说明</button></div></form>`);
}
function modal(title, content) { $('#modal-content').innerHTML = `<div class="modal-heading"><h2>${esc(title)}</h2><button class="text-button" data-action="close-modal" aria-label="关闭">×</button></div>${content}`; $('#modal').showModal(); }
function download(name, value) { const url = URL.createObjectURL(new Blob([value], { type: 'text/plain;charset=utf-8' })); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
function showLogin() {
  viewController?.abort();
  $('#content').replaceChildren();
  $('#app').classList.add('hidden'); $('#auth').classList.remove('hidden');
  if (onlySso) {
    $('#auth').innerHTML = '<div class="auth-card"><div class="brand-mark">F</div><h1>登录 FluentAdmin</h1><p class="muted">使用获授权的 ShamiroCloud 账号，并完成两步验证。</p><a class="button wide" href="/api/auth/sso/start">使用 ShamiroCloud 登录</a></div>';
    return;
  }
  $('#auth').innerHTML = `<div class="auth-card"><div class="brand-mark">F</div><p class="eyebrow">FLUENT STUDIO / SECURE ACCESS</p><h1>欢迎回来</h1>${useSso ? '<p><a class="button wide" href="/api/auth/sso/start">使用 ShamiroCloud 登录</a></p>' : ''}<p class="muted">登录管理控制台。密码和 Google Authenticator 动态验证码缺一不可。</p><form id="login-form">${field('管理员邮箱', 'email', '', 'email', 'required autocomplete="username"')}${field('密码', 'password', '', 'password', 'required autocomplete="current-password"')}${field('动态验证码 / 一次性恢复码', 'code', '', 'text', 'required autocomplete="one-time-code" maxlength="30"')}<button class="button wide">安全登录 →</button></form><p class="muted subtle-link">动态验证码每 30 秒更新，已使用的验证码不能重复登录。</p><button class="text-button" data-action="forgot-password">忘记管理密码？</button></div>`;
}
function showForgot() {
  $('#auth').innerHTML = `<div class="auth-card"><div class="brand-mark">F</div><p class="eyebrow">ACCOUNT RECOVERY</p><h1>重置管理密码</h1><p class="muted">通过管理员邮箱和验证器 / 恢复码一起验证身份。</p><form id="admin-reset-form">${field('管理员邮箱', 'email', '', 'email', 'required autocomplete="email"')}<button type="button" class="button secondary small" data-action="send-admin-reset">发送邮箱验证码</button>${field('邮箱验证码', 'emailCode', '', 'text', 'required inputmode="numeric" pattern="[0-9]{6}"')}${field('动态验证码 / 一次性恢复码', 'code', '', 'text', 'required autocomplete="one-time-code"')}${field('新密码（至少 12 个字符）', 'password', '', 'password', 'required minlength="12" maxlength="128" autocomplete="new-password"')}<button class="button wide">重置密码</button></form><button class="text-button" data-action="back-login">返回登录</button></div>`;
}
function showSetup() {
  $('#auth').innerHTML = `<div class="auth-card"><div class="brand-mark">F</div><p class="eyebrow">FIRST-TIME CONFIGURATION</p><h1>创建管理员</h1><p class="muted">仅首次部署需要。请先从服务器获取初始化密钥，再绑定两步验证。</p><form id="setup-form">${field('服务器初始化密钥', 'setupToken', '', 'password', 'required autocomplete="off"')}${field('管理员邮箱', 'email', '', 'email', 'required autocomplete="email"')}${field('密码（至少 12 个字符）', 'password', '', 'password', 'required minlength="12" maxlength="128" autocomplete="new-password"')}<button class="button wide">绑定 Google Authenticator →</button></form><p class="note">服务器命令：<code>node cli.mjs setup-token</code>。初始化密钥仅保存在服务器，不通过公共接口公开。</p></div>`;
}
function recoveryResult(codes, initial = false) {
  const content = `<p class="note warning">这些恢复码只显示一次。请保存在独立的安全位置；每个码只能使用一次，可在手机验证器丢失时替代动态验证码。</p><textarea class="copy-result" id="result-codes" readonly>${esc(codes.join('\n'))}</textarea><div class="form-actions"><button class="button secondary" data-action="download-codes">下载恢复码</button><button class="button" data-action="${initial ? 'setup-done' : 'close-modal'}">我已安全保存</button></div>`;
  if (initial) $('#auth').innerHTML = `<div class="auth-card"><div class="brand-mark">F</div><p class="eyebrow">ADMINISTRATOR CREATED</p><h1>保存恢复码</h1>${content}</div>`;
  else modal('新的恢复码', content);
}
async function showApp(session) {
  csrf = session.csrf; $('#admin-email').textContent = session.email;
  $('#auth').classList.add('hidden'); $('#app').classList.remove('hidden'); await renderView('overview');
}
const requestApi = api;

function cdkBenefit(cdk) {
  const time = `${duration(cdk.seconds)} 可用时长`;
  const role = `${labels[cdk.tier] || '身份组'} · ${cdk.roleDays ? `${cdk.roleDays} 天` : '长期'}`;
  if (cdk.kind === 'combo') return `${role} + ${time}`;
  return cdk.kind === 'time' ? time : role;
}

function cdkTabs() {
  return `<div class="cdk-tabs" role="group" aria-label="兑换码视图">
    <button data-action="cdk-batches" aria-pressed="${cdkFilters.mode === 'batches'}">发行批次</button>
    <button data-action="cdk-records" aria-pressed="${cdkFilters.mode === 'records'}">全部兑换码</button>
  </div>`;
}

// 完整兑换码只保留在当前查询状态，重绘表单时清空输入框，避免把明文写回页面。
function cdkForm() {
  const { search, status, kind, batch } = cdkFilters;
  const exact = /^(?:FS[0-9A-F]{40}|[0-9A-HJKMNP-TV-Z]{15})$/i.test(search.replace(/[\s-]/g, ''));
  const records = cdkFilters.mode === 'records';
  return `<form id="cdk-search" class="cdk-filters" autocomplete="off"${exact ? ' data-exact="true"' : ''}>
    <label class="cdk-query">搜索兑换码<input name="search" maxlength="128" spellcheck="false" autocomplete="off" value="${exact ? '' : esc(search)}" placeholder="完整 CDK、掩码片段或批次号"></label>
    ${records ? `<label>状态<select name="status" aria-label="状态"><option value="">全部状态</option>${Object.entries(cdkStates).map(([v, label]) => `<option value="${v}"${selected(v, status)}>${label}</option>`).join('')}</select></label>
    <label>类型<select name="kind" aria-label="类型"><option value="">全部类型</option>${Object.entries(cdkKinds).map(([value, label]) => `<option value="${value}"${selected(value, kind)}>${label}</option>`).join('')}</select></label>` : ''}
    <button class="button secondary" type="submit">${records ? '查询' : '搜索'}</button>
    ${records && (search || status || kind) ? '<button class="text-button" type="button" data-action="cdk-clear">清除条件</button>' : ''}
  </form>${records && (batch || search) ? `<div class="cdk-context">
    ${batch ? `<span class="badge dim">批次 <code title="${esc(batch)}">${esc(batch.slice(0, 8))}</code></span><button class="text-button" data-action="cdk-batches">返回发行批次</button>` : ''}
    ${search ? `<span class="muted">${exact ? '完整码匹配' : `关键词「${esc(search)}」`}</span>` : ''}
  </div>` : ''}`;
}

function cdkBatchTable(data) {
  const cards = [['发行批次', data.stats.batches], ['可兑换', data.stats.unused], ['已兑换', data.stats.redeemed], ['已过期 / 已撤销', data.stats.expired + data.stats.revoked]];
  const metrics = `<div class="metrics cdk-metrics">${cards.map(([label, value]) => `<div class="metric"><span>${label}</span><strong>${cdkNumber.format(value)}</strong></div>`).join('')}</div>`;
  const rows = data.batches.map((batch) => `<tr>
    <td><button class="text-button batch-link" data-action="cdk-batch" data-id="${esc(batch.id)}" title="${esc(batch.id)}">批次 ${esc(batch.id.slice(0, 8))}</button><small>${date(batch.createdAt)}</small></td>
    <td><strong>${cdkBenefit(batch)}</strong><small>${batch.expiresAt ? `${date(batch.expiresAt)} 截止` : '不限兑换期限'}</small></td>
    <td data-mobile-label="数量">${cdkNumber.format(batch.count)}</td>
    <td><div class="cdk-counts">${Object.entries(cdkStates).filter(([status]) => batch[status]).map(([status, label]) => `<span class="badge ${cdkStatusColors[status]}">${label} ${cdkNumber.format(batch[status])}</span>`).join('')}</div></td>
    <td class="cdk-row-action"><button class="button secondary small" data-action="cdk-batch" data-id="${esc(batch.id)}">查看明细</button></td>
  </tr>`);
  return metrics + `<section class="panel cdk-panel" aria-label="发行记录">${cdkTabs()}${cdkForm()}${table(['批次 / 生成时间', '兑换权益', '数量', '状态分布', '操作'], rows)}${pagination()}</section>`;
}

function cdkRecordTable(data) {
  const rows = data.cdks.map((cdk) => `<tr>
    <td><strong><code>${esc(cdk.preview)}</code></strong><small>${date(cdk.createdAt)}</small></td>
    <td><strong>${cdkBenefit(cdk)}</strong><small>${cdk.expiresAt ? `${date(cdk.expiresAt)} 截止` : '不限兑换期限'}</small></td>
    <td data-mobile-label="批次"><button class="text-button batch-link" data-action="cdk-batch" data-id="${esc(cdk.batchId)}" title="${esc(cdk.batchId)}">${esc(cdk.batchId.slice(0, 8))}</button></td>
    <td><span class="badge ${cdkStatusColors[cdk.status]}">${cdkStates[cdk.status]}</span></td>
    <td data-mobile-label="兑换记录">${cdk.redeemedAt ? `<strong>${esc(cdk.redeemedLogin || '已兑换')}</strong><small>${date(cdk.redeemedAt)}</small>` : '—'}</td>
    <td class="cdk-row-action">${cdk.status === 'unused' ? `<button class="button secondary small" data-action="revoke-cdk" data-id="${esc(cdk.id)}" data-preview="${esc(cdk.preview)}">撤销</button>` : '—'}</td>
  </tr>`);
  const list = rows.length ? table(['兑换码 / 生成时间', '兑换权益', '批次', '状态', '兑换账号 / 时间', '操作'], rows) : '<p class="empty">没有符合当前条件的兑换码。</p>';
  return `<section class="panel cdk-panel" aria-label="兑换码明细">${cdkTabs()}${cdkForm()}${list}${pagination()}</section>`;
}

// 每次渲染先取消上一视图的请求，异步读取返回后检查取消状态，防止旧响应覆盖当前页面。
async function renderView(view = currentView, keepPage = false) {
  viewController?.abort();
  const controller = new AbortController();
  viewController = controller;
  async function api(url, options) {
    const result = await requestApi(url, { ...options, signal: controller.signal });
    controller.signal.throwIfAborted();
    return result;
  }
  if (view !== 'cdks') cdkFilters.search = '';
  if (!keepPage) offset = 0; currentView = view;
  $('#breadcrumb').textContent = views[view];
  document.querySelectorAll('.sidebar [data-view]').forEach((el) => {
    el.classList.toggle('selected', el.dataset.view === view);
    if (el.dataset.view === view) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  $('#content').innerHTML = '<div class="loading" role="status">正在读取服务器数据…</div>';
  try {
    if (view === 'overview') {
      const data = await api('/api/summary');
      $('#content').innerHTML = heading('掌握云端运行状态', '账号、授权会话、兑换码与邮件服务集中管理。') + `<div class="metrics">${[[data.users, '注册账号', '邮箱验证后启用'], [data.active, '旧版在线租约', '由服务器心跳确认'], [data.desktopUnclosed, '桌面待结算授权', '不代表正在直播'], [data.replayAuthorized, '副机授权', '不计入主机使用时长'], [data.cdksUnused, '可用兑换码', '未兑换且未过期'], [data.mailPending, '待投递邮件', data.smtpConfigured ? 'SMTP 已配置' : 'SMTP 尚未配置']].map(([n, title, note]) => `<div class="metric"><span>${title}</span><strong>${esc(n)}</strong><small>${note}</small></div>`).join('')}</div><div class="grid-2">${panel('服务器用量策略', `<div class="panel-body"><div class="tier-card"><strong>开发者版</strong><p class="muted">每 ${duration(data.policy.developerPeriodSeconds)} 重置为 ${duration(data.policy.developerQuotaSeconds)}，额外预付余额独立保留。</p></div><div class="tier-card"><strong>个人版 / 专业版</strong><p class="muted">按账户预付时长使用，可通过时长兑换码或管理员调整。新注册赠送 ${duration(data.policy.signupCreditSeconds)}。</p></div><div class="tier-card"><strong>旗舰版</strong><p class="muted">不限使用时长；身份有效期由身份兑换码或管理员控制。</p></div></div>`, '<button class="text-button" data-view="policy">调整策略 ↗</button>')}${panel('授权与安全', `<div class="panel-body"><p class="muted">累计授权使用时长</p><h2>${duration(data.usedSeconds)}</h2><ul class="security-list"><li>授权租期：${data.policy.leaseSeconds} 秒</li><li>心跳间隔：${data.policy.heartbeatSeconds} 秒</li><li>客户端登录有效期：${data.policy.sessionDays} 天</li><li>管理会话：8 小时，HttpOnly + SameSite Cookie</li><li>${useSso?'ShamiroCloud 统一认证与两步验证':'管理员密码 + TOTP / 恢复码'}</li><li>CDK 单次使用、数据库事务与操作审计</li></ul></div>`)}</div>`;
    } else if (view === 'users') {
      const data = await api(`/api/users?limit=25&offset=${offset}&search=${encodeURIComponent(search)}`); userRows = data.users; total = data.total;
      $('#content').innerHTML = heading('账号与权益', '登录 ID、邮箱与显示昵称彼此独立。余额与身份调整会发送邮件通知。', `<form id="search-form" class="toolbar"><input name="search" placeholder="搜索 ID / 邮箱 / 昵称" value="${esc(search)}"><button class="button secondary">搜索</button></form>`) + panel('全部账号', table(['账户', '邮箱', '身份', '预付余额', '状态', '创建时间', '操作'], userRows.map((u) => `<tr><td><strong>${esc(u.nickname)}</strong><small>${esc(u.loginId)}</small></td><td>${esc(u.email)}</td><td><span class="badge">${labels[u.tier]}</span>${u.tierExpiresAt ? `<small><br>${date(u.tierExpiresAt)} 到期</small>` : ''}</td><td>${duration(u.creditSeconds)}${u.tier === 'developer' ? `<small><br>周期已用 ${duration(u.cycleUsedSeconds)}</small>` : ''}</td><td><span class="badge ${u.disabled ? 'red' : u.active ? '' : 'dim'}">${u.disabled ? '已停用' : u.active ? '旧版租约在线' : u.desktopUnclosed ? '桌面待结算' : u.replayAuthorized ? '副机已授权' : '无活动授权'}</span></td><td>${date(u.createdAt)}</td><td><button class="button secondary small" data-action="edit-user" data-id="${esc(u.id)}">管理</button></td></tr>`)) + pagination());
    } else if (view === 'gifts') {
      const data = await api('/api/gifts');
      if (giftSearch) {
        const users = await api(`/api/users?limit=20&offset=0&search=${encodeURIComponent(giftSearch)}`);
        giftUsers = users.users;
      } else giftUsers = [];
      $('#content').innerHTML = giftsPage(data);
    } else if (view === 'diagnostics') {
      const { renderDiagnostics } = await import('/diagnostics.mjs?v=2');
      controller.signal.throwIfAborted();
      await renderDiagnostics($('#content'), requestApi, controller.signal);
    } else if (view === 'cdks') {
      const { mode, batch, search, status, kind } = cdkFilters;
      const params = new URLSearchParams({ limit: 25, offset });
      if (mode === 'records') {
        if (batch) params.set('batchId', batch);
        if (status) params.set('status', status);
        if (kind) params.set('kind', kind);
      }
      const endpoint = mode === 'batches' ? '/api/cdks/batches' : search ? '/api/cdks/search' : '/api/cdks';
      const data = await api(`${endpoint}?${params}`, mode === 'records' && search ? { method: 'POST', body: { search } } : {});
      total = data.total;
      if (offset && offset >= total) {
        offset = Math.max(0, Math.ceil(total / 25) - 1) * 25;
        return renderView('cdks', true);
      }
      $('#content').innerHTML = heading('兑换码中心', '按发行批次追踪兑换情况，或搜索单个 CDK。', '<button class="button" data-action="new-cdks">＋ 生成兑换码</button>') + (mode === 'batches' ? cdkBatchTable(data) : cdkRecordTable(data));
    } else if (view === 'policy') {
      const p = await api('/api/policy');
      $('#content').innerHTML = heading('用量与计时策略', '修改写入服务器数据库，客户端通过在线授权读取。现有会话会先按旧策略结算。') + panel('全局授权参数', `<div class="panel-body"><p class="note">个人版、专业版的总时长来自账户的服务器余额；开发者版的周期和额度来自下列策略；旗舰版由服务器标记不限时。客户端不持有决定权益的配额常量。</p><form id="policy-form"><div class="form-grid">${field('开发者每周期额度（秒）', 'developerQuotaSeconds', p.developerQuotaSeconds, 'number', 'min="0" max="315360000" required')}${field('开发者重置周期（秒）', 'developerPeriodSeconds', p.developerPeriodSeconds, 'number', 'min="60" max="31536000" required')}${field('新注册赠送预付时长（秒）', 'signupCreditSeconds', p.signupCreditSeconds, 'number', 'min="0" max="315360000" required')}${field('授权租期（秒）', 'leaseSeconds', p.leaseSeconds, 'number', 'min="15" max="120" required')}${field('心跳间隔（秒）', 'heartbeatSeconds', p.heartbeatSeconds, 'number', 'min="5" max="30" required')}${field('客户端登录有效期（天）', 'sessionDays', p.sessionDays, 'number', 'min="1" max="365" required')}</div><p class="muted">3600 秒 = 1 小时；86400 秒 = 24 小时。开发者未用完的周期额度不累计，预付余额在周期额度耗尽后使用。周期以该身份首次启用的服务器时间为锚点。</p><div class="form-actions"><button class="button">保存服务器策略</button></div></form></div>`);
      $('#policy-form .form-grid').insertAdjacentHTML('beforeend', field('个人版每日签到赠送时长（秒；0 为关闭）', 'personalCheckinSeconds', p.personalCheckinSeconds, 'number', 'min="0" max="315360000" required'));
    } else if (view === 'usage') {
      const data = await api(`/api/usage?limit=25&offset=${offset}&source=${encodeURIComponent(usageFilters.source)}&state=${encodeURIComponent(usageFilters.state)}`); total = data.total;
      const sourceLabel = { legacy: '旧版在线租约', desktop: '桌面离线授权' };
      const statusLabel = { unsettled: '待客户端结算', authorized: '租约有效', closed: '已结算 / 结束' };
      const filters = `<div class="toolbar" id="usage-filter"><label>来源<select name="source"><option value="">全部</option><option value="legacy"${selected(usageFilters.source,'legacy')}>旧版在线租约</option><option value="desktop"${selected(usageFilters.source,'desktop')}>桌面离线授权</option></select></label><label>状态<select name="state"><option value="">全部</option><option value="open"${selected(usageFilters.state,'open')}>未关闭</option><option value="closed"${selected(usageFilters.state,'closed')}>已结算 / 结束</option></select></label></div>`;
      $('#content').innerHTML = heading('使用记录', '合并旧版租约与桌面结算记录；未关闭的桌面授权不代表在线直播。', filters) + panel('授权与结算', table(['账号', '来源', '设备标识', '授权时间', '已结算时长', '关闭 / 到期时间', '状态'], data.entries.map((x) => `<tr><td><strong>${esc(x.nickname)}</strong><small>${esc(x.loginId)}</small></td><td>${esc(sourceLabel[x.source] || x.source)}</td><td><code>${esc(x.deviceId.slice(0, 18))}…</code></td><td>${date(x.authorizedAt)}</td><td>${x.settled ? duration(x.usedSeconds) : '待结算'}</td><td>${date(x.closedAt || x.expiresAt)}</td><td><span class="badge ${x.status === 'closed' ? 'dim' : ''}">${esc(statusLabel[x.status] || x.status)}</span></td></tr>`)) + pagination());
    } else if (view === 'mail') {
      const data = await api(`/api/mail?limit=25&offset=${offset}`); total = data.total;
      $('#content').innerHTML = heading('邮件投递', '注册、密码重置、兑换收据与安全通知使用持久化队列，失败自动重试。', '<div class="toolbar"><button class="button secondary" data-action="test-mail">测试 SMTP</button><button class="button" data-action="retry-mail">立即重试</button></div>') + panel(data.configured ? 'SMTP 已配置 · SSL / TLS 证书校验开启' : 'SMTP 未配置，请检查服务器环境文件', table(['收件人', '主题', '入队时间', '投递状态', '次数', '下次重试 / 错误'], data.entries.map((x) => `<tr><td>${esc(x.recipient)}</td><td>${esc(x.subject)}</td><td>${date(x.createdAt)}</td><td><span class="badge ${x.sentAt ? '' : x.lastError ? 'warn' : 'dim'}">${x.sentAt ? '已发送' : x.lastError ? '等待重试' : '待发送'}</span></td><td>${esc(x.attempts)}</td><td>${x.sentAt ? date(x.sentAt) : date(x.nextAt)}${x.lastError ? `<small><br>${esc(x.lastError)}</small>` : ''}</td></tr>`)) + pagination());
    } else if (view === 'audit') {
      const data = await api(`/api/audit?limit=25&offset=${offset}`); total = data.total;
      $('#content').innerHTML = heading('操作审计', '保留账户、兑换码、权限、策略与管理员安全操作的时间线。') + panel('最近操作', table(['时间', '操作', '执行者', '对象', '详情'], data.entries.map((x) => `<tr><td>${date(x.at)}</td><td><code>${esc(x.action)}</code></td><td><small>${esc(x.actor)}</small></td><td><small>${esc(x.target || '—')}</small></td><td class="detail">${esc(x.detail)}</td></tr>`)) + pagination());
    } else if (Object.hasOwn(releaseViews, view)) {
      const data = await api(view === 'replay-releases' ? '/api/releases?channel=replay' : '/api/releases');
      $('#content').innerHTML = releasePage(view, data);
    } else if (view === 'announcement') {
      const result = await api('/api/announcements'); announcementRows = result.announcements || [];
      const selectedAnnouncement = announcementRows.find(item => item.id === announcementSelected);
      const isCreating = announcementCreating || announcementRows.length === 0;
      const a = isCreating ? { id: '', revision: 0, title: '', body: '', format: 'text', css: '', enabled: false, startsAt: null, endsAt: null, audience: 'all', targetTiers: [], rewardTier: null, rewardDays: null, claimLabel: '领取身份', receipts: { read: 0, claimed: 0 } } : selectedAnnouncement || announcementRows[0];
      announcementSelected = isCreating ? '' : a.id;
      const localDate = (value) => value ? new Date(value - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
      const options = Object.entries(labels).map(([value,label]) => `<option value="${value}"${selected(value,a.rewardTier)}>${label}</option>`).join('');
      const tiers = Object.entries(labels).map(([value,label]) => `<label class="announcement-tier"><input type="checkbox" name="targetTiers" value="${value}"${(a.targetTiers || []).includes(value) ? ' checked' : ''}${a.audience === 'tiers' ? '' : ' disabled'}>${label}</label>`).join('');
      const enabledAnnouncements = announcementRows.filter(item => item.enabled).length;
      const totalClaims = announcementRows.reduce((sum, item) => sum + (item.receipts?.claimed || 0), 0);
      const list = announcementRows.map(item => `<tr data-announcement-row="${esc(item.id)}"${item.id === a.id ? ' class="is-selected"' : ''}><td><strong>${esc(item.title || '未命名公告')}</strong><small>${esc(item.id)} · 修订 ${item.revision}</small></td><td>${item.audience === 'all' ? '所有账号' : item.audience === 'user' ? `单个账号 · ${esc(item.targetUser?.loginId || item.targetUserId)}` : `身份组 · ${item.targetTiers.map(tier => labels[tier]).join('、')}`}</td><td><span class="badge ${item.enabled ? '' : 'dim'}">${item.enabled ? '已启用' : '已隐藏'}</span><small>阅读 ${item.receipts.read} · 领取 ${item.receipts.claimed}</small></td><td>${date(item.startsAt)}<small>至 ${date(item.endsAt)}</small></td><td><button class="button secondary small" data-action="edit-announcement" data-id="${esc(item.id)}">编辑</button></td></tr>`);
      const targetFields = field('账号登录 ID 或邮箱', 'targetUser', a.targetUser?.loginId || '', 'text', `maxlength="254"${a.audience === 'user' ? ' required' : ' disabled'}`);
      const rewards = `<div class="form-grid"><label>领取身份（选填）<select name="rewardTier"><option value="">不发放身份</option>${options}</select></label>${field('身份有效天数（留空为长期）', 'rewardDays', a.rewardDays ?? '', 'number', 'min="1" max="3650"')}</div>${field('领取按钮文字', 'claimLabel', a.claimLabel || '领取身份', 'text', 'maxlength="32"')}`;
      const selectedCount = isCreating ? '新公告' : `正在编辑：${a.title || '未命名公告'}`;
      const summary = `<div class="announcement-stats"><div><span>公告总数</span><strong>${announcementRows.length}</strong></div><div><span>当前启用</span><strong>${enabledAnnouncements}</strong></div><div><span>身份领取</span><strong>${totalClaims}</strong></div><p>${esc(selectedCount)}<small>${isCreating ? '保存后会单独创建一条公告' : `修订 ${a.revision} · 阅读 ${a.receipts?.read || 0}`}</small></p></div>`;
      $('#content').innerHTML = heading('客户端公告', '分别创建和管理每条公告，可按账号或身份组定向，支持纯文本、Markdown 或 HTML，可选 CSS、显示期限和一次性身份领取。', `<button class="button" data-action="new-announcement">＋ 新建公告</button>`) + summary + panel('公告列表', table(['公告', '受众', '状态与回执', '显示时间', '操作'], list)) + `<div class="announcement-workspace">${panel(isCreating ? '新建公告' : '编辑公告', `<div class="panel-body"><form id="announcement-form" data-id="${esc(a.id)}" data-revision="${esc(a.revision)}"><label class="announcement-enable"><input type="checkbox" name="enabled"${a.enabled ? ' checked' : ''}> 向客户端显示此公告</label>${field('公告标题', 'title', a.title, 'text', 'maxlength="120" required')}<label>正文格式<select name="format" aria-label="正文格式"><option value="text"${selected(a.format,'text')}>纯文本</option><option value="markdown"${selected(a.format,'markdown')}>Markdown</option><option value="html"${selected(a.format,'html')}>HTML</option></select></label><label>公告正文<textarea name="body" maxlength="20000" rows="9" required>${esc(a.body)}</textarea></label><label>公告 CSS（可选）<textarea name="css" maxlength="10000" rows="5">${esc(a.css)}</textarea></label><label>受众<select name="audience"><option value="all"${selected('all',a.audience)}>所有登录账号</option><option value="user"${selected('user',a.audience)}>单个账号</option><option value="tiers"${selected('tiers',a.audience)}>身份组</option></select></label><div data-target-user${a.audience === 'user' ? '' : ' hidden'}>${targetFields}</div><fieldset data-target-tiers${a.audience === 'tiers' ? '' : ' hidden'}><legend>接收身份组</legend><div class="announcement-tier-list">${tiers}</div></fieldset>${rewards}<div class="form-grid">${field('开始显示时间（留空立即）', 'startsAt', localDate(a.startsAt), 'datetime-local')}${field('结束显示时间（留空不限期）', 'endsAt', localDate(a.endsAt), 'datetime-local')}</div><div class="form-actions">${a.id ? `<button type="button" class="button secondary" data-action="withdraw-announcement" data-id="${esc(a.id)}" data-revision="${esc(a.revision)}"${a.enabled ? '' : ' disabled'}>撤下公告</button>` : ''}<button class="button">${isCreating ? '创建公告' : '保存公告'}</button></div></form></div>`)}${panel('客户端预览', `<div class="panel-body"><p class="eyebrow">FLUENT STUDIO / NOTICE BUTTON</p><h2 id="announcement-preview-title">${esc(a.title || '公告标题')}</h2><div class="announcement-preview"><iframe id="announcement-preview-frame" title="公告正文预览" src="/announcement-preview.html" sandbox="allow-scripts" hidden></iframe><p id="announcement-preview-error" class="inline-error" hidden></p></div><p class="muted">当前修订：${a.revision} · ${a.enabled ? '已启用' : '已隐藏'} · 阅读 ${a.receipts?.read || 0} · 身份领取 ${a.receipts?.claimed || 0}<br>最近保存：${date(a.publishedAt)}</p></div>`)}</div>`;
      $('#announcement-preview-frame').addEventListener('load', () => scheduleAnnouncementPreview());
      scheduleAnnouncementPreview();
    } else if (view === 'security' && useSso) {
      $('#content').innerHTML = heading('账户安全', '在 ShamiroCloud 账户中心管理密码、动态验证码和恢复方式。') + '<p><a class="button" href="https://profile.shamirocloud.cn/#security">打开账户中心</a></p>';
    } else if (view === 'security') {
      $('#content').innerHTML = heading('账户安全', '更换管理密码与重新生成一次性恢复码均需要再次验证。') + `<div class="grid-2">${panel('修改管理密码', `<div class="panel-body"><form id="password-form">${field('当前密码', 'currentPassword', '', 'password', 'required autocomplete="current-password"')}${field('新密码（至少 12 个字符）', 'password', '', 'password', 'required minlength="12" maxlength="128" autocomplete="new-password"')}${field('当前动态验证码', 'code', '', 'text', 'required autocomplete="one-time-code"')}<button class="button">更新密码并退出全部管理会话</button></form></div>`)}${panel('重新生成恢复码', `<div class="panel-body"><p class="note warning">操作后原有恢复码全部失效。新恢复码只显示一次，请妥善保存。</p><form id="recovery-form">${field('管理员密码', 'password', '', 'password', 'required autocomplete="current-password"')}${field('当前动态验证码', 'code', '', 'text', 'required autocomplete="one-time-code"')}<button class="button secondary">生成新恢复码</button></form></div>`)}</div>`;
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    $('#content').innerHTML = `<div class="empty"><p>${esc(error.message)}</p><button class="button secondary" data-action="refresh-view">重试</button></div>`;
    toast(error.message, true);
  }
}
function editUser(id) {
  const u = userRows.find((row) => row.id === id); if (!u) return;
  modal(`管理账户 · ${u.loginId}`, `<form id="user-form" data-id="${esc(u.id)}"><p class="muted">${esc(u.email)}</p>${field('显示昵称', 'nickname', u.nickname, 'text', 'required maxlength="40"')}<div class="form-grid"><label>身份组<select name="tier">${Object.entries(labels).map(([value, label]) => `<option value="${value}"${selected(value, u.tier)}>${label}</option>`).join('')}</select></label>${field('预付余额（秒）', 'creditSeconds', Math.floor(u.creditSeconds), 'number', 'required min="0" max="315360000"')}${field('身份到期时间（留空为长期）', 'tierExpiresAt', u.tierExpiresAt ? new Date(u.tierExpiresAt - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '', 'datetime-local')}<label>账户状态<select name="disabled"><option value="false"${u.disabled ? '' : ' selected'}>正常</option><option value="true"${u.disabled ? ' selected' : ''}>已停用</option></select></label></div><p class="note">调整余额不会改变开发者周期已用时长；切换到开发者身份时开始新周期。停用账号会立即撤销全部客户端登录。</p><div class="form-actions"><button type="button" class="button danger" data-action="revoke-user" data-id="${esc(u.id)}">撤销全部登录</button><button class="button">保存调整</button></div></form>`);
}
function newCdks() {
  modal('生成兑换码', `<form id="cdk-form">
    <div class="form-grid"><label>兑换码类型<select name="kind">${Object.entries(cdkKinds).map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></label>
    ${field('生成数量', 'count', 1, 'number', 'min="1" max="500" required')}</div>
    <fieldset class="form-grid cdk-fields" data-cdk-kind="time">${field('增加时长（秒）', 'seconds', 3600, 'number', 'min="1" max="315360000" required')}<p class="note cdk-time-preview">每个兑换码增加 01:00:00</p></fieldset>
    <fieldset class="form-grid cdk-fields" data-cdk-kind="role" disabled hidden><label>身份组<select name="tier">${Object.entries(labels).map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}</select></label>
    ${field('身份有效天数（留空为长期）', 'roleDays', '', 'number', 'min="1" max="3650"')}</fieldset>
    ${field('兑换截止时间（留空为不限期）', 'expiresAt', '', 'datetime-local')}
    <p class="note warning">每次生成会创建一个新批次。完整码仅在生成后显示一次，请及时下载或复制。</p>
    <div class="form-actions"><button type="button" class="button secondary" data-action="close-modal">取消</button><button class="button">生成并显示 CDK</button></div>
  </form>`);
}

// 从批次进入明细时保存批次列表的分页位置，便于返回原页。明细从第一页加载。
function openCdkRecords(batch = '') {
  if (cdkFilters.mode === 'batches') cdkFilters.batchOffset = offset;
  Object.assign(cdkFilters, { mode: 'records', batch, search: '', status: '', kind: '' });
  return renderView('cdks');
}

$('#modal').addEventListener('close', () => {
  if (!$('#modal').open) $('#modal-content').replaceChildren();
});
$('#modal').addEventListener('cancel', (event) => {
  if ($('#modal').querySelector('#cdk-form button[type=submit]:disabled, #cdk-form button:not([type]):disabled, [data-action=confirm-revoke-cdk]:disabled')) event.preventDefault();
});

document.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-action],[data-view]'); if (!target) return;
  if (target.dataset.view) return void renderView(target.dataset.view);
  const action = target.dataset.action;
  try {
    if (action === 'close-modal' && !$('#modal').querySelector('#cdk-form button:not([type]):disabled, [data-action=confirm-revoke-cdk]:disabled')) $('#modal').close();
    if (action === 'logout') { const result = await api('/api/auth/logout', { method: 'POST', body: {} }); csrf = ''; if (result.logoutUrl) location.assign(result.logoutUrl); else showLogin(); }
    if (action === 'prev' && offset > 0) { offset -= 25; await renderView(currentView, true); }
    if (action === 'next' && offset + 25 < total) { offset += 25; await renderView(currentView, true); }
    if (action === 'edit-user') editUser(target.dataset.id);
    if (action === 'edit-release-notes') editReleaseNotes(target.dataset.id);
    if (action === 'send-personal-gifts') {
      if (!selectedGiftUsers.size) return;
      target.disabled = true;
      const result = await api('/api/gifts/grants', { method: 'POST', body: { userIds: [...selectedGiftUsers] } });
      selectedGiftUsers.clear(); toast(`已向 ${result.grants.length} 个账号发放`); await renderView('gifts');
    }
    if (action === 'new-cdks') newCdks();
    if (action === 'refresh-view') await renderView(currentView, true);
    if (action === 'cdk-batches' && cdkFilters.mode !== 'batches') {
      Object.assign(cdkFilters, { mode: 'batches', batch: '', search: '', status: '', kind: '' });
      offset = cdkFilters.batchOffset;
      await renderView('cdks', true);
    }
    if (action === 'cdk-records' && (cdkFilters.mode !== 'records' || cdkFilters.batch)) await openCdkRecords();
    if (action === 'cdk-batch') { if ($('#modal').open) $('#modal').close(); await openCdkRecords(target.dataset.id); }
    if (action === 'cdk-clear') await openCdkRecords(cdkFilters.batch);
    if (action === 'revoke-user') { await api(`/api/users/${target.dataset.id}/revoke`, { method: 'POST', body: {} }); toast('已撤销该账号全部登录和授权会话'); $('#modal').close(); await renderView('users', true); }
    if (action === 'revoke-cdk') modal('撤销兑换码', `<p class="muted"><code>${esc(target.dataset.preview)}</code> 撤销后将无法兑换。</p><div class="form-actions"><button class="button secondary" data-action="close-modal">取消</button><button class="button danger" data-action="confirm-revoke-cdk" data-id="${esc(target.dataset.id)}">确认撤销</button></div>`);
    if (action === 'confirm-revoke-cdk') {
      target.disabled = true;
      try {
        await api(`/api/cdks/${encodeURIComponent(target.dataset.id)}/revoke`, { method: 'POST', body: {} });
        $('#modal').close(); toast('兑换码已撤销'); await renderView('cdks', true);
      } finally { target.disabled = false; }
    }
    if (action === 'retry-mail') { await api('/api/mail/retry', { method: 'POST', body: {} }); toast('已安排重试未投递邮件'); await renderView('mail', true); }
    if (action === 'test-mail') { target.disabled = true; const result = await api('/api/mail/test', { method: 'POST', body: {} }); toast(result.message); target.disabled = false; }
    if (action === 'download-codes') download(`fluent-studio-codes-${target.dataset.batch || Date.now()}.txt`, $('#result-codes').value);
    if (action === 'copy-cdks') {
      const codes = $('#result-codes');
      try { await navigator.clipboard.writeText(codes.value); toast('已复制全部兑换码'); }
      catch { codes.focus(); codes.select(); toast('兑换码已选中，可以手动复制'); }
    }
    if (action === 'setup-done') showLogin();
    if (action === 'forgot-password') showForgot();
    if (action === 'back-login') showLogin();
    if (action === 'send-admin-reset') {
      const email = $('#admin-reset-form input[name=email]'); if (!email.reportValidity()) return;
      const result = await api('/api/auth/forgot', { method: 'POST', body: { email: email.value } }); toast(result.message);
    }
    if (action === 'activate-release' || action === 'toggle-release') {
      const view = currentView, { label } = releaseViews[view];
      const route = `/api/releases/${encodeURIComponent(target.dataset.id)}`;
      target.disabled = true;
      if (action === 'activate-release') {
        await api(`${route}/activate`, { method: 'POST', body: {} });
        toast(`当前${label}发布版本已更新`);
      } else {
        const enabled = target.dataset.enabled === 'true';
        await api(route, { method: 'PATCH', body: { enabled } });
        toast(enabled ? `发布包已启用，可设为当前${label}` : `${label}发布包已停用`);
      }
      if (csrf && currentView === view) await renderView(view);
    }
    if (action === 'new-announcement') { announcementCreating = true; announcementSelected = ''; await renderView('announcement'); }
    if (action === 'edit-announcement') { announcementCreating = false; announcementSelected = target.dataset.id; await renderView('announcement'); }
    if (action === 'withdraw-announcement') { announcementCreating = false; await api(`/api/announcements/${encodeURIComponent(target.dataset.id)}`, { method: 'PATCH', body: { enabled: false, expectedRevision: Number(target.dataset.revision) } }); toast('客户端公告已撤下'); await renderView('announcement'); }
  } catch (error) { toast(error.message, true); target.disabled = false; }
});
document.addEventListener('submit', async (event) => {
  const form = event.target; event.preventDefault(); const data = formData(form); const submit = form.querySelector('button[type=submit],button:not([type])'); if (submit) submit.disabled = true;
  try {
    if (form.id === 'login-form') { const session = await api('/api/auth/login', { method: 'POST', body: data }); await showApp(session); }
    if (form.id === 'admin-reset-form') { await api('/api/auth/reset', { method: 'POST', body: data }); csrf = ''; showLogin(); toast('管理密码已重置，请重新登录'); }
    if (form.id === 'setup-form') {
      pendingSetup = await api('/api/setup/prepare', { method: 'POST', body: data });
      $('#auth').innerHTML = `<div class="auth-card"><p class="eyebrow">TWO-FACTOR AUTHENTICATION</p><h1>绑定验证器</h1><p class="muted">用 Google Authenticator 扫描二维码。也可手动添加密钥，同时输入发送到管理员邮箱的验证码。</p><img class="qr" alt="Google Authenticator 绑定二维码" src="${esc(pendingSetup.qr)}"><div class="secret">${esc(pendingSetup.secret)}</div><form id="setup-complete-form">${field('Google Authenticator 动态验证码', 'code', '', 'text', 'required inputmode="numeric" pattern="[0-9]{6}" autocomplete="one-time-code"')}${field('管理员邮箱验证码', 'emailCode', '', 'text', 'required inputmode="numeric" pattern="[0-9]{6}"')}<button class="button wide">完成初始化</button></form></div>`;
    }
    if (form.id === 'setup-complete-form') { const result = await api('/api/setup/complete', { method: 'POST', body: { ...data, setupId: pendingSetup.setupId } }); pendingSetup = null; recoveryResult(result.recoveryCodes, true); }
    if (form.id === 'search-form') { search = data.search; await renderView('users'); }
    if (form.id === 'cdk-search') {
      if (cdkFilters.mode === 'batches') cdkFilters.batchOffset = offset;
      if (cdkFilters.mode === 'batches' && !data.search.trim()) return;
      Object.assign(cdkFilters, { mode: 'records', search: data.search.trim() || (form.dataset.exact ? cdkFilters.search : ''), status: data.status || '', kind: data.kind || '' });
      form.elements.search.value = '';
      await renderView('cdks');
    }
    if (form.id === 'announcement-form') {
      const body = { title: data.title, body: data.body, format: data.format, css: data.css, enabled: data.enabled === 'on', audience: data.audience, targetUser: data.targetUser, targetTiers: new FormData(form).getAll('targetTiers'), rewardTier: data.rewardTier || null, rewardDays: data.rewardDays ? Number(data.rewardDays) : null, claimLabel: data.claimLabel, startsAt: data.startsAt ? new Date(data.startsAt).getTime() : null, endsAt: data.endsAt ? new Date(data.endsAt).getTime() : null, expectedRevision: Number(form.dataset.revision) };
      const route = form.dataset.id ? `/api/announcements/${encodeURIComponent(form.dataset.id)}` : '/api/announcements';
      const saved = await api(route, { method: form.dataset.id ? 'PATCH' : 'POST', body });
      announcementSelected = saved.id;
      announcementCreating = false;
      await renderView('announcement');
      toast(body.enabled ? '公告已保存并启用' : '公告已保存');
    }
    if (form.id === 'release-notes-form') {
      await api(`/api/releases/${encodeURIComponent(form.dataset.id)}/notes`, { method: 'PATCH', body: { notes: data.notes, expectedNotes: form.dataset.expected } });
      $('#modal').close(); toast('更新说明已保存并重新签名'); await renderView(currentView);
    }
    if (form.id === 'gift-user-search') { giftSearch = data.search.trim(); await renderView('gifts'); }
    if (form.id === 'gift-broadcast-form') {
      await api('/api/gifts/broadcast', { method: 'PATCH', body: { enabled: data.enabled === 'on' } });
      toast(data.enabled === 'on' ? '全体发放已开启，新一轮发放已创建' : '全体发放已关闭'); await renderView('gifts');
    }
    if (form.id === 'policy-form') { for (const key in data) data[key] = Number(data[key]); await api('/api/policy', { method: 'PATCH', body: data }); toast('服务器策略已保存，客户端将在下次授权同步读取'); await renderView('policy'); }
    if (form.id === 'user-form') {
      const body = { nickname: data.nickname, tier: data.tier, creditSeconds: Number(data.creditSeconds), disabled: data.disabled === 'true', tierExpiresAt: data.tierExpiresAt ? new Date(data.tierExpiresAt).getTime() : null };
      await api(`/api/users/${form.dataset.id}`, { method: 'PATCH', body }); $('#modal').close(); toast('账户权益已保存，并已排队发送通知邮件'); await renderView('users', true);
    }
    if (form.id === 'cdk-form') {
      const body = {
        kind: data.kind, count: Number(data.count), expiresAt: data.expiresAt ? new Date(data.expiresAt).getTime() : null,
        ...(data.kind !== 'role' ? { seconds: Number(data.seconds) } : {}),
        ...(data.kind !== 'time' ? { tier: data.tier, roleDays: data.roleDays ? Number(data.roleDays) : null } : {}),
      };
      const result = await api('/api/cdks', { method: 'POST', body }); $('#modal').close();
      Object.assign(cdkFilters, { mode: 'batches', batch: '', search: '', status: '', kind: '', batchOffset: 0 });
      const batch = esc(result.batchId);
      modal(`CDK 已生成 · ${result.codes.length} 个`, `<p>${cdkBenefit(body)}</p><p class="note warning">批次 <code>${batch.slice(0, 8)}</code>。完整码仅显示这一次，关闭前请下载或复制。</p>
        <textarea id="result-codes" class="copy-result" aria-label="本批次兑换码" readonly>${esc(result.codes.join('\n'))}</textarea>
        <div class="form-actions cdk-result-actions"><button class="text-button" data-action="cdk-batch" data-id="${batch}">查看批次</button><button class="button secondary" data-action="copy-cdks">复制全部</button><button class="button secondary" data-action="download-codes" data-batch="${batch}">下载兑换码</button><button class="button" data-action="close-modal">完成</button></div>`);
      await renderView('cdks');
    }
    if (form.id === 'password-form') { await api('/api/security/password', { method: 'POST', body: data }); csrf = ''; showLogin(); toast('管理员密码已更新，请重新登录'); }
    if (form.id === 'recovery-form') { const result = await api('/api/security/recovery-codes', { method: 'POST', body: data }); recoveryResult(result.codes); form.reset(); }
  } catch (error) { toast(error.message, true); }
  finally { if (submit) submit.disabled = false; }
});
document.addEventListener('input', (event) => {
  if (event.target.matches('#cdk-form [name=seconds]')) $('.cdk-time-preview').textContent = `每个兑换码增加 ${duration(Math.max(0, Number(event.target.value)))}`;
  const form = event.target.closest('#announcement-form'); if (!form) return;
  $('#announcement-preview-title').textContent = form.elements.title.value || '公告标题';
  scheduleAnnouncementPreview();
});
document.addEventListener('change', (event) => {
  if (event.target.matches('#usage-filter select')) { usageFilters[event.target.name] = event.target.value; void renderView('usage'); return; }
  if (event.target.matches('#announcement-form [name=format]')) { scheduleAnnouncementPreview(); return; }
  if (event.target.matches('#announcement-form [name=audience]')) {
    const form = event.target.form, value = event.target.value;
    const userFields = form.querySelector('[data-target-user]'), tiersFieldset = form.querySelector('[data-target-tiers]');
    userFields.hidden = value !== 'user'; userFields.querySelector('input').disabled = value !== 'user'; userFields.querySelector('input').required = value === 'user';
    tiersFieldset.hidden = value !== 'tiers'; tiersFieldset.querySelectorAll('input').forEach(input => { input.disabled = value !== 'tiers'; }); return;
  }
  if (event.target.matches('[data-gift-user]')) {
    const id = event.target.dataset.giftUser;
    if (event.target.checked) selectedGiftUsers.add(id); else selectedGiftUsers.delete(id);
    const count = $('#gift-selected-count'); if (count) count.textContent = `已选择 ${selectedGiftUsers.size} 个账号`;
    const button = document.querySelector('[data-action=send-personal-gifts]'); if (button) button.disabled = !selectedGiftUsers.size;
    return;
  }
  if (!event.target.matches('#cdk-form [name=kind]')) return;
  document.querySelectorAll('[data-cdk-kind]').forEach((fieldset) => {
    fieldset.hidden = fieldset.disabled = event.target.value !== 'combo' && fieldset.dataset.cdkKind !== event.target.value;
  });
});
(async () => { try { const state = await api('/api/setup/status'); useSso = state.sso; onlySso = state.ssoOnly; if (!state.initialized) showSetup(); else { try { await showApp(await api('/api/session')); } catch { showLogin(); } } } catch (error) { $('#auth').innerHTML = `<div class="auth-card"><h1>暂时无法连接</h1><p class="muted">${esc(error.message)}</p><button class="button" data-action="reload">重新打开页面</button></div>`; document.querySelector('[data-action=reload]')?.addEventListener('click', () => location.reload()); } })();
// love u,thank u.
