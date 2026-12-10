import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const moduleName = "@laihoe/demoparser2";
const parsers = new Map();

export function observerAssetsDir(resourcesDir) {
  if (typeof resourcesDir !== "string" || !path.isAbsolute(resourcesDir)) {
    throw new TypeError("Observer resourcesDir must be an absolute path");
  }
  const nested = path.join(resourcesDir, "observer-assets");
  return fs.existsSync(nested) ? nested : resourcesDir;
}

export function loadDemoParser(options) {
  const resourcesDir = typeof options === "string" ? options : options?.resourcesDir;
  const assets = observerAssetsDir(resourcesDir);
  const locations = [resourcesDir, assets];
  const parent = path.dirname(assets);
  // In source checkouts the standard npm installation is next to observer-assets.
  if (path.basename(assets) === "observer-assets" && fs.existsSync(path.join(parent, "server", "observer"))) {
    locations.push(parent);
  }
  for (const directory of new Set(locations)) {
    const filename = path.join(directory, "node_modules", moduleName);
    if (parsers.has(filename)) return parsers.get(filename);
    if (!fs.existsSync(path.join(filename, "package.json"))) continue;
    const requireFromResources = createRequire(path.join(directory, "observer-resources.cjs"));
    const parser = requireFromResources(filename);
    if (["parseHeader", "parseEvent", "parseTicks"].some((key) => typeof parser[key] !== "function")) {
      throw new Error("CS2 Demo 解析器缺少所需接口。");
    }
    parsers.set(filename, parser);
    return parser;
  }
  throw new Error("未找到本地 CS2 Demo 解析器。请检查 Fluent Studio 主机安装。");
}
