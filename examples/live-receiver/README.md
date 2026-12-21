# 实时状态与击杀接收 API

独立的网站 API 示例，使用 Node.js 24、Express 和 SQLite。

```powershell
Copy-Item .env.example .env
# 填写 LIVE_API_TOKEN
npm install --omit=dev
npm start
```

默认监听 `127.0.0.1:32211`。GSI 接收路由为 `POST /api/matches/:matchId/live/gsi`，击杀接收路由为 `POST /api/matches/:matchId/live/kills`，成功返回 204。所有 `/api` 路由要求 Bearer 鉴权。

读取 `GET /api/matches/:matchId/live` 获取最新快照和最近击杀；读取 `GET /api/matches/:matchId/live/kills?after=0&limit=100` 按游标获取事件。

GSI 只保留最新状态，击杀持久保存并去重。`kill.attacker/victim/assist` 的 `team` 是 A/B 队伍，`side` 是 CT/T 阵营；GSI 未确认阵营时两项为 null，助攻缺失时 `assist` 为 null。

完整协议、HTTPS 部署与三种导播端发送示例见[仓库文档](https://github.com/YQWhite/FluentStudio/blob/main/docs/LIVE-DATA-API.md)。桌面交付目录的根 README.md 也包含全文。
