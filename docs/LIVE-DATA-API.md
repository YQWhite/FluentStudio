# Fluent Studio 实时比赛数据与导播端示例

适用于 Fluent Studio 2.12.9。实时状态和完赛结果是不同数据：实时使用 `fluent-match-live`，完赛继续使用 `fluent-match-result`，比赛配置拉取继续使用 `fluent-match-data`。

2.13.0 起可从「锦标赛管理」一键加载比赛。联动 ID 优先使用当前已加载比赛，锦标赛模式附带 `tournamentId`；未使用锦标赛时继续兼容原单场拉取。详见 [锦标赛接口](TOURNAMENT-API.md)。配置字段 `usePulledMatchId` 保留原名以兼容已有设置。

## 桌面文件

桌面的 `FluentStudio-数据推送示例` 包含三种导播端发送示例和两套独立接收服务：

```text
FluentStudio-数据推送示例/
  README.md
  导播端示例/
    sender.mjs
    .env.example
    gsi.example.json
    kill.example.json
    match-result.example.json
  实时数据接收API/
    receiver.mjs
    package.json
    .env.example
  完赛数据接收API/
    receiver.mjs
    package.json
    .env.example
```

`sender.mjs` 只发送虚构比赛样本，不读取正在运行的游戏。它可分别测试 GSI、击杀和完赛结果，也可以一次测试三种接口。软件内的正式推送读取真实 GSI 和已连接的游戏事件。

仓库对应目录为 `examples/push-sender/`、`examples/live-receiver/` 和 `examples/result-receiver/`。

## 公网连接

```mermaid
flowchart LR
  A[导播机：内网或 NAT] -->|主动 HTTPS POST：定时最新 GSI| B[网站实时接收 API]
  A -->|主动 HTTPS POST：每次击杀| B
  B --> C[(网站数据库)]
  C --> D[网站后端与网页]
```

只需要导播机能访问网站。导播端不需要公网 IP、端口映射或网站回连，推送由本地主进程发起，无需为此开放浏览器 CORS。

两个子选项可以独立使用、分别填写 URL，也可以指向你自行实现的同一个接收路由，按 JSON 的 `type` 区分。本文示例使用两个路由，监听网站本机 `127.0.0.1:32211`；现有完赛示例使用 `32210`。

## 软件设置

在「软件设置 → 推送实时比赛数据」中：

1. 默认开启「沿用拉取接口的比赛 ID」。优先使用拉取结果的 `matchId`，没有返回时使用拉取设置中填写的比赛 ID；关闭联动后可手动填写。
2. 填写网站的 Bearer 令牌和超时。令牌可留空，按网站鉴权规则配置。
3. 开启「推送 GSI 数据」，填写 `https://live.stats.example.com/api/matches/{matchId}/live/gsi`。默认每 3 秒发送一次，允许设置 1–3600 秒。
4. 开启「推送击杀数据」，填写 `https://live.stats.example.com/api/matches/{matchId}/live/kills`，选择是否失败自动重试。
5. 点击「保存实时推送设置」。两个地址均支持 `{matchId}`，替换时会进行 URL 编码。

GSI、击杀、完赛推送分别配置；启用实时推送不会自动启用完赛推送或账户使用计时。实时推送配置按登录账号保存在导播机本地。

### 实时状态行为

- 只推送真实 GSI，包含当前采集到的玩家、比分、回合阶段、装备、位置、炸弹和道具等信息。
- 不发送 GSI 的 `auth`、变更历史、本机账户、摄像头地址或导播软件配置。
- 一次 GSI 请求未完成时，不并发堆叠下一次请求。网络失败后，下一次发送最新状态，不补传一长串过期快照。
- 超过 15 秒没有收到新的 GSI，停止发送旧状态；重新收到真实数据后继续。
- 模拟 GSI 不会发送到正式接口。GSI 中未提供的字段不会凭空补齐。

### 击杀行为

