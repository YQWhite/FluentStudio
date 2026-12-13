const express = require("express");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const os = require("node:os");
const { randomBytes, randomInt, timingSafeEqual } = require("node:crypto");
const radarMaps = new Set(Object.keys(require("../shared/maps.json")));
const killFlags = new Set(['headshot', 'wallbang', 'noscope_kill', 'smoke_kill', 'flashed_kill', 'flash_assist']);

const CODE_MS = 5 * 60_000;
const SESSION_MS = 12 * 60 * 60_000;
const SESSION_COOKIE = "fluent_lan";

function addresses() {
  return Object.entries(os.networkInterfaces()).flatMap(([name, entries]) => entries
    .filter(({ family, address, internal }) => family === "IPv4" && !internal &&
      /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)/.test(address))
    .map(({ address, netmask }) => ({ name, address, netmask })))
    .sort((a, b) => interfaceRank(a) - interfaceRank(b));
}

function interfaceRank({ address, netmask }) {
  if (address.startsWith("169.254.")) return 2;
  return netmask === "255.255.255.255" ? 1 : 0;
}

function ipv4Number(ip) {
  return ip.split(".").reduce((value, octet) => (value << 8) | Number(octet), 0);
}

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

function createLanConsole({ uiDir, readUi, readDirector, writeDirector, readReplay, invokeReplay, readListenIn, writeListenIn, readListenAudio, readChatDisplay, writeChatDisplay, readGame, readGameMap, readGameAsset, readObserver, writeObserver, writeRadar, owner = () => "local" }) {
  let current;
  const asset = readUi || (filename => {
    try { return fs.readFileSync(path.join(uiDir, filename)); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  });

  const status = () => {
    const list = addresses().map(({ name, address }) => ({ name, address }));
    return {
      addresses: list,
      url: current?.origin,
      address: current?.address,
      code: current?.code?.until > Date.now() ? current.code.value : undefined,
      expiresAt: current?.code?.until,
      devices: current ? [...current.sessions.values()].filter(session => session.until > Date.now()).length : 0,
    };
  };

  function issueCode(listener) {
    listener.code = { value: String(randomInt(1_000_000)).padStart(6, "0"), until: Date.now() + CODE_MS, failures: 0 };
  }

  // 先使会话失效，再等待监听初始化结束并关闭连接，以便启动过程中也能停止。
  async function stop() {
    const listener = current;
    current = undefined;
    if (!listener) return;
    listener.sessions.clear();
    listener.code = null;
    try { await listener.ready; } catch { return; }
    const closed = new Promise(resolve => listener.server.close(resolve));
    listener.server.closeAllConnections();
    await closed;
  }

  // 监听在所选网卡上，配对会话随当前监听和桌面账号的生命周期失效。
  async function start(address) {
    if (current) throw fail(409, "随身控制台已开启");
    const connection = addresses().find(item => item.address === address);
    if (!connection) throw fail(400, "请选择可用的局域网网卡");
    const html = asset("index.html");
    if (!html) throw fail(503, "随身控制台页面尚未构建");
    const identity = owner();
    if (!identity) throw fail(403, "请先登录桌面 Studio");
    const app = express();
    app.disable("x-powered-by");
    const server = http.createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, app);
    server.maxConnections = 64;
    const listener = { server, address, origin: null, host: null, sessions: new Map(), code: null };
    current = listener;

    const mask = ipv4Number(connection.netmask);
    const subnet = ipv4Number(address) & mask;
    app.use((req, res, next) => {
      res.set({
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; font-src 'self'; worker-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      });
      if (!listener.origin || current !== listener || req.headers.host !== listener.host ||
          (ipv4Number(req.socket.remoteAddress) & mask) !== subnet ||
          (req.headers.origin && req.headers.origin !== listener.origin) ||
          (req.method === "POST" && req.headers.origin !== listener.origin)) {
        return res.status(403).json({ error: "仅允许在所选局域网内打开控制台" });
      }
      next();
    });
    app.get("/", (_req, res) => res.type("html").send(html));
    app.get("/assets/:file", (req, res, next) => {
      const filename = req.params.file;
      if (!/^[a-z\d_-]+\.(?:js|css)$/i.test(filename)) return next();
      const content = asset("assets/" + filename);
      if (!content) return next();
      res.set("Cache-Control", "public, max-age=31536000, immutable").type(path.extname(filename)).send(content);
    });

    const json = express.json({ limit: "4kb" });
    const cookieOptions = { httpOnly: true, sameSite: "strict", path: "/api/lan" };
    app.use("/api/lan", (_req, _res, next) => {
      if (identity !== owner()) return next(fail(401, "桌面账号已更换，请重新启用随身控制台"));
      next();
    });
    app.post("/api/lan/pair", json, (req, res) => {
      const pairing = listener.code;
      if (!pairing || pairing.until <= Date.now()) throw fail(410, "配对码已失效，请在桌面生成新配对码");
      if (typeof req.body?.code !== "string" || !/^\d{6}$/.test(req.body.code) ||
          !timingSafeEqual(Buffer.from(req.body.code), Buffer.from(pairing.value))) {
        if (++pairing.failures >= 8) listener.code = null;
        throw fail(403, "配对码不正确");
      }
      for (const [token, session] of listener.sessions) {
        if (session.until <= Date.now()) listener.sessions.delete(token);
      }
      if (listener.sessions.size >= 8) throw fail(409, "已达到连接上限，请断开其他手机后重试");
      listener.code = null;
      const token = randomBytes(32).toString("hex");
      listener.sessions.set(token, { address: req.socket.remoteAddress, until: Date.now() + SESSION_MS });
      res.cookie(SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_MS }).sendStatus(204);
    });
    app.use("/api/lan", (req, _res, next) => {
      const token = req.headers.cookie?.match(/(?:^|;\s*)fluent_lan=([a-f0-9]{64})(?:;|$)/)?.[1];
      const session = listener.sessions.get(token);
      if (!session || session.address !== req.socket.remoteAddress || session.until <= Date.now())
        return next(fail(401, "请重新配对"));
      req.lanToken = token;
      next();
    });
    app.get("/api/lan/director", async (_req, res) => res.json(await readDirector()));
    app.post("/api/lan/director", json, async (req, res) => {
      await writeDirector(req.body);
      res.json(await readDirector());
    });
    app.get("/api/lan/replay", (_req, res) => res.json(readReplay()));
    app.post("/api/lan/replay", json, async (req, res) => res.json(await invokeReplay(req.body)));
    app.get("/api/lan/listenin", async (_req, res) => res.json(await readListenIn()));
    app.post("/api/lan/listenin", json, async (req, res) => {
      const result = await writeListenIn(req.body);
      res.json(result);
    });
    app.get('/api/lan/chat-display', async (_req, res) => res.json(await readChatDisplay()));
    app.post('/api/lan/chat-display', json, async (req, res) => res.json(await writeChatDisplay(req.body)));
    app.get("/api/lan/listenin/audio/:file", async (req, res, next) => {
      try {
        const file = await readListenAudio(req.params.file);
        if (!file) return next();
        if (Buffer.isBuffer(file)) res.type('.wav').send(file);
        else res.type('.wav').sendFile(file, { dotfiles: 'allow' });
      } catch (error) { next(error); }
    });
    app.get('/api/lan/voice-logo', async (req, res) => {
      const state = await readListenIn();
      const team = state.teams.find(team => team.id === req.query.team);
      const reference = team?.logo;
      if (typeof reference !== 'string' || !/^\/(assets|uploads)\/[\w./-]+\.(svg|png|webp|jpg|jpeg)$/i.test(reference) || reference.includes('..')) throw fail(404, '队徽暂不可用');
      const image = await readGameAsset(reference);
      if (!Buffer.isBuffer(image)) throw fail(404, '队徽暂不可用');
      res.type(path.extname(reference)).send(image);
    });
    app.get('/api/lan/voice-font', async (req, res) => {
      const font = await readGameAsset(req.query.weight === 'bold' ? '/assets/fonts/Oswald-Bold.ttf' : '/assets/fonts/Oswald-Medium.ttf');
      if (!Buffer.isBuffer(font)) throw fail(404, '字体暂不可用');
      res.type('font/ttf').send(font);
    });
    app.get("/api/lan/game", async (_req, res) => res.json(await readGame()));
    app.post("/api/lan/radar", json, async (req, res) => res.json({ options: await writeRadar(req.body) }));
    app.get("/api/lan/observer", async (_req, res) => res.json(await readObserver()));
    app.post("/api/lan/observer", json, async (req, res) => res.json(await writeObserver(req.body)));
    app.get("/api/lan/game-assets/:file", (req, res, next) => {
      const filename = req.params.file;
      if (!/^radar-worker-[a-z\d_-]+\.js$/i.test(filename)) return next();
      const content = asset("api/lan/game-assets/" + filename);
      if (!content) return next();
      res.type("js").send(content);
    });
    app.get("/api/lan/game-assets/:map/radar.png", async (req, res) => {
      if (!radarMaps.has(req.params.map)) throw fail(404, "地图不存在");
      const image = await readGameMap(req.params.map);
      if (!Buffer.isBuffer(image)) throw fail(404, "地图素材暂不可用");
      res.type("png").send(image);
    });
    app.get("/api/lan/game-assets/kill/:file", async (req, res) => {
      const filename = req.params.file;
      const isWeapon = /^[a-z0-9_]{1,40}\.svg$/.test(filename);
      const isFlag = filename.endsWith('.png') && killFlags.has(filename.slice(0, -4));
      if (!isWeapon && !isFlag) throw fail(404, "击杀图标不存在");
      const icon = await readGameAsset?.(`/assets/logos/${isWeapon ? 'weapons/' : ''}${filename}`);
      if (!Buffer.isBuffer(icon)) throw fail(404, "击杀图标不存在");
      res.set('Cache-Control', 'private, max-age=43200').type(isWeapon ? 'svg' : 'png').send(icon);
    });
    app.post("/api/lan/disconnect", (req, res) => {
      listener.sessions.delete(req.lanToken);
      res.clearCookie(SESSION_COOKIE, cookieOptions).sendStatus(204);
    });
    app.use((_req, res) => res.status(404).json({ error: "页面不存在" }));
    app.use((error, _req, res, _next) => {
      res.status(error.status || 409).json({
        error: error.type === "entity.parse.failed" ? "请求数据无效" :
          error.type === "entity.too.large" ? "请求数据过长" : error.message,
      });
    });

    listener.ready = new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, address, () => {
        listener.host = `${address}:${server.address().port}`;
        listener.origin = `http://${listener.host}`;
        server.off("error", reject);
        resolve();
      });
    });
    try {
      await listener.ready;
    } catch (error) {
      if (current === listener) current = undefined;
      throw error;
    }
    if (current !== listener) throw fail(409, "随身控制台已关闭");
    issueCode(listener);
    return status();
  }

  return {
    status, start, stop,
    rotate() {
      if (!current?.origin) throw fail(409, "请先开启随身控制台");
      issueCode(current);
      return status();
    },
  };
}

module.exports = { createLanConsole };
