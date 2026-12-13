const { contextBridge, ipcRenderer } = require("electron");
const actions = new Set([
  "state",
  "replay",
  "voice",
  "lan-console",
  "performance-start", "performance-stop", "performance-retry", "performance-discard",
  "sso-begin", "sso-poll", "sso-cancel", "sso-profile", "sso-archives",
  "layout-import-pending",
  "layout-import-file",
  "layout-import-ack",
  "toggle-overlay",
  "observer-hud",
  "toggle-observer-hud",
  "minimize",
  "maximize",
  "toggle-fullscreen",
  "exit-fullscreen",
  "hide",
  "open-url",
  "export-gsi",
  "open-data",
  "gsi-scan",
  "gsi-install",
  "gsi-select-directory",
  "hlae",
  "updater-state",
  "replay-download",
  "updater-check",
  "updater-install",
  "updater-cancel",
  "announcement-check",
  "announcement-dismiss",
  "whats-new-dismiss",
  "cloud-sync-set-enabled",
  "cloud-sync-now",
  "cloud-sync-use-cloud",
  "cloud-sync-use-local",
  "workspace-state",
  "workspace-verification-code",
  "workspace-create",
  "workspace-join",
  "workspace-settings",
  "workspace-share-link",
  "workspace-member",
  "workspace-sync-now",
  "workspace-leave",
  "workspace-disband",
  "workspace-use-cloud",
  "workspace-use-local",
  "config-export",
  "config-import",
  "config-import-pending",
  "config-import-file",
  "config-import-ack",
]);
contextBridge.exposeInMainWorld("desktop", {
  invoke(action, payload) {
    if (!actions.has(action))
      return Promise.reject(new Error("Unsupported action"));
    return ipcRenderer.invoke("desktop", action, payload);
  },
  onState(fn) {
    const listener = (_event, state) => fn(state);
    ipcRenderer.on("desktop-state", listener);
    return () => ipcRenderer.removeListener("desktop-state", listener);
  },
});