- 使用软件现有游戏事件连接识别的准确击杀信息。普通 GSI 的击杀计数变化不能完整确定攻防、武器、助攻，不用于猜测事件。
- 需要已连接游戏击杀事件源（当前为软件安装的 HLAE 事件脚本）。模拟和控制台手动测试击杀不会推送。
- 只采集该选项开启后识别的事件，不追溯导播端连接以前的击杀。
- 识别后先保存到本机，再主动发送。网络错误、超时、429 和 5xx 可自动重试；其他 HTTP 错误需修正配置后手动重试。
- 每条事件固定 `messageId` 与 `kill.id`，重试不变；网站必须去重，不能按请求次数重复累计击杀。
- 已采集事件保留原比赛 ID。切换下一场比赛后，旧击杀仍发往原比赛；未获得 ID 的事件会等待同一拉取来源的 ID，来源改变时停止自动绑定。
- 关闭击杀推送后停止新采集和发送，已保存的待发事件保留。更改 URL 后，属于旧地址的事件暂停，恢复原地址后可补传。
- 重启客户端后，原账号的待发事件仍可继续补传；切换账号不会把前一账号的队列发到新账号。

## API 请求

```http
POST /api/matches/demo-match-001/live/gsi
Content-Type: application/json
Authorization: Bearer <网站令牌>
Idempotency-Key: <messageId>
```

网站存储成功后返回任意 **2xx** 即表示接收成功，示例返回 `204 No Content`。需要重试的错误应返回正确的非 2xx 状态码。客户端不跟随重定向；推送地址应直接指向接收路由。

两个数据类型的公共字段：

| 字段 | 含义 |
| --- | --- |
| `format` / `version` | `fluent-match-live` / `1` |
| `type` | `gsi` 或 `kill` |
| `matchId` | 与拉取配置联动或手动设置的比赛 ID |
| `messageId` | 本次快照/事件标识，作为幂等键；击杀重试保持不变 |
| `sessionId` / `sequence` | 当前采集会话和递增序号，供网站识别快照顺序 |
| `capturedAt` | 导播端采集时间，ISO 8601 UTC |
| `competition` | 赛事名称、阶段 |
| `map` | 地图、回合序号、地图阶段、回合阶段、比赛状态 |
| `teams` | A/B 两队，含名称、当前 CT/T 阵营、比分、选手 SteamID 列表 |

`type: "gsi"` 额外包含 `intervalSeconds` 和 `gsi` 对象。`gsi` 保留采集到的 Valve 数据结构：`provider`、`map`、`round`、`player`、`allplayers`、`phase_countdowns`、`allgrenades`、`bomb`。所有 SteamID 用字符串，不能转成 JavaScript Number。

`type: "kill"` 额外包含 `kill`：

```json
{
  "id": "hlae-example-kill-1",
  "source": "hlae",
  "occurredAt": "2026-12-21T12:00:00.000Z",
  "round": 13,
  "attacker": { "steamId": "76561198000000001", "name": "Alpha 1", "side": "CT", "team": "A" },
  "victim": { "steamId": "76561198000000006", "name": "Beta 1", "side": "T", "team": "B" },
  "assist": null,
  "weapon": "ak47",
  "headshot": true,
  "wallbang": false,
  "noScope": false,
  "throughSmoke": false,
  "attackerBlind": false,
  "flashAssist": false,
  "airborne": false
}
```

以上是 `kill` 字段，完整请求还包含公共字段。可直接查看导播端示例文件夹的三个完整 JSON 样本。

## 本机运行全部示例

准备 Node.js 24 和 npm。在桌面示例根目录打开终端，先生成一个测试令牌：

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

将同一个令牌分别填入三个 `.env` 文件；不要保留模板中的占位符。

**终端一：实时接收 API**

```powershell
cd .\实时数据接收API
Copy-Item .env.example .env
# 编辑 .env 的 LIVE_API_TOKEN，保留 HOST=127.0.0.1、PORT=32211
npm install --omit=dev
npm start
```

**终端二：完赛接收 API**

```powershell
cd .\完赛数据接收API
Copy-Item .env.example .env
# 编辑 .env 的 RESULT_API_TOKEN，保留 HOST=127.0.0.1、PORT=32210
npm install --omit=dev
npm start
```

