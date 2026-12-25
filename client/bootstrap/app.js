"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  const tierNames = { personal: "个人版", professional: "专业版", developer: "开发者版", flagship: "旗舰版" };
  let state = null, currentView = null, busy = false, flight = null, lastFocus = null, receivedAt = performance.now();
  let verificationEmail = "", resetEmail = "", toastTimer;
  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
  const duration = (seconds) => {
    if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "--:--:--";
    const value = Math.max(0, Math.floor(seconds));
    return `${String(Math.floor(value / 3600)).padStart(2, "0")}:${String(Math.floor(value / 60) % 60).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
  };
  function notice(text, good = false) {
    $("feedback").textContent = text;
    $("feedback").classList.toggle("success", good);
    $("feedback").hidden = !text;
    $("feedback").setAttribute("role", good ? "status" : "alert");
  }
  function toast(text) { $("toast").textContent = text; $("toast").hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $("toast").hidden = true; }, 5500); }
  function elapsed() { return Math.max(0, (performance.now() - receivedAt) / 1000); }
  function resetNote(usage) {
    if (state?.user?.tier !== "developer" || !usage?.resetAt || !usage.serverNow) return "";
    return `${duration((usage.resetAt - usage.serverNow) / 1000 - elapsed())} 后重置`;
  }
  // 用最后一次服务器快照渲染账号状态，本地只推算两次轮询之间的显示时间。
  function renderState() {
    const user = state?.user, usage = state?.usage;
    $("nickname").textContent = user?.nickname || "点击登录或注册";
    $("tier").textContent = user ? tierNames[user.tier] || user.tier : "开启你的转播工作空间";
    $("identity-button").setAttribute("aria-label", user ? "查看账号信息" : "点击登录或注册");
    $("settings-button").hidden = !user;
    $("quota").hidden = !user;
    $("secondary-action").hidden = !user;
    $("service-error").hidden = !state?.error;
    $("service-error").textContent = state?.error || "";
    $("retry-button").hidden = !state?.error;
    $("engine-label").textContent = "本地引擎已就绪";
    if (user) {
      const unlimited = usage?.unlimited || user.tier === "flagship";
      const hasTime = Number(usage?.remainingSeconds) > 0 || unlimited;
      $("remaining").textContent = unlimited ? "不限时" : duration(usage?.remainingSeconds);
      $("reset-note").textContent = resetNote(usage);
      $("lock-title").textContent = state.error ? "正在等待云端授权" : Number(usage?.remainingSeconds) > 0 || unlimited ? "准备开启工作空间" : "可使用时长已用尽";
      $("lock-description").textContent = state.error ? "请检查网络连接。授权恢复后可重新开启工作空间，账号权益以服务器为准。" : Number(usage?.remainingSeconds) > 0 || unlimited ? usage?.reason || "账号已登录，请连接授权服务并开启本次使用会话。" : user.tier === "developer" ? "当前周期可用时长已用尽。等待下一周期恢复，或激活兑换码补充可用时长。" : "激活时长兑换码或版本兑换码，恢复节目预览与转播功能。";
      $("primary-action").textContent = !hasTime && !state.error ? "激活兑换码 ↗" : "开启工作空间 ↗";
      $("secondary-action").textContent = !hasTime && !state.error ? "重新检查权益" : "激活兑换码";
      $("primary-action").disabled = busy;
      $("usage-label").textContent = unlimited ? "旗舰版" : `本次 ${duration(usage?.sessionUsedSeconds)} / ${duration(usage?.totalSeconds)}${resetNote(usage) ? ` —— ${resetNote(usage)}` : ""}`;
    } else {
      $("lock-title").textContent = "登录后开启转播";
      $("lock-description").textContent = "请先登录或注册账号，验证可用时长后，工作空间与节目预览将自动解锁。";
      $("primary-action").textContent = "登录 / 注册 ↗";
      $("primary-action").disabled = busy;
      $("usage-label").textContent = "";
    }
    if (user && usage?.allowed && usage.leaseId && !state.error) location.replace("/");
  }
  // 启动页与导播界面交接前持续读取本地授权状态，错误会留在当前页。
  async function refresh() {
    if (flight) return flight;
    flight = (async () => {
      try {
        const response = await fetch("/api/account", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(5000) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "授权服务连接失败");
        state = data; receivedAt = performance.now();
      } catch (error) { state = { ...(state || {}), usage: { ...(state?.usage || {}), allowed: false }, error: error.message || "无法连接授权服务" }; }
      finally { flight = null; renderState(); }
      return state;
    })();
    return flight;
  }
  async function request(action, body, method = "POST") {
    const response = await fetch(`/api/account/${action}`, {
      method, credentials: "same-origin", headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(45000),
    });
    let data;
    try { data = await response.json(); } catch { throw new Error("授权服务返回了无效响应，请稍后重试"); }
    await refresh();
    if (!response.ok) throw new Error(data.error || data.message || "操作失败，请稍后重试");
    return data;
  }
  function field(name, label, options = {}) {
    return `<label class="field">${label}<input name="${name}" type="${options.type || "text"}" ${options.required === false ? "" : "required"} ${options.value ? `value="${escape(options.value)}"` : ""} ${options.placeholder ? `placeholder="${escape(options.placeholder)}"` : ""} ${options.min ? `minlength="${options.min}"` : ""} ${options.max ? `maxlength="${options.max}"` : ""} autocomplete="${options.autocomplete || "off"}" ${options.extra || ""} />${options.note ? `<small class="field-note">${options.note}</small>` : ""}</label>`;
  }
  const submitButton = (label) => `<button class="primary form-submit" type="submit">${label}</button>`;
  const authTabs = (selected) => `<div class="auth-tabs"><button type="button" data-view="login" class="${selected === "login" ? "active" : ""}">登录账号</button><button type="button" data-view="register" class="${selected === "register" ? "active" : ""}">创建账号</button></div>`;
  function open(view) {
    if (busy) return;
    lastFocus = document.activeElement;
    currentView = view;
    $("account-menu").hidden = true;
    $("settings-button").setAttribute("aria-expanded", "false");
    notice("");
    let title = "", intro = "", content = "", symbol = "N";
    if (view === "login") {
      title = "欢迎回来"; intro = "登录 Fluent 账号，连接你的专属转播工作空间。";
      content = authTabs(view) + `<form data-action="login">${field("loginId", "登录 ID / 邮箱", { max: 254, autocomplete: "username", placeholder: "输入登录 ID 或电子邮箱" })}${field("password", "密码", { type: "password", max: 128, autocomplete: "current-password", placeholder: "输入账号密码" })}${submitButton("登录账号")}</form><div class="form-links"><button class="text-button" data-view="forgot">忘记密码？</button><button class="text-button" data-view="verify">验证注册邮箱</button></div>`;
    } else if (view === "register") {
      title = "创建你的账号"; intro = "使用邮箱完成验证，昵称将显示在工作空间中。";
      content = authTabs(view) + `<form data-action="register">${field("loginId", "登录 ID", { min: 3, max: 32, autocomplete: "username", placeholder: "设置独立的登录 ID", note: "以字母开头，3–32 位字母、数字、下划线、点或短横线。", extra: 'pattern="[A-Za-z][A-Za-z0-9_.-]{2,31}"' })}${field("email", "电子邮箱", { type: "email", max: 254, autocomplete: "email", placeholder: "接收验证与账号通知" })}${field("nickname", "个人昵称", { max: 40, autocomplete: "nickname", placeholder: "工作空间显示的名字" })}${field("password", "设置密码", { type: "password", min: 12, max: 128, autocomplete: "new-password", placeholder: "至少 12 位", note: "建议使用字母、数字与符号组合。" })}${submitButton("发送注册验证码")}</form>`;
    } else if (view === "verify") {
      title = "验证你的邮箱"; intro = "输入邮件中的验证码，完成账号注册。"; symbol = "✉";
      content = `<form data-action="verify">${field("email", "注册邮箱", { type: "email", max: 254, autocomplete: "email", value: verificationEmail })}${field("code", "邮箱验证码", { min: 6, max: 6, autocomplete: "one-time-code", placeholder: "6 位数字验证码", extra: 'inputmode="numeric" pattern="[0-9]{6}"' })}${submitButton("验证并登录")}</form><div class="form-links"><button class="text-button" id="resend-button">重新发送验证码</button><button class="text-button" data-view="login">返回登录</button></div><p class="form-note">如未收到邮件，请检查垃圾邮件文件夹。验证码有效期以邮件说明为准。</p>`;
    } else if (view === "forgot") {
      title = "找回账号密码"; intro = "填写注册邮箱，我们会发送密码重置验证码。"; symbol = "✉";
      content = `<form data-action="forgot">${field("email", "注册邮箱", { type: "email", max: 254, autocomplete: "email", value: resetEmail })}${submitButton("发送重置验证码")}</form><div class="form-links"><button class="text-button" data-view="login">返回登录</button><button class="text-button" data-view="reset">已有验证码</button></div>`;
    } else if (view === "reset") {
      title = "设置新密码"; intro = "重置密码后，所有已登录会话都需要重新登录。"; symbol = "⌁";
      content = `<form data-action="reset">${field("email", "注册邮箱", { type: "email", max: 254, autocomplete: "email", value: resetEmail })}${field("code", "邮箱验证码", { min: 6, max: 6, autocomplete: "one-time-code", placeholder: "6 位数字验证码", extra: 'inputmode="numeric" pattern="[0-9]{6}"' })}${field("password", "新密码", { type: "password", min: 12, max: 128, autocomplete: "new-password", placeholder: "至少 12 位" })}${submitButton("重置密码")}</form><div class="form-links"><button class="text-button" data-view="forgot">重新获取验证码</button><button class="text-button" data-view="login">返回登录</button></div>`;
    } else if (view === "redeem") {
      if (!state?.user) return open("login");
      title = "激活兑换码"; intro = "兑换使用时长或版本权益，成功后将发送邮件回执。"; symbol = "◇";
      content = `<form data-action="redeem">${field("code", "兑换码 / CDK", { max: 160, placeholder: "输入完整兑换码", extra: 'spellcheck="false"' })}${submitButton("确认激活")}</form><p class="form-note">每个兑换码仅可使用一次。权益类型、可使用时长与重置周期均以服务器为准。</p>`;
    } else if (view === "profile") {
      const user = state?.user;
      if (!user) return open("login");
      title = "个人资料"; intro = "个人昵称用于工作空间展示，与登录 ID、邮箱分别独立。"; symbol = "♙";
      content = `<div class="details"><div class="detail"><span>登录 ID</span><b>${escape(user.loginId)}</b></div><div class="detail"><span>电子邮箱</span><b>${escape(user.email)}</b></div><div class="detail"><span>当前版本</span><b>${escape(tierNames[user.tier] || user.tier)}</b></div></div><form data-action="profile">${field("nickname", "个人昵称", { max: 40, autocomplete: "nickname", value: user.nickname })}${submitButton("保存昵称")}</form><div class="form-links"><button class="text-button" data-view="redeem">激活兑换码</button><button class="text-button" data-view="forgot">修改 / 重置密码</button></div>`;
    }
    $("dialog-title").textContent = title; $("dialog-intro").textContent = intro; $("dialog-symbol").textContent = symbol;
    $("dialog-content").innerHTML = content; $("dialog-backdrop").hidden = false;
    setTimeout(() => $("dialog-content").querySelector("input")?.focus(), 0);
  }
  function close() { if (busy) return; $("dialog-backdrop").hidden = true; $("dialog-content").replaceChildren(); notice(""); currentView = null; lastFocus?.focus(); }
  function setBusy(next) {
    busy = next;
    $("dialog-content").querySelectorAll("input,button").forEach((item) => { item.disabled = next; });
    $("dialog-close").disabled = next;
    $("primary-action").disabled = next;
    $("secondary-action").disabled = next;
    $("logout-button").disabled = next;
    $("dialog-backdrop").setAttribute("aria-busy", String(next));
  }
  async function run(action) {
    if (busy) return;
    setBusy(true); notice("");
    try { await action(); }
    catch (error) { if (currentView) notice(error.message || "操作失败，请稍后重试"); else toast(error.message || "操作失败，请稍后重试"); }
    finally { setBusy(false); }
  }
  document.addEventListener("click", (event) => {
    const viewButton = event.target.closest("[data-view]");
    if (viewButton) open(viewButton.dataset.view);
    const windowButton = event.target.closest("[data-window]");
    if (windowButton && window.desktop) window.desktop.invoke(windowButton.dataset.window).catch((error) => toast(error.message));
    if (!event.target.closest(".workspace")) { $("account-menu").hidden = true; $("settings-button").setAttribute("aria-expanded", "false"); }
  });
  $("identity-button").addEventListener("click", () => open(state?.user ? "profile" : "login"));
  $("settings-button").addEventListener("click", () => { const hidden = !$("account-menu").hidden; $("account-menu").hidden = hidden; $("settings-button").setAttribute("aria-expanded", String(!hidden)); });
  $("dialog-close").addEventListener("click", close);
  $("dialog-backdrop").addEventListener("click", (event) => { if (event.target === $("dialog-backdrop")) close(); });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { close(); $("account-menu").hidden = true; }
    if (event.key === "Tab" && !$("dialog-backdrop").hidden) {
      const focusable = [...$("dialog-backdrop").querySelectorAll("button:not(:disabled),input:not(:disabled)")].filter((item) => !item.hidden);
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  });
  $("dialog-content").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target, action = form.dataset.action;
    const data = Object.fromEntries(new FormData(form));
    if (typeof data.nickname === "string") data.nickname = data.nickname.trim();
    if (typeof data.email === "string") data.email = data.email.trim();
    if (typeof data.loginId === "string") data.loginId = data.loginId.trim();
    void run(async () => {
      await request(action, data, action === "profile" ? "PATCH" : "POST");
      setBusy(false);
      if (action === "register") { verificationEmail = data.email; open("verify"); notice("注册验证码已发送，请检查邮箱并完成验证。", true); }
      else if (action === "forgot") { resetEmail = data.email; open("reset"); notice("如果该邮箱已注册，将收到重置验证码。请检查邮箱。", true); }
      else if (action === "reset") { open("login"); notice("密码已重置，请使用新密码登录。", true); }
      else if (action === "verify" || action === "login") { close(); toast(state?.usage?.allowed ? "登录成功，正在开启工作空间…" : "登录成功。请查看可用时长，或激活兑换码。 "); }
      else if (action === "redeem") { notice("兑换成功，权益已同步，邮件回执正在发送。", true); form.reset(); }
      else if (action === "profile") notice("个人昵称已更新。", true);
    });
  });
  $("dialog-content").addEventListener("click", (event) => {
    if (event.target.id !== "resend-button") return;
    const emailInput = $("dialog-content").querySelector('input[name="email"]');
    if (!emailInput.reportValidity()) return;
    verificationEmail = emailInput.value.trim();
    void run(async () => { await request("resend", { email: verificationEmail }); notice("验证码已重新发送，请稍后检查邮箱。", true); });
  });
  $("logout-button").addEventListener("click", () => void run(async () => { await request("logout"); $("account-menu").hidden = true; setBusy(false); close(); toast("已退出登录"); }));
  const hasTime = () => !!(state?.usage?.unlimited || state?.user?.tier === "flagship" || Number(state?.usage?.remainingSeconds) > 0);
  async function startWorkspace() { await request("start"); if (!state?.usage?.allowed) throw new Error(state?.usage?.reason || "当前无法开启工作空间，请检查可用时长与网络连接"); }
  $("primary-action").addEventListener("click", () => state?.user ? !hasTime() && !state.error ? open("redeem") : void run(startWorkspace) : open("login"));
  $("secondary-action").addEventListener("click", () => !hasTime() && !state?.error ? void run(async () => { await refresh(); if (hasTime()) await startWorkspace(); else toast("权益已同步，当前暂无可使用时长。"); }) : open("redeem"));
  $("retry-button").addEventListener("click", () => void run(async () => { await refresh(); if (state?.error) throw new Error(state.error); if (state?.user) await request("start"); }));
  $("local-address").textContent = location.host;
  if (!window.desktop) document.querySelector(".window-actions")?.setAttribute("hidden", "");
  void refresh();
  setInterval(() => void refresh(), 1000);
})();
// love u,thank u.
