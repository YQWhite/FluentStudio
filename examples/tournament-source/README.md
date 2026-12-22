# Fluent Studio 锦标赛网站 API 示例

无需第三方依赖，使用 Node.js 24。导播端主动请求该服务，不需要导播机公网地址。

1. 将完整锦标赛 JSON 复制为本目录 `tournament.json`。
2. 复制 `.env.example` 为 `.env`，设置 `API_TOKEN`。
3. 在本目录运行 `node --env-file=.env api.mjs`。
4. 网站反向代理默认的 `127.0.0.1:32212`。导播端选择「锦标赛与赛程」，填写网站 HTTPS 地址和相同 API 令牌。

读取：`GET /api/tournaments/demo-cup-2026`。

指定网站当前 / 下一场：`POST /api/tournaments/demo-cup-2026/selection`，带 `Authorization: Bearer <API_TOKEN>`，请求体例如：

```json
{ "broadcastMatchId": "demo-semi-1", "nextMatchId": "demo-semi-2" }
```

修改 `tournament.json` 的队伍、阶段、对阵或图中坐标后，导播端下一次拉取会更新缓存。开启「跟随网站指定的比赛」才会加载网站指定的比赛，正在直播时保持当前比赛锁定。

完整协议和可省略字段见仓库 `docs/TOURNAMENT-API.md` 或桌面的搭建说明。
