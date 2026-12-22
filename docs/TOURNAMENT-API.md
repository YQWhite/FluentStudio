# Fluent Studio 锦标赛管理与数据接口

锦标赛、赛程、参赛名单、地图结果保存在客户端配置中，跟随已有个人云同步或团队空间同步。当前导播机加载哪场比赛、拉取地址和 API 令牌保存在本机，按账号和团队空间隔离。切换画布方案不会覆盖锦标赛管理数据。

## 导播操作

1. 打开「锦标赛管理」，新建锦标赛，或导入 JSON，也可以载入软件提供的示例。
2. 在「队伍与选手」维护战队、阵容 SteamID64、教练、头像和立绘。可从本机资料库导入。
3. 在「设置与同步」建立赛事阶段，选择赛制。单淘汰和小组单循环可自动编排；双淘汰、瑞士轮通过网站或手动配置实际对阵及胜负方晋级来源。
4. 在「赛程」或「对阵与积分」点击「加载到导播」。只浏览比赛不会切换当前已加载比赛。
5. 加载会设置赛事/阶段、双方队伍、阵容、BO、起始阵营、BP 和系列赛比分，保留画布、输出设置、音乐和推送地址。缺省 BP、队标、教练不会继承上一场的内容。
6. 真实 GSI 的地图结束数据会归档到当前比赛。BO3 / BO5 达到所需胜场后才结束系列赛并填入下游晋级槽位。可以手动录入地图结果、系列赛结果、弃权胜方、延期或取消。
7. 未开赛时可「重新应用本场配置」，以应用刚更新的名单。比赛实际进行中禁止切场、卸载和手动覆盖本场赛果。

切换比赛后，上一场残留的 gameover 帧会暂缓采集，收到新比赛的 warmup / live 后开始处理。缺少完整回合采集的数据会保留可确认字段，未知统计显示为空，不补造伤害或 ADR。

## 网站拉取

「软件设置 → 自动获取比赛与锦标赛数据」或锦标赛页「设置与同步」均可配置：

- 拉取内容选择「锦标赛与赛程」。原有「单场比赛配置」继续使用。
- URL 示例：`https://stats.example.com/api/tournaments/{tournamentId}`。
- 可填写锦标赛 ID、网站 Bearer API 令牌、刷新间隔和时区；URL 也支持原有日期占位符。
- 默认只同步赛程缓存。开启「跟随网站指定的比赛」后，读取 `broadcastMatchId`。直播进行中保持当前配置，网站指定的下一场显示为待加载。
- `nextMatchId` 表示建议的下一场；即将进行与已加载比赛分别显示。直播线路通过每场的 `streamId` 标注，推荐下一场时按当前线路筛选。
- 导播端主动请求公网网站，网站无需回连导播机。导播机没有公网 IP 也可使用；完全断网时仍可加载已缓存比赛，原有推送队列联网后继续补传。

鉴权只发送给 JSON 拉取地址，不向图片服务器转发令牌；携带令牌的拉取不允许跨域跳转。令牌不随锦标赛导出或配置云同步。

## 最小 JSON

```json
{
  "format": "fluent-tournament-data",
  "version": 1,
  "tournamentId": "summer-cup",
  "teams": [{ "id": "a", "name": "Alpha" }, { "id": "b", "name": "Bravo" }],
  "matches": [{ "id": "match-001", "teamAId": "a", "teamBId": "b" }]
}
```

该示例省略了简介、阶段、图片、选手、阵容、赛程时间、BP 等内容，也可以正常导入和加载。只提供协议头及 `tournamentId` 可以先建立空锦标赛，之后增量补充。

| 数据 | 缺省行为 |
| --- | --- |
| `format`、`version`、`tournamentId` | 必填，识别协议和锦标赛 |
| 队伍、阶段、比赛的 `id`；选手 `steamId` | 提供对应条目时必填；SteamID64 必须用字符串 |
| `name`、简介、Logo、头像、立绘、国家/地区 | 可省略，名称回退到 ID，素材使用已有内容或默认显示 |
| `stages`、`players`、`teams`、`matches` | 可省略或为 `null`，增量更新时保留已有数据 |
| 阶段定义 | 省略时按比赛的阶段 ID 补占位阶段，未指定阶段的比赛归入默认手动阶段 |
| `roster`、`coachSteamId` | 可省略；新队伍默认空阵容和无教练，名单中的缺省选手资料可稍后补充 |
| `scheduledAt`、`group`、`streamId` | 时间待定、无小组、默认 `main` 线路；时间使用带时区的 ISO 字符串 |
| `bestOf`、`sideA` | 默认 BO3、A 队 CT；BO 支持 1/3/5 |
| `teamAId` / `teamBId` | 缓存赛程时可省略；加载时必须能确定两支不同队伍 |
| `veto`、`mapResults` | 新比赛默认空；更新时省略保留已有内容，明确 `[]` 清空该项 |
| `broadcastMatchId`、`nextMatchId` | 可省略，导播手动加载；`""` 清除该指定 |