**终端三：导播端发送示例**

```powershell
cd .\导播端示例
Copy-Item .env.example .env
# 编辑 .env 的 API_TOKEN，MATCH_ID 可设为 demo-match-001
node --env-file=.env sender.mjs gsi
node --env-file=.env sender.mjs kills
node --env-file=.env sender.mjs results
node --env-file=.env sender.mjs all
```

持续测试每 3 秒推送 GSI：

```powershell
node --env-file=.env sender.mjs gsi --repeat
```

在导播端示例的 `.env` 修改 `INTERVAL_SECONDS` 可调整重复发送间隔，Ctrl+C 停止。运行到公网网站时，将 `LIVE_API_ORIGIN`、`RESULT_API_ORIGIN` 分别改成网站的 HTTPS 源地址，例如 `https://live.stats.example.com`，不要附加 `/api` 路径。

## 公网部署实时接收服务

将「实时数据接收API」上传至 `/opt/fluent-live`，使用 Node.js 24 安装依赖。创建专用服务用户和数据目录，按实际环境选择 Node 可执行路径：

```bash
cd /opt/fluent-live
npm install --omit=dev
sudo useradd --system --home /opt/fluent-live --shell /usr/sbin/nologin fluent-live
sudo install -d -o fluent-live -g fluent-live /var/lib/fluent-live
sudo chown -R fluent-live:fluent-live /opt/fluent-live
command -v node
```

`useradd` 只在首次执行。创建 `/etc/fluent-live.env`：

```ini
HOST=127.0.0.1
PORT=32211
DATA_DIR=/var/lib/fluent-live
LIVE_API_TOKEN=替换为独立随机令牌
```

创建 `/etc/systemd/system/fluent-live.service`：

```ini
[Unit]
Description=Fluent Studio live match receiver
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=fluent-live
Group=fluent-live
WorkingDirectory=/opt/fluent-live
EnvironmentFile=/etc/fluent-live.env
ExecStart=/usr/bin/node /opt/fluent-live/receiver.mjs
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

按 `command -v node` 的结果调整 `ExecStart`，再启动：

```bash
sudo chown root:fluent-live /etc/fluent-live.env
sudo chmod 640 /etc/fluent-live.env
sudo systemctl daemon-reload
sudo systemctl enable --now fluent-live
curl http://127.0.0.1:32211/healthz
```

在已有 HTTPS 虚拟主机（例如 `live.stats.example.com`）中加入：

```nginx
client_max_body_size 4m;
location /api/matches/ {
    proxy_pass http://127.0.0.1:32211;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_read_timeout 30s;
}
```

该示例适合独立子域名。已有比赛网站可直接合并两个 POST 路由至现有后端，避免覆盖网站已有的比赛配置或完赛路由。只需公网 HTTPS 入口，32211 不必直接暴露到公网。

## 网站如何读取

示例将状态和事件保存到 `live.sqlite`：最新状态覆盖保存；击杀按 `messageId` 和 `(matchId, kill.id)` 去重并保留事件序列。

- `GET /api/matches/:matchId/live`：返回最新 GSI 快照、网站接收时间、`gsiConnected` 和最近 20 条击杀。
- `GET /api/matches/:matchId/live/kills?after=0&limit=100`：按游标读取击杀，返回下次使用的 `cursor`，单次最多 200 条。
- 击杀补传可能晚于后续事件到达，网页时间线可按 `kill.occurredAt` 排序，统计按 `kill.id` 去重。
- GET 同样使用 Bearer 鉴权。生产网站应由后端读取后提供给网页，推送令牌保存在后端。
- 同会话旧序号的 GSI 不会覆盖新状态；不同会话按 `capturedAt` 防止旧快照回退。每场比赛应只配置一个正式推送来源。
- `gsiConnected` 按网站接收时间判断，容许时间为至少 15 秒或「两倍推送间隔 + 5 秒」，可适配自定义较长间隔。它只表示 GSI 接收状态，击杀选项可独立使用。

这些示例不会修改或部署 Fluent Studio 的账号、更新服务器，也不会自动更改你现有的网站。
