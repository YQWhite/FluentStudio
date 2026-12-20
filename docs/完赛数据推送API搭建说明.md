# Fluent Studio 完赛数据推送 API 搭建说明

适用于 Fluent Studio 2.12.5。完赛接口接收选手统计和比赛结果，使用独立的 `fluent-match-result` 数据格式；现有比赛配置拉取接口继续使用 `fluent-match-data`。

## 公网与内网的连接方式

```mermaid
flowchart LR
  A[导播机：内网或 NAT] -->|主动发起 HTTPS POST| B[公网网站：443]
  B -->|本机反向代理| C[接收 API：127.0.0.1:32210]
  C --> D[(SQLite 比赛统计)]
```

导播机只需能够访问网站的 HTTPS 地址，**不需要公网 IP、端口映射、入站端口或网站回连**。由导播机本地主进程发起请求，网站无需为此设置浏览器 CORS。公网只开放网站的 443；接收服务的 32210 默认只监听服务器本机。

完全断网时先在导播机保存完赛报告；恢复联网、客户端运行且原账号登录后继续补传。网站不需要知道导播机的 IP，也不需要定时向导播机拉数据。

## 提供的文件

桌面的 `FluentStudio-完赛数据API示例` 目录包含：

- `receiver.mjs`：可独立运行的接收服务。
- `package.json`：Express 依赖和启动命令。
- `.env.example`：环境变量模板，没有真实令牌。
- `match-result.example.json`：虚构比赛的完整格式示例。

仓库内的对应实现位于 `examples/result-receiver/`。它是独立示例，不会自动修改或部署你现有的网站、数据库或 Fluent Studio 云端 API。已有网站也可只按下述协议实现一个接收路由。

## Linux 服务器搭建

