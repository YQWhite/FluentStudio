"use strict";
(() => {
  let pending = false;
  // 在浏览器源里等待本地授权，状态就绪后重新加载节目页。
  async function checkAuthorization() {
    if (pending) return;
    pending = true;
    try {
      const response = await fetch("/api/account", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(3000) });
      if (!response.ok) return;
      const state = await response.json();
      if (state.user && state.usage?.allowed) location.reload();
    } catch { /* Keep capture transparent while the service is unavailable. */ }
    finally { pending = false; }
  }
  void checkAuthorization();
  setInterval(() => void checkAuthorization(), 2000);
})();
