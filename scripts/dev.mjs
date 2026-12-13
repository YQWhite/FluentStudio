import { spawn } from "node:child_process";
import { build, createServer } from "vite";
import { startServer } from "../server/index.mjs";
import electron from "electron";
import path from "node:path";
await build({ configFile: "vite.lan.config.ts" });
const backend = await startServer({ observerResourcesDir: path.resolve('observer-assets') });
const vite = await createServer({ server: { host: "127.0.0.1" } });
await vite.listen();
const env = {
  ...process.env,
  FLUENT_DEV_URL: "http://127.0.0.1:5173",
  FLUENT_DATA_DIR: path.resolve(".local"),
};
delete env.ELECTRON_RUN_AS_NODE;
// Electron owns the backend in production. In development it connects to this host's backend.
const child = spawn(electron, ["electron/dev.cjs"], { stdio: "inherit", env });
let closing = false;
// 系统信号和 Electron 退出共用清理流程。先设置关闭标记，避免终止子进程后再次进入。
const close = async () => {
  if (closing) return;
  closing = true;
  child.kill();
  await vite.close();
  await backend.close();
  process.exit();
};
child.on("exit", close);
process.on("SIGINT", close);
process.on("SIGTERM", close);
