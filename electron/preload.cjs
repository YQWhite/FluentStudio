const { contextBridge, ipcRenderer } = require("electron");
const actions = new Set([
  "state",
  "language-state",
  "language-set",
  "client-welcome-decide",
  "client-gift-check",
  "client-gift-ack",
  "replay",
  "voice",
  "lan-console",
  "performance-start", "performance-stop", "performance-retry", "performance-discard",
  "sso-begin", "sso-poll", "sso-cancel", "sso-profile", "sso-archives",
  "layout-import-pending",
  "layout-import-file",
  "layout-import-ack",
  "campath-import-pending",
  "campath-import-file",
  "campath-import-ack",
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
  "announcement-claim",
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
  "local-work-copy-import",
  "workspace-restore-backup",
  "config-export",
  "config-import",
  "config-import-pending",
  "config-import-file",
  "config-import-ack",
]);
contextBridge.exposeInMainWorld("desktop", {
  kind: "desktop",
  onVoice(fn) {
    const listener = (_event, voice) => fn(voice);
    ipcRenderer.on("voice-state", listener);
    return () => ipcRenderer.removeListener("voice-state", listener);
  },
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
