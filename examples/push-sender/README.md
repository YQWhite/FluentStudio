# 导播端发送示例

使用 Node.js 24。复制 `.env.example` 为 `.env`，填写测试令牌和 API 源地址，再执行：

```powershell
node --env-file=.env sender.mjs gsi
node --env-file=.env sender.mjs kills
node --env-file=.env sender.mjs results
node --env-file=.env sender.mjs all
node --env-file=.env sender.mjs gsi --repeat
```

`INTERVAL_SECONDS` 控制 `--repeat` 的间隔，默认 3 秒。Ctrl+C 停止。脚本仅使用 Node 内置功能，不需要 npm 安装依赖。

`LIVE_API_ORIGIN` 默认 `http://127.0.0.1:32211`；`RESULT_API_ORIGIN` 默认 `http://127.0.0.1:32210`，都不附加 `/api`。`MATCH_ID` 默认 `demo-match-001`，`API_TOKEN` 与接收服务设置的令牌相同。

三个 JSON 文件是完整请求样本。发送时自动刷新消息 ID、时间与会话信息，完赛样本使用独立报告 ID。

这些数据是虚构的。脚本用于接口联调，不读取当前 CS2，也不会修改软件设置。正式推送请使用 Fluent Studio「软件设置 → 推送实时比赛数据」或「推送完赛数据」。

完整部署说明见桌面示例根目录 README.md，或[仓库文档](https://github.com/YQWhite/FluentStudio/blob/main/docs/LIVE-DATA-API.md)。
