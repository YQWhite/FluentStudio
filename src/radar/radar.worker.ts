import { RadarEngine } from "./engine";
let engine: RadarEngine | undefined;
let waitingForPresentation = false;
self.onmessage = (event: MessageEvent) => {
  const { type, payload } = event.data;
  if (type === "init") {
    engine = new RadarEngine(
      new OffscreenCanvas(payload.width, payload.height),
    );
    engine.start(
      (stats) => self.postMessage({ type: "stats", payload: stats }),
      // 主线程确认上一张位图后才发送下一张，避免绘制快于展示时积压位图。
      () => {
        if (
          waitingForPresentation ||
          !engine?.canvas.width ||
          !engine?.canvas.height
        )
          return;
        const bitmap = (
          engine.canvas as OffscreenCanvas
        ).transferToImageBitmap();
        waitingForPresentation = true;
        self.postMessage(
          { type: "bitmap", payload: bitmap },
          { transfer: [bitmap] },
        );
      },
    );
  }
  if (type === "frame") engine?.update(payload);
  if (type === "settings" && engine) engine.settings = payload;
  if (type === "standalone" && engine) engine.standalone = payload;
  if (type === "resize") engine?.resize(payload.side, payload.cssSide);
  if (type === "visibility" && engine) engine.suspended = !payload;
  if (type === "presented") waitingForPresentation = false;
  if (type === "dispose") {
    engine?.destroy();
    self.close();
  }
};
