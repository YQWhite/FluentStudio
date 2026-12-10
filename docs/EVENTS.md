# 可选精确击杀事件

HUD 已有独立击杀条和入场/淡出动效。真实比赛中需要精确事件提供者主动推送；不会根据 GSI 伤亡差值反推谁击杀谁。原生雷达完全不依赖事件提供者。

在「连接与设置」安装 HLAE 并更新 CS2 配置，再使用「一键启动 CS2」。HLAE 启动观战后会执行 `cinematic.cfg`，通过 `mirv_script_load` 加载 Fluent 的脚本。脚本读取 `player_death`，通过本机连接把击杀者、受害者、武器和爆头标记送到主机的比赛日志。只用 GSI 时，随身控制台按击杀计数记录击杀者。

本地接口：`POST http://127.0.0.1:3199/api/events`，JSON 格式：

```json
{
  "id": "unique-round-tick-event-id",
  "attackerSteamId": "76561198000000001",
  "victimSteamId": "76561198000000002",
  "weapon": "ak47",
  "headshot": true
}
```

示例 ID 仅用于说明，需要替换为当前 GSI 对局中实际存在的 SteamID64。可附加 `assistSteamId`。不接受昵称替代 ID；武器名不带 `weapon_` 前缀。相同事件 ID 去重，最多显示最近 5 条，约 6.5 秒后消失。旧 HLAE 数据需要适配此格式，未内置启动或注入 HLAE。

「30 秒动效演练」会生成明确标为模拟的击杀事件；演示 ID 不会进入选手池。
