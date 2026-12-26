const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let useSso = false, onlySso = false;
const views = { overview: '运行概览', users: '账户管理', policy: '登录策略', mail: '邮件投递', releases: '主机 LTS 版本发布', 'replay-releases': '副机 Replay 版本发布', announcement: '客户端公告', diagnostics: '性能诊断', audit: '操作审计', security: '账户安全' };
const releaseViews = { releases: { channel: 'lts', label: '主机 LTS' }, 'replay-releases': { channel: 'replay', label: '副机 Replay' } };
let csrf = '', currentView = 'overview', offset = 0, total = 0, search = '', userRows = [], pendingSetup = null, releaseRows = [], announcementRows = [], announcementSelected = '', announcementCreating = false;
let viewController;
const date = (value) => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—';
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
  if (!keepPage) offset = 0; currentView = view;
  $('#breadcrumb').textContent = views[view];
  document.querySelectorAll('.sidebar [data-view]').forEach((el) => {
    el.classList.toggle('selected', el.dataset.view === view);
    if (el.dataset.view === view) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  $('#content').innerHTML = '<div class="loading" role="status">正在读取服务器数据…</div>';
  try {
    if (view === 'overview') { const data=await api('/api/summary'); $('#content').innerHTML=heading('运行概览','账户、云同步与邮件服务。')+'<div class="metrics">'+[[data.users,'注册账户'],[data.activeSessions,'有效登录'],[data.disabledUsers,'已停用账户'],[data.mailPending,'待投递邮件']].map(([n,label])=>'<div class="metric"><span>'+label+'</span><strong>'+esc(n)+'</strong></div>').join('')+'</div>'+panel('访问方式','<div class="panel-body"><p>软件免费开源，无版本与使用时长限制。</p><p>登录用于云同步与团队协作，管理操作继续保留身份验证与审计。</p></div>'); } else if (view === 'users') { const data=await api('/api/users?limit=25&offset='+offset+'&q='+encodeURIComponent(search)); userRows=data.users;total=data.total; $('#content').innerHTML=heading('账户管理','管理资料、账户状态和登录。','<form id="search-form" class="toolbar"><input name="search" placeholder="搜索 ID / 邮箱 / 昵称" value="'+esc(search)+'"><button class="button secondary">搜索</button></form>')+panel('全部账户',table(['账户','邮箱','状态','创建时间','操作'],userRows.map(u=>'<tr><td><strong>'+esc(u.nickname)+'</strong><small>'+esc(u.loginId)+'</small></td><td>'+esc(u.email)+'</td><td>'+(u.disabled?'已停用':'正常')+'</td><td>'+date(u.createdAt)+'</td><td><button class="button secondary small" data-action="edit-user" data-id="'+esc(u.id)+'">管理</button></td></tr>'))+pagination()); } else if (view === 'gifts') { throw new Error('此功能已停用'); } else if (view === 'diagnostics') {
      const { renderDiagnostics } = await import('/diagnostics.mjs?v=2');
      controller.signal.throwIfAborted();
      await renderDiagnostics($('#content'), requestApi, controller.signal);
    } else if (view === 'cdks') { throw new Error('此功能已停用'); } else if (view === 'policy') { const data=await api('/api/policy'); $('#content').innerHTML=heading('登录策略','设置云端登录有效期。')+panel('会话有效期','<form id="policy-form" class="panel-body">'+field('登录有效天数','sessionDays',data.sessionDays,'number','required min="1" max="365"')+'<button class="button">保存</button></form>'); } else if (view === 'usage') { throw new Error('此功能已停用'); } else if (view === 'mail') {
      const data = await api(`/api/mail?limit=25&offset=${offset}`); total = data.total;
      $('#content').innerHTML = heading('邮件投递', '注册、密码重置、兑换收据与安全通知使用持久化队列，失败自动重试。', '<div class="toolbar"><button class="button secondary" data-action="test-mail">测试 SMTP</button><button class="button" data-action="retry-mail">立即重试</button></div>') + panel(data.configured ? 'SMTP 已配置 · SSL / TLS 证书校验开启' : 'SMTP 未配置，请检查服务器环境文件', table(['收件人', '主题', '入队时间', '投递状态', '次数', '下次重试 / 错误'], data.entries.map((x) => `<tr><td>${esc(x.recipient)}</td><td>${esc(x.subject)}</td><td>${date(x.createdAt)}</td><td><span class="badge ${x.sentAt ? '' : x.lastError ? 'warn' : 'dim'}">${x.sentAt ? '已发送' : x.lastError ? '等待重试' : '待发送'}</span></td><td>${esc(x.attempts)}</td><td>${x.sentAt ? date(x.sentAt) : date(x.nextAt)}${x.lastError ? `<small><br>${esc(x.lastError)}</small>` : ''}</td></tr>`)) + pagination());
    } else if (view === 'audit') {
      const data = await api(`/api/audit?limit=25&offset=${offset}`); total = data.total;
      $('#content').innerHTML = heading('操作审计', '记录账户、云同步和管理操作。') + panel('最近操作', table(['时间', '操作', '执行者', '对象', '详情'], data.entries.map((x) => `<tr><td>${date(x.at)}</td><td><code>${esc(x.action)}</code></td><td><small>${esc(x.actor)}</small></td><td><small>${esc(x.target || '—')}</small></td><td class="detail">${esc(x.detail)}</td></tr>`)) + pagination());
    } else if (Object.hasOwn(releaseViews, view)) {
      const data = await api(view === 'replay-releases' ? '/api/releases?channel=replay' : '/api/releases');
      $('#content').innerHTML = releasePage(view, data);
    } else if (view === 'announcement') {
      const result = await api('/api/announcements'); announcementRows = result.announcements || [];
      const selectedAnnouncement = announcementRows.find(item => item.id === announcementSelected);
      const isCreating = announcementCreating || announcementRows.length === 0;
      const a = isCreating ? { id: '', revision: 0, title: '', body: '', format: 'text', css: '', enabled: false, startsAt: null, endsAt: null, audience: 'all', receipts: { read: 0, claimed: 0 } } : selectedAnnouncement || announcementRows[0];
      announcementSelected = isCreating ? '' : a.id;
      const localDate = (value) => value ? new Date(value - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
      const enabledAnnouncements = announcementRows.filter(item => item.enabled).length;
      const totalClaims = announcementRows.reduce((sum, item) => sum + (item.receipts?.claimed || 0), 0);
      const list = announcementRows.map(item => `<tr data-announcement-row="${esc(item.id)}"${item.id === a.id ? ' class="is-selected"' : ''}><td><strong>${esc(item.title || '未命名公告')}</strong><small>${esc(item.id)} · 修订 ${item.revision}</small></td><td>${item.audience === 'all' ? '所有账号' : item.audience === 'user' ? `单个账号 · ${esc(item.targetUser?.loginId || item.targetUserId)}` : '待重新选择'}</td><td><span class="badge ${item.enabled ? '' : 'dim'}">${item.enabled ? '已启用' : '已隐藏'}</span><small>阅读 ${item.receipts.read} · 领取 ${item.receipts.claimed}</small></td><td>${date(item.startsAt)}<small>至 ${date(item.endsAt)}</small></td><td><button class="button secondary small" data-action="edit-announcement" data-id="${esc(item.id)}">编辑</button></td></tr>`);
      const targetFields = field('账号登录 ID 或邮箱', 'targetUser', a.targetUser?.loginId || '', 'text', `maxlength="254"${a.audience === 'user' ? ' required' : ' disabled'}`);
      const rewards = '';
      const selectedCount = isCreating ? '新公告' : `正在编辑：${a.title || '未命名公告'}`;
      const summary = `<div class="announcement-stats"><div><span>公告总数</span><strong>${announcementRows.length}</strong></div><div><span>当前启用</span><strong>${enabledAnnouncements}</strong></div><div><span>历史回执</span><strong>${totalClaims}</strong></div><p>${esc(selectedCount)}<small>${isCreating ? '保存后会单独创建一条公告' : `修订 ${a.revision} · 阅读 ${a.receipts?.read || 0}`}</small></p></div>`;
      $('#content').innerHTML = heading('客户端公告', '创建、预览和发布公告。支持纯文本、Markdown、HTML、CSS 与显示期限。', `<button class="button" data-action="new-announcement">＋ 新建公告</button>`) + summary + panel('公告列表', table(['公告', '受众', '状态与回执', '显示时间', '操作'], list)) + `<div class="announcement-workspace">${panel(isCreating ? '新建公告' : '编辑公告', `<div class="panel-body"><form id="announcement-form" data-id="${esc(a.id)}" data-revision="${esc(a.revision)}"><label class="announcement-enable"><input type="checkbox" name="enabled"${a.enabled ? ' checked' : ''}> 向客户端显示此公告</label>${field('公告标题', 'title', a.title, 'text', 'maxlength="120" required')}<label>正文格式<select name="format" aria-label="正文格式"><option value="text"${selected(a.format,'text')}>纯文本</option><option value="markdown"${selected(a.format,'markdown')}>Markdown</option><option value="html"${selected(a.format,'html')}>HTML</option></select></label><label>公告正文<textarea name="body" maxlength="20000" rows="9" required>${esc(a.body)}</textarea></label><label>公告 CSS（可选）<textarea name="css" maxlength="10000" rows="5">${esc(a.css)}</textarea></label><label>受众<select name="audience">${['all','user'].includes(a.audience) ? '' : '<option value="" selected disabled>请选择受众</option>'}<option value="all"${selected('all',a.audience)}>所有登录账号</option><option value="user"${selected('user',a.audience)}>单个账号</option></select></label><div data-target-user${a.audience === 'user' ? '' : ' hidden'}>${targetFields}</div>${rewards}<div class="form-grid">${field('开始显示时间（留空立即）', 'startsAt', localDate(a.startsAt), 'datetime-local')}${field('结束显示时间（留空不限期）', 'endsAt', localDate(a.endsAt), 'datetime-local')}</div><div class="form-actions">${a.id ? `<button type="button" class="button secondary" data-action="withdraw-announcement" data-id="${esc(a.id)}" data-revision="${esc(a.revision)}"${a.enabled ? '' : ' disabled'}>撤下公告</button>` : ''}<button class="button">${isCreating ? '创建公告' : '保存公告'}</button></div></form></div>`)}${panel('客户端预览', `<div class="panel-body"><p class="eyebrow">FLUENT STUDIO / NOTICE BUTTON</p><h2 id="announcement-preview-title">${esc(a.title || '公告标题')}</h2><div class="announcement-preview"><iframe id="announcement-preview-frame" title="公告正文预览" src="/announcement-preview.html" sandbox="allow-scripts" hidden></iframe><p id="announcement-preview-error" class="inline-error" hidden></p></div><p class="muted">当前修订：${a.revision} · ${a.enabled ? '已启用' : '已隐藏'} · 阅读 ${a.receipts?.read || 0} · 历史回执 ${a.receipts?.claimed || 0}<br>最近保存：${date(a.publishedAt)}</p></div>`)}</div>`;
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
function editUser(id) { const u=userRows.find(row=>row.id===id); if(!u)return; modal('管理账户 · '+u.loginId, '<form id="user-form" data-id="'+esc(u.id)+'"><p class="muted">'+esc(u.email)+'</p>'+field('显示昵称','nickname',u.nickname,'text','required maxlength="40"')+'<label>账户状态<select name="disabled"><option value="false"'+(!u.disabled?' selected':'')+'>正常</option><option value="true"'+(u.disabled?' selected':'')+'>已停用</option></select></label><p class="note">停用账户会撤销登录。本地软件功能仍可使用。</p><div class="form-actions"><button type="button" class="button danger" data-action="revoke-user" data-id="'+esc(u.id)+'">撤销全部登录</button><button class="button">保存</button></div></form>'); }

$('#modal').addEventListener('close', () => {
  if (!$('#modal').open) $('#modal-content').replaceChildren();
});
$('#modal').addEventListener('cancel', (event) => {
});

document.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-action],[data-view]'); if (!target) return;
  if (target.dataset.view) return void renderView(target.dataset.view);
  const action = target.dataset.action;
  try {
    if (action === 'close-modal') $('#modal').close();
    if (action === 'logout') { const result = await api('/api/auth/logout', { method: 'POST', body: {} }); csrf = ''; if (result.logoutUrl) location.assign(result.logoutUrl); else showLogin(); }
    if (action === 'prev' && offset > 0) { offset -= 25; await renderView(currentView, true); }
    if (action === 'next' && offset + 25 < total) { offset += 25; await renderView(currentView, true); }
    if (action === 'edit-user') editUser(target.dataset.id);
    if (action === 'edit-release-notes') editReleaseNotes(target.dataset.id);
    if (action === 'refresh-view') await renderView(currentView, true);
    if (action === 'revoke-user') { await api(`/api/users/${target.dataset.id}/revoke`, { method: 'POST', body: {} }); toast('已撤销该账号全部登录'); $('#modal').close(); await renderView('users', true); }
    if (action === 'retry-mail') { await api('/api/mail/retry', { method: 'POST', body: {} }); toast('已安排重试未投递邮件'); await renderView('mail', true); }
    if (action === 'test-mail') { target.disabled = true; const result = await api('/api/mail/test', { method: 'POST', body: {} }); toast(result.message); target.disabled = false; }
    if (action === 'download-codes') download(`fluent-studio-codes-${target.dataset.batch || Date.now()}.txt`, $('#result-codes').value);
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
    if (form.id === 'announcement-form') {
      const body = { title: data.title, body: data.body, format: data.format, css: data.css, enabled: data.enabled === 'on', audience: data.audience, targetUser: data.targetUser, startsAt: data.startsAt ? new Date(data.startsAt).getTime() : null, endsAt: data.endsAt ? new Date(data.endsAt).getTime() : null, expectedRevision: Number(form.dataset.revision) };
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
    if (form.id === 'policy-form') { await api('/api/policy',{method:'PATCH',body:{sessionDays:Number(data.sessionDays)}});toast('登录策略已保存');await renderView('policy'); }
    if (form.id === 'user-form') { await api('/api/users/'+form.dataset.id,{method:'PATCH',body:{nickname:data.nickname,disabled:data.disabled==='true'}});$('#modal').close();toast('账户已保存');await renderView('users',true); }
    if (form.id === 'password-form') { await api('/api/security/password', { method: 'POST', body: data }); csrf = ''; showLogin(); toast('管理员密码已更新，请重新登录'); }
    if (form.id === 'recovery-form') { const result = await api('/api/security/recovery-codes', { method: 'POST', body: data }); recoveryResult(result.codes); form.reset(); }
  } catch (error) { toast(error.message, true); }
  finally { if (submit) submit.disabled = false; }
});
document.addEventListener('input', (event) => {
  const form = event.target.closest('#announcement-form'); if (!form) return;
  $('#announcement-preview-title').textContent = form.elements.title.value || '公告标题';
  scheduleAnnouncementPreview();
});
document.addEventListener('change', (event) => {
  if (event.target.matches('#announcement-form [name=format]')) { scheduleAnnouncementPreview(); return; }
  if (event.target.matches('#announcement-form [name=audience]')) {
    const form = event.target.form, value = event.target.value;
    const userFields = form.querySelector('[data-target-user]');
    userFields.hidden = value !== 'user'; userFields.querySelector('input').disabled = value !== 'user'; userFields.querySelector('input').required = value === 'user';
  }
});
(async () => { try { const state = await api('/api/setup/status'); useSso = state.sso; onlySso = state.ssoOnly; if (!state.initialized) showSetup(); else { try { await showApp(await api('/api/session')); } catch { showLogin(); } } } catch (error) { $('#auth').innerHTML = `<div class="auth-card"><h1>暂时无法连接</h1><p class="muted">${esc(error.message)}</p><button class="button" data-action="reload">重新打开页面</button></div>`; document.querySelector('[data-action=reload]')?.addEventListener('click', () => location.reload()); } })();
// love u,thank u.
