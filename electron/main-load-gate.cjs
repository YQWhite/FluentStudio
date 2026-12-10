// 调用方须在 loadURL 前注册监听，供启动流程在主页面完成加载后确认更新。
function captureMainFrameLoad(webContents) {
  if (!webContents || typeof webContents.once !== "function") {
    throw new TypeError("A webContents instance is required");
  }
  return new Promise((resolve) => {
    webContents.once("did-finish-load", resolve);
  });
}

module.exports = { captureMainFrameLoad };
