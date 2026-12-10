const { contextBridge, ipcRenderer } = require("electron");

let outputVisible = false;
const listeners = new Set();
ipcRenderer.on("output-visibility", (_event, visible) => {
  outputVisible = visible === true;
  for (const listener of listeners) listener(outputVisible);
});
contextBridge.exposeInMainWorld("fluentOutput", {
  isVisible: () => outputVisible,
  // 订阅时立即回放最近的可见状态，让晚初始化的页面也能拿到当前状态。
  onVisibility(listener) {
    listeners.add(listener);
    listener(outputVisible);
    return () => listeners.delete(listener);
  },
});