准备 Node.js 24、npm，以及可用的 HTTPS 网站域名。例如使用 `stats.example.com`。Node.js 可以从[官方安装页](https://nodejs.org/en/download)选择 24.x；以下先确认实际版本和可执行路径：

```bash
node --version
npm --version
command -v node
```

将示例目录上传为 `/opt/fluent-results`，然后安装依赖、准备数据目录：

```bash
cd /opt/fluent-results
npm install --omit=dev
sudo useradd --system --home /opt/fluent-results --shell /usr/sbin/nologin fluent-results
sudo install -d -o fluent-results -g fluent-results /var/lib/fluent-results
sudo chown -R fluent-results:fluent-results /opt/fluent-results
```

`useradd` 只在首次创建此服务用户时执行。生成独立令牌，将输出妥善填入下一步环境文件和客户端：

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

创建 `/etc/fluent-results.env`：

```ini
HOST=127.0.0.1
PORT=32210
DATA_DIR=/var/lib/fluent-results
RESULT_API_TOKEN=填写刚刚生成的令牌
```

设置权限，并建立 `/etc/systemd/system/fluent-results.service`：

```bash
sudo chown root:fluent-results /etc/fluent-results.env
sudo chmod 640 /etc/fluent-results.env
```

```ini
[Unit]
Description=Fluent Studio match results receiver
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=fluent-results
Group=fluent-results
WorkingDirectory=/opt/fluent-results
EnvironmentFile=/etc/fluent-results.env
ExecStart=/usr/bin/node /opt/fluent-results/receiver.mjs
Restart=on-failure
RestartSec=3
UMask=0077
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

`ExecStart` 中的 `/usr/bin/node` 必须替换为 `command -v node` 得到的绝对路径，且该服务用户能访问它。如果复用现有 Fluent 服务器运行时，也可填写 `/opt/fluentstudio/runtime/node`。

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now fluent-results
curl http://127.0.0.1:32210/healthz
```

健康接口应返回 `{"ok":true}`。部分 Node.js 24.x 会显示内置 SQLite 的实验性提示，示例无需额外安装 SQLite npm 模块。

## 接入公网 HTTPS 网站

在已配置有效 TLS 证书的 Nginx 网站 `server` 块内增加以下路由。宝塔也可在对应 HTTPS 站点内配置此反代；不要再建一个重复的 `server` 或 `location`。

```nginx
location /api/matches/ {
    client_max_body_size 8m;
    proxy_pass http://127.0.0.1:32210;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 30s;
}
```

`proxy_pass` 后面保留端口后的原始路径；此处没有加 URI 后缀。Nginx 会转发 Authorization 和 Idempotency-Key 请求头。应用后检查配置并重载。指令行为见 [Nginx 反向代理文档](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)。

```bash
sudo nginx -t
sudo systemctl reload nginx
```

导播机需要允许访问这个域名的 HTTPS 出站连接。网站 API 的路径应直接处理 POST，不要依赖登录页跳转或 HTTP → HTTPS 跳转；客户端应填写最终的 HTTPS 地址。

## 客户端填写方法

在「软件设置 → 推送完赛数据」填写：

| 项目 | 填写方式 |
| --- | --- |
| 完赛数据推送地址 | `https://stats.example.com/api/matches/{matchId}/results` |
| 比赛 ID | 可沿用比赛配置拉取接口的 `matchId`，也可关闭沿用并手动填写 |
| Bearer 鉴权令牌 | 与服务器 `RESULT_API_TOKEN` 完全相同，不加 `Bearer ` 前缀 |
| 每图完赛自动推送 | 开启后，每张地图收到真实 GSI 完赛标记时推送一次 |
| 失败自动重试 | 网络异常、超时、429 和服务器 5xx 会退避重试并落盘；前几次较快，持续失败后每 5 分钟补传 |
| 请求超时 | 5–120 秒，默认 20 秒 |

保存设置后即可使用。下方可以选择完赛记录、下载 JSON，或手动重推所选记录。手动推送不要求开启「每图完赛自动推送」。请在开赛前确认 ID；新的一场比赛使用新的 ID，同一 BO3/BO5 各张地图沿用同一 ID。

地图开始采集后，已获得的非空比赛 ID 会绑定在该地图上。即使拉取接口提前切换成下一场，也不会把尚在播出的地图改挂到新比赛。首次未获得 ID 的报告可以在手动推送时绑定；已有 ID 的历史报告不随设置中的新 ID 改名。

本地记录和推送设置按账号隔离。切换账号会取消当前请求，原账号的待发送报告会留在原账号下；重新登录后按原设置继续处理。URL 或令牌更改会停止旧的待发送任务，避免旧报告自动发往新目标，可逐条手动重推。模拟对局不会生成待发送报告。

## HTTP 接口协议

### 请求

```http
POST /api/matches/example-match-001/results
Content-Type: application/json
Authorization: Bearer 你的令牌
Idempotency-Key: 本次报告的reportId
```

请求体最大 8 MiB。`matchId` 始终是字符串。`{matchId}` 会自动 URL 编码，包括中文、空格和斜杠；也可使用不带占位符的固定 URL，比赛 ID 仍在 JSON 根节点中。固定 URL 需要由你的网站自行实现对应路由，示例服务使用上述带比赛 ID 的路径。

```json
{
  "format": "fluent-match-result",
  "version": 1,
  "matchId": "example-match-001",
  "reportId": "00000000-0000-4000-8000-000000000001",
  "event": "map.finished",
  "generatedAt": "2026-12-20T10:00:00.000Z",
  "competition": {},
  "map": {},
  "teams": [],
  "rounds": [],
  "events": [],
  "coverage": {}
}
```

以上只展示根字段，不能直接作为有效比赛报告发送；完整内容见配套 JSON 文件。

### 成功回执

成功时返回 200、201 或其他 2xx，并返回以下 JSON；三个字段都要正确：

```json
{
  "ok": true,
  "matchId": "example-match-001",
  "reportId": "00000000-0000-4000-8000-000000000001"
}
```

客户端核对 `ok`、`matchId`、`reportId` 后才标记成功。不使用空的 204 回执，也不要返回 HTML 页面。回执最多 64 KiB。客户端不跟随跳转，因此不会把鉴权头转发到另一个域名。

### 以 matchId 组织多图数据

`matchId` 是整场比赛的标识，`reportId` 是一张实际完赛地图的唯一报告标识，`map.id` 与它相同。不要仅用地图名作为唯一键，同一地图可能重赛。

服务器按 `matchId` 建比赛主记录，按 `reportId` 幂等保存地图报告。重试时同一报告沿用原 `reportId` 和请求体，重复 POST 应更新或返回已有记录，不能再次累加击杀数或插入重复比赛。不同地图使用不同 `reportId`，都归在同一个 `matchId` 下。

示例服务提供带相同鉴权的读取接口：

```http
GET /api/matches/example-match-001/results
Authorization: Bearer 你的令牌
```

返回 `{"ok":true,"matchId":"example-match-001","reports":[...]}`。网站可以在服务端读取这些结果；不要把写入令牌嵌入公开网页 JavaScript。

## 选手统计字段

`teams` 固定按 A、B 两支队伍分组，`teams[].players` 内保存本队选手。`team` 是整张图稳定的 A/B 身份，不随半场 CT/T 换边变化；逐回合选手的 `side` 才是该回合的 CT/T。`steamId` 为选手关联键，保留字符串，不转换为 JavaScript 大整数或浮点数。

| 位置 | 内容 |
| --- | --- |
| `competition` | 赛事、阶段、BO、系列赛比分及已配置的地图列表 |
| `map` | 地图 ID、名称、顺序、最终比分、胜者、回合数、采集/结束时间、已知时长 |
| `teams[]` | 固定队伍 ID、A/B 槽位、名称、游戏内队名、简称、阵容、选手与教练 |
| `players[].name / gameName` | 用户设置的显示名与游戏内昵称，分开保存 |
| `players[].stats` | 可确认的整图统计，见下表 |
| `players[].gameMatchStats` | GSI 原始 `match_stats` 中所有已收到的数值字段，保留原字段名 |
| `players[].coverage` | 此选手采集到的回合、完整回合及击杀事件完整性 |
| `players[].observed` | 只针对已观察片段的统计，不能当作整场总数 |
| `rounds[]` | 每回合胜者/原因、可确认的时间、队伍经济、选手逐回合数据及击杀明细 |
| `rounds[].players[]` | K/D/A、爆头、伤害、存活/被补枪/KAST、回合 CT/T、原始 round_* 数值字段、开局/结束装备与金钱 |
| `rounds[].clutches` | 实际观察到的 1vX 情况、对手人数及已知胜负 |
| `events[]` | 收到的击杀事件、参与者 SteamID/队伍、武器、爆头、穿墙、盲狙、穿烟、致盲中击杀、闪光助攻和空中击杀标记；含来源 |

整图 `stats` 字段：

| 字段 | 含义与缺失规则 |
| --- | --- |
| `kills / deaths / assists` | GSI 的整图 K/D/A；没有收到则为 null |
| `mvps / score` | GSI 原始 MVP 数与计分板分数；缺失则 null |
| `kdRatio` | K/D；死亡为 0 时返回 null，原始 K/D 仍可使用 |
| `roundsPlayed` | 只有该选手整图回合采集完整才填写 |
| `damage / adr` | 完整采集的回合伤害总和及平均每回合伤害；不完整则 null |
| `headshots / headshotPercent` | 由完整回合 round_killhs 汇总的爆头数及其占击杀比例 |
| `survivedRounds` | 完整可确认的存活回合数 |
| `kastPercent` | 回合有击杀、助攻、存活或死亡后 5 秒内由队友补掉击杀者；缺少必要事件时 null |
| `multiKillRounds` | 1 杀、2 杀、3 杀、4 杀、5 杀及以上的回合计数；不完整则 null |
| `openingKills / openingDeaths` | 整图击杀事件覆盖完整时计算的首杀/首死次数 |
| `weaponKills` | 整图击杀事件覆盖完整时的武器击杀分类 |
| `utilityDamage / enemiesFlashed / accuracyPercent / hltvRating` | 当前数据源不能可靠提供，返回 null，不伪造为 0 或估算评级 |

`observed` 还提供已观察的伤害/爆头、武器分类、穿墙/盲狙/穿烟/致盲中/空中击杀、闪光助攻、残局尝试与获胜等片段计数。完整性不足时，这些数据仍可用于复盘，但应展示为「已观察片段」，不要改标成整场值。

击杀明细和精确首杀/补枪信息需要导播端实际连接并收到 HLAE 事件。GSI 单独可以提供 K/D/A、已有数值字段和可采集的回合数据。中途启动、断开、进程重启或漏掉回合的情形都会影响衍生指标；客户端不会反向从网站、第三方平台或 Demo 中补造数据。

## 数据库存储与排查

示例将 `matchId` 主记录、完整报告和选手索引存入 `/var/lib/fluent-results/results.sqlite`。每次接收在同一个 SQLite 事务内更新报告及选手行，重复推送不会插入重复选手统计。完整回合、原始数值和击杀明细也在原始 JSON 中保留。

查看日志：

```bash
sudo systemctl status fluent-results
sudo journalctl -u fluent-results -n 100 --no-pager
```

| 现象 | 检查方法 |
| --- | --- |
| 导播机在内网 | 这是正常情况，检查能否访问公网 HTTPS API 即可，不需要配置导播机入站网络 |
| 401 | 客户端令牌与环境文件是否一致，反代是否保留 Authorization |
| 400 | 路径 matchId、JSON matchId、Idempotency-Key、reportId 是否一致，JSON 是否为真实报告格式 |
| 413 | Nginx 与接收服务的 8 MiB 上限是否一致 |
| 返回 200 但仍显示失败 | 是否误返回了网站 HTML；回执三个字段是否完全匹配 |
| 网络超时或 5xx | 报告保存在本地，自动重试开启时等待补传，也可恢复后手动重推 |
| 301/302/307/308 | 改填最终 HTTPS API 地址，避免跳转到登录页或其他域名 |
| ADR/KAST 为 null | 检查覆盖字段和 GSI/HLAE 是否从开局持续采集；缺失值不是零 |

备份 SQLite 时同时考虑正在使用的 WAL 文件，或先停止该示例服务再复制整个数据目录。示例只包含单令牌接收与查询；已有多租户网站应在服务端增加账号、赛事归属和令牌权限映射。