顶层集合按 ID 合并：未出现的条目不被删除，`[]` 不表示删除整个集合。删除使用 `{ "id": "old-match", "deleted": true }`；选手使用 `steamId`。条目中的 `null` 按未提供处理，清除图片和文本使用空字符串，清空阵容使用空数组。

自动刷新只应用网站实际改变的字段，所以网站没变的旧数据不会覆盖导播手动调整的位置或名单。点击「保存并立即拉取」会按网站当前值重新应用缓存。网站更正本机已记录的结果时，应提供比已存记录更新的 `resultUpdatedAt`，否则自动同步保留本机已归档的赛果。

重复 ID、错误 SteamID、同队互打、循环晋级、同一轮同一分区重复安排队伍等错误会拒绝，不会部分覆盖配置。Logo 下载失败可保留原图片或使用默认显示，并展示提示。

## 赛制图和队伍位置

每个阶段分别显示单淘汰、双淘汰、小组循环、瑞士轮的流程说明与真实赛程：

- 单淘汰：胜方晋级连线。
- 双淘汰：胜者组、败者组、总决赛；负方来源使用虚线。需要总决赛重置时，由网站或手动补充实际重置场次与晋级规则。
- 小组循环：队伍交手矩阵、赛程和积分榜。矩阵行列按阶段队伍顺序排列。
- 瑞士轮：战绩分流说明、分轮对阵和当前队伍战绩；网站或人工决定下一轮配对与晋级条件。

网站可以直接设置下列字段；导播也可以在赛制图点击「调整队伍位置」「调整图中位置」修改并保存。

```json
{
  "stages": [{
    "id": "playoffs",
    "name": "淘汰赛",
    "format": "single-elimination",
    "teamOrder": ["a", "b", "c", "d"],
    "diagramPositions": [{ "id": "semi-1", "x": 24, "y": 64 }]
  }],
  "matches": [
    { "id": "semi-1", "stageId": "playoffs", "round": 1, "teamAId": "a", "teamBId": "b" },
    { "id": "semi-2", "stageId": "playoffs", "round": 1, "teamAId": "c", "teamBId": "d" },
    {
      "id": "final", "stageId": "playoffs", "round": 2,
      "sourceA": { "matchId": "semi-1", "outcome": "winner" },
      "sourceB": { "matchId": "semi-2", "outcome": "winner" }
    }
  ]
}
```

以上片段放在协议头之后。队伍的具体位置通过每场的 `teamAId` / `teamBId` 或 `sourceA` / `sourceB` 指定。`teamOrder` 为种子顺序与循环矩阵顺序，`diagramPositions` 为赛制图内的逻辑像素坐标，不影响 HUD 画布。双淘汰另可指定 `bracket: "upper" | "lower" | "grand-final"`。

手动指定槽位会解除该槽位的晋级来源，同轮直接参赛队伍换位时会交换原队伍位置。比赛进行中，当前比赛的队伍槽位保持锁定。赛制图布局坐标和顺序跟随云同步。

## 实时数据和完赛推送

`matchId` 始终是当前已加载的单场系列赛 ID；`tournamentId` 为其所属锦标赛。每张地图的完赛报告仍独立生成，归入同一个 `matchId`。锦标赛模式下，实时 GSI、击杀与完赛 JSON 附带 `tournamentId`，原有单场模式的协议继续兼容。

网站刷新赛程、浏览比赛详情或选中另一行，不改变当前推送归属。已经入队的击杀和完赛报告保留采集时的比赛 ID，重试不会改到新比赛。

## 可运行网站 API 示例

仓库 `examples/tournament-source/` 提供无第三方依赖的 Node.js 示例。将完整示例复制为同目录 `tournament.json`，复制 `.env.example` 为 `.env` 并填写令牌，然后运行：

```sh
node --env-file=.env api.mjs
```

默认监听 `127.0.0.1:32212`，公网网站反向代理该服务。导播端配置网站 HTTPS URL 与同一 Bearer 令牌。

- `GET /api/tournaments/demo-cup-2026`：获取 `tournament.json`。
- `POST /api/tournaments/demo-cup-2026/selection`：网站指定当前和下一场，JSON 如 `{ "broadcastMatchId": "demo-semi-1", "nextMatchId": "demo-semi-2" }`。

网站可直接修改其数据库后返回对应 JSON，本示例使用文件便于测试。实时和完赛接收继续使用已有独立 API 示例。

## 示例文件

- `public/examples/tournament-data.example.json`：完整四队单淘汰赛，包含名单和晋级关系。
- `public/examples/tournament-data.minimal.json`：允许省略数据块的最小示例。
- `public/examples/tournament-formats.example.json`：四种赛制图及网站指定队伍位置示例。
