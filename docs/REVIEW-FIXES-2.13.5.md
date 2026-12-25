# 2.13.5 代码审阅整改记录

本次依据桌面《FluentStudio-代码审阅报告.md》整改，审阅基线为 `a50ef534b65fef2e724b46449e3cd6e13cb3986a`；组件版本为主端 2.13.5、Replay 2.12.5、云端 2.9.1。功能修复及后续 CI 测试修正已推送，最后一次构建对应 `b4172c4`。本机两端保护构建、安装包完整性及启动探针通过，主端、三个服务及部署资料的本地交付副本已更新。GitHub 的前置验证及两端 Build 均通过，只有 Actions 产物上传因 GitHub 存储额度已满而失败。后端 2.9.1 已部署；2026-12-25 已发布并激活两端客户端，官网与两个更新通道均已核验。

## 功能与数据完整性

| 条目 | 修改后的行为 | 主要实现与回归入口 |
|---|---|---|
| R01 账号工作文件归属 | 本地副本以账号、空间和切换代次共同标识。个人同步关闭时仍先处理归属；A 的文件先保存到 A 的副本，B 加载自己的副本或默认值。无法确认归属的旧数据进入隔离备份，由用户明确导入。建空间、恢复和切换串行执行并复核归属。上传在读请求体前取得写入凭据，分块接收、异步检查和最终落盘再次核对；临时上传置于不会随工作副本交换的独立目录，过期请求不能写入或清理新账号素材。 | `electron/local-work-copy.cjs`、`workspace-context.cjs`、`cloud-sync.cjs`；`server/local-write-guard.mjs`、`file-upload.mjs`；`tests/workspace-lifecycle.test.mjs`、`cloud-sync.test.mjs`、`local-upload-scope.test.mjs` |
| R02 交付依赖和服务协议 | 三个服务包及随包 CLI 从入口解析生产模块依赖，静态资源明确声明。输出先进入全新暂存目录，生成包含文件摘要、组件版本、提交和 API 能力的清单，再验证相对依赖。干净目录安装生产依赖后运行服务和 CLI 探针；API 探针实际调用桌面启动及结算。凭据、数据库、测试和 `node_modules` 不进入交付包。云端升级脚本也改用共用组件复制工具，避免继续沿用遗漏新模块的旧白名单。 | `scripts/delivery-core.mjs`、`verify-delivery.mjs`、`delivery-probe.mjs`、`export-delivery.mjs`、`cloud/deploy/copy-components.mjs`、`upgrade-cloud.sh`；`tests/delivery.test.mjs` |
| R03 锦标赛新建覆盖 | 新建从空表单开始，提交显式 `create` 模式并要求 ID 不存在；编辑提交 `update`、原 ID 和修订值。重名新建及过期编辑均拒绝，不能用空白表单覆盖旧赛程。 | `server/tournaments.mjs`、`src/studio/panels/Tournaments.tsx`；`tests/tournaments.test.mjs`、`scripts/tournaments-smoke.mjs` |
| R04 画布跨副本覆盖 | 服务端为工作副本和每套布局签发独立标识，默认布局同样有真实修订号。保存原子检查账号、空间、切换代次和布局修订；冲突保留 409 及错误码。旧稿可下载，回到原归属后可另存为新的非活动布局，恢复稿不会直接改变播出。 | `server/work-copy-context.mjs`、`server/index.mjs`、`CanvasEditor.tsx`；`tests/layout-work-copy.test.mjs`、`scripts/canvas-consistency-smoke.mjs` |
| R05 保存响应覆盖后续编辑 | 一次保存记录提交快照和编辑版本。成功响应只推进已保存基线；保存期间产生的新改动、选择和后续撤销记录继续保留，仍显示未保存。旧副本保存的迟到响应不能替换当前副本。 | `shared/canvas-editor-state.mjs`、`CanvasEditor.tsx`；`tests/layout-work-copy.test.mjs`、`scripts/canvas-consistency-smoke.mjs` |
| R06 团队大清单 | 个人和团队两个准确的同步 prepare 路径共用 1 MiB JSON 解析限制；普通接口仍保持原限制。文件数和字节数分别校验。失败退出提供当前归属的本地备份及恢复入口。 | `cloud/http.mjs`、`cloud/sync.mjs`、`electron/workspace-context.cjs`；`cloud/tests/sync.test.mjs`、`workspace-sync.test.mjs` |
| R07 团队长传被个人状态取消 | 普通状态查询和长任务复查均使用同步引擎自己的路由前缀。个人关闭不取消团队传输，真实团队停权仍中止任务；被替代或取消的上传会话得到处理。 | `electron/cloud-sync.cjs`、`cloud/sync.mjs`；`tests/cloud-sync.test.mjs`、`workspace-context.test.mjs` |
| R08 外部 ID 阻断本地归档 | 采集开始时冻结本地赛事、比赛、空间和加载代次，另存对外比赛 ID。本地归档按冻结的绑定执行，对外推送按外部 ID 发送；关闭推送、手动 ID、空 ID 或迟到回调不会重新绑定当前界面比赛。 | `server/match-report.mjs`、`result-push.mjs`、`tournaments.mjs`；`tests/tournaments.test.mjs`、`result-push.test.mjs`、`scripts/tournaments-smoke.mjs` |
| R09 OBS 断线回放恢复 | 主机断线保留播放及原场景信息，并进入可恢复状态。允许重连后检查 OBS 当前场景，不覆盖导播已经手动切换的新场景；另提供“确认已恢复直播”的人工恢复入口。确认直播安全后才释放副机，重复返回不重复执行。 | `electron/replay-controller.cjs`、`native/ReplayWorker/Program.cs`、`ReplayControl.tsx`；`tests/replay.test.mjs`、`replay-native.test.mjs` |
| R10 退出末段语音索引 | 停止新命令与接收收尾录音分开。收尾事件带启动时的账号和录音代次，按原 owner 入索引；主进程与语音工作进程统一退出预算。持久化待索引 sidecar 支持超时或异常退出后的幂等恢复，不把 A 的片段登记给 B。 | `electron/voice-controller.cjs`、`voice-worker.cjs`、`main.cjs`、`native/VoiceWorker/capture.py`、`server/listen-in.mjs`；`tests/voice.test.mjs`、`listen-in.test.mjs`、`native/VoiceWorker/check_capture.py` |
| R11 归档进出容量不一致 | 两种包各自共用进出容量规则，包含单文件、清单、条目数、解压总量及最终 ZIP 大小。超限导出在成功下载前明确失败，不再生成同版本无法导入的“成功包”。保持原格式与旧包迁移规则，重复素材去重后仍计入完整预算。 | `server/package-media.mjs`、`archive.mjs`、`config-package.mjs`、`layout-package.mjs`；`tests/archive.test.mjs`、`config-package.test.mjs`、`layout-package.test.mjs`；`scripts/archive-compatibility-probe.mjs` |
| R12 数据来源基线串空间 | 差异基线按账号、空间、来源类型、URL 和比赛或锦标赛标识保存。新作用域首次拉取使用完整数据，返回原作用域仍保留其手工修改；整份配置恢复显式使不适用基线失效，切换途中不应用结果。 | `server/data-source.mjs`、`electron/main.cjs`；`tests/data-source.test.mjs` |
| R13 比分改判旧胜者 | 普通结果按当前比分计算胜者；弃权、判罚等使用显式裁决模式，必须指定合法队伍和原因。两种模式有独立验证，已进行的下游比赛继续受保护。 | `shared/tournaments.mjs`、`server/tournaments.mjs`、`Tournaments.tsx`；`tests/tournaments.test.mjs`、`scripts/tournaments-smoke.mjs` |
| R14 新旧计量统一展示 | 管理后台合并旧租约与桌面授权记录，统一来源、状态、分页和筛选，累计已结算时长不重复计算。未关闭的离线授权单独显示，不等同于在线直播；后台先启动也会初始化桌面计量表。 | `cloud/admin-usage.mjs`、`admin.mjs`、`admin-ui/app.js`；`cloud/tests/admin-usage.test.mjs` |
| R15 同步误报成功 | 同步操作返回明确阶段，仅 `synced` 显示完成；错误码贯穿云端、桥接层和界面。版本冲突、文件未到齐、内容校验失败、停权、取消分别处理，只有真实版本冲突提供覆盖取舍。 | `cloud/sync.mjs`、`server/account-bridge.cjs`、`electron/cloud-sync.cjs`、`workspace-context.cjs`、`Studio.tsx`、`Account.tsx`；`tests/cloud-sync.test.mjs`、`workspace-sync-ipc.test.mjs` |
| R16 编辑器双模拟时钟 | 编辑器一次接管比赛、状态和 GSI，同一帧批量通知。接管后屏蔽对应远端流，服务端不再向编辑器发送竞争模拟帧。HUD 关闭或连接重建期间保留编辑器和本地时钟；正式输出继续跟随直播数据。 | `server/index.mjs`、`src/state/store.ts`、`Overlay.tsx`、`Studio.tsx`；`tests/account-bridge.test.mjs`、`scripts/canvas-consistency-smoke.mjs` |
| R17 临时混音重启残留 | 临时混音按账号分目录，持久记录创建、过期及播放占用。启动、定期维护、换号和退出时处理已结束任务；清理仅作用于记录中的自有临时文件，不根据 UUID 名称猜测永久录音可删。 | `server/listen-in-temporary.mjs`、`listen-in.mjs`；`tests/listen-in.test.mjs` |
| R18 推送末次写盘卡忙 | 请求和 busy 状态在 finally 中释放。远端已确认但本地待落盘时先重试本地保存，避免立即重发；需要重发仍沿用 reportId 和幂等键，界面区分该状态。 | `server/result-push.mjs`、`src/studio/ResultPushSettings.tsx`；`tests/result-push.test.mjs` |
| R19 交付部分替换 | 所需客户端、更新包、安装器及服务先在暂存区生成并验证，再交换正式目录。源、目标、备份和日志禁止重叠。每次重命名前持久记录意图和文件身份，每次构建保存独立日志，未恢复事务会阻止后续构建覆盖。可捕获失败执行本地回滚；进程中断可用专用 CLI 核对日志并恢复旧交付，失败候选保留。服务验证在发布前执行，第二步发布失败明确记录可能部分远端成功，不提示全部完成。 | `scripts/artifact-promotion.mjs`、`recover-artifact-promotion.mjs`、`protect.mjs`、`delivery-core.mjs`、`create-update-package.mjs`、`build-online.ps1`；`tests/delivery.test.mjs`，8 项含 4 个重命名边界的进程强制退出恢复 |

## 性能与长时间运行

以下数字是本机受控样本，不能换算为所有机器的帧率收益。归档基准为 Windows x64、Node v24.3.0，各样本使用独立进程和相同合成素材；主线程停顿来自 5 ms 心跳，RSS 为包含工作线程的进程峰值。

| 条目 | 已实施内容 | 已取得的测量或回归 |
|---|---|---|
| F01 配置提交 | 一次 HTTP 提交只规范化一次；只复用已成功提交且递归冻结的可信分支，新增 JSON、变更分支、导入和跨字段引用仍校验。活动布局按变化捕获，批量导出一次建索引。赛事只读状态按真实修订缓存。磁盘替换成功后才推进内存和通知。 | `tests/settings-commit.test.mjs` 联同 Studio 配置测试 14 项通过，包含重命名失败时旧文件字节、内存和通知不前进。7,252,241 字节赛事集合的 30 次状态读取样本，平均 25.22→0.138 ms，p95 32.36→0.164 ms。保存及并发 GSI 的四组实测见下表，复现入口为 `scripts/benchmark-settings.mjs`。 |
| F02 归档阻塞和峰值内存 | 两类包共用工作线程归档层，逐文件校验、摘要、CRC、压缩并写入暂存 ZIP。HTTP 读取已完成文件流，取消或失败清理自己的暂存资源。导入逐项展开，保留路径、内容、摘要及回滚检查。保护构建内嵌归档 worker，并执行字节码探针。 | 254 MiB 布局素材：最大心跳延迟 2892→14 ms，峰值 RSS 332→216 MiB；504 MiB 完整包素材：6128→14 ms，582→279 MiB。64 MiB 难压缩素材两种格式的延迟由约 1631/1680 ms 降至约 11/14 ms。2 MiB 小包受 worker 启动影响，总时间约 33–35→58–65 ms，不能宣称所有包更快。复现：`scripts/benchmark-archives.mjs`。 |
| F03 配对素材重复读取 | 素材清单与文本设置分开缓存，复用受控内容文件的摘要；身份、大小、时间或显式恢复信号变化时失效。异步按需读取缺失文件，过期结果丢弃，接收文件仍校验。 | 100 张各 1 MiB 图片：冷轮 100 次内容读取；未变化轮 0 次；替换一张 1 次；切换目录或恢复后重新校验。回归：`tests/replay-assets.test.mjs`、`replay.test.mjs`。 |
| F04 编辑器空闲测量和历史 | 静止预览改为尺寸、DOM、字体、场景及交互事件驱动的合帧测量，动画时保留必要更新；数值未变不提交新测量结果。所有编辑共用最多 80 个历史点的入口。 | 浏览器探针以 128 元素静止 60 秒，静态布局读取及测量计数为 0；慢保存期间新增和撤销重做保留。复现：`scripts/canvas-consistency-smoke.mjs`。 |
| F05 空闲同步扫描 | 本地修改主动标脏并合并，远端修订检查与低频本地校准分离；重复 resume 不重置已有调度，提交前仍复核素材一致性及权限。 | 受控 10 分钟、一个素材样本：75 次远端状态查询、9 次本地扫描或属性校准、0 次不必要的素材内容重读。此为计数测量，未据此宣称 CPU 降幅。回归：`tests/cloud-sync.test.mjs`。 |
| F06 重复历史载荷和导播派生值 | 完赛战报单独版本化，初次连接、重连、恢复输出和内容变化时发送完整战报，常规帧只携带版本引用；客户端仅用匹配版本恢复战报。导播录制菜单、路径副本和长度按实际配置、路径、地图及时长缓存，失效目标清理继续执行。 | 31 帧一路订阅含完整战报消息：465,909→339,924 字节，减少 27.04%；四路共 124 帧：1,874,424→1,370,484 字节，减少 26.89%。80 镜头区域、500 点路径、10,000 次派生样本约 61.8→1.13 ms，菜单、复制及长度扫描各执行一次。复现：`scripts/benchmark-finished-map.mjs`、`benchmark-recorder-cache.mjs`；回归：`tests/finished-map-channel.test.mjs`、`observer-recorder-cache.test.mjs`。 |
| F07 卸载节点和取消计时器 | HUD 按当前舞台成员移除强引用记录，弱引用保存不需遍历的原始样式；回放所有自建计时器统一通过登记的取消入口回收。 | 浏览器连续 100 次 DOM 替换后脱离舞台的保留项为 0；回放重复播放、修正时钟和停止后的计时器回到空闲基线。回归：`scripts/canvas-consistency-smoke.mjs`、`tests/replay.test.mjs`。 |

配置保存基准在独立父进程每 20 ms 发送 GSI 时，连续执行 12 次小标题补丁。每组前后使用完全相同的初始配置，预热后计数；HTTP 延迟包含接收、校验、同步序列化和写盘、通知以及完整响应读取。这里的“前”使用此次 F01 优化前的服务入口和当前依赖模块，不是重新运行整个旧版本。接近上限的赛事库为 8,108,850 字节。

| 布局数 / 赛事库 | 保存 p95（ms，前→后） | GSI 响应 p95（ms，前→后） | 最大心跳延迟（ms，前→后） |
|---|---:|---:|---:|
| 1 / 空 | 9.0→4.5 | 8.2→1.4 | 12.5→13.6 |
| 1 / 接近 8 MiB | 248.8→172.1 | 188.9→104.2 | 229.5→148.0 |
| 30 / 空 | 64.7→5.8 | 48.5→1.1 | 59.4→11.5 |
| 30 / 接近 8 MiB | 305.1→228.0 | 244.5→125.6 | 286.9→198.8 |

每组 12 次提交的规范化次数从 24 降至 12，写盘、重命名和通知均保持 12 次。30 套布局样本的画布等分区验证从 744 次降至 12 次；未修改赛事库在提交期无需重新验证。大配置仍有约 199 ms 最大心跳停顿，表明同步序列化、磁盘持久化及响应载荷还需要后续处理；小配置最大心跳也没有全面下降。

## 验证范围与明确限制

- 最后一次本机 Node 24.24.0 根业务整库运行共 662 项，661 项通过、1 项跳过、0 项失败；随后指定新构建的原生 Replay Worker，补跑被跳过的 OBS 联动测试通过。云端全套 94 项通过，TypeScript 检查及 5,588 条语言消息检查通过。2.9.1 三个交付包均完成干净生产依赖安装、服务加载和 CLI 探针，API 桌面启动与结算均返回 200。
- 分模块验证还包含配置提交及 Studio 配置 14 项、交付事务 8 项、归档新旧四向互读和保护字节码中的 worker 往返。浏览器探针覆盖画布慢保存、跨作用域恢复、技术暂停、HUD 开关、重连和 DOM 清理。实际主端打包界面通过语言选择、配置导航、付费权限锁、账户弹窗保留同一工作台以及停用输出时不加载 HUD 的检查；Replay 启动探针单独验证 3209 端口及拒绝主端游戏写操作。
- GitHub 初次验证停在开播检查浏览器测试附近，已修正该测试的清理顺序为关闭浏览器、关闭服务、最后删除临时目录，并增加阶段日志。另一个安装器测试误报来自 Runner 的 `RUNNER~1` 短路径与注册条目的长路径比较，现于创建测试目录前统一规范路径；真实短路径环境下 17 项安装器集成测试全部通过，保留精确路径、图标、卸载命令和快捷方式断言，未修改生产安装器。
- CI 拆分语言、安装器、根业务、云端及干净交付检查，分别设置超时，业务回归最多并行两个测试文件。[此次验证运行](https://github.com/YQWhite/FluentStudio/actions/runs/51581405728) 的前置验证全部通过：安装器 17/17；根业务 640 项通过、6 项跳过、0 项失败；云端 94/94；三个交付包的生产依赖、服务、CLI 和 API 启动/结算探针通过。CI 的六个跳过项是五个需要 FFmpeg/FFprobe 的编码测试及一个需要指定工作程序的原生联动测试，均已在本机单独或整库覆盖。
- 该运行的主端、Replay `Build and verify the protected installer` 步骤均成功，并生成安装包及完成事务日志。两个任务的最终状态仍为失败，原因均为之后的 `upload-artifact` 返回 `Artifact storage quota has been hit`；这是 GitHub Actions 存储额度，不是本次代码构建错误，也不是 S3 存储错误。产物保留时间仍为一天。本记录没有把整个 workflow 描述为全绿。

本机安装包构建记录（两端均以顺序执行的完整保护流程生成）：

| 组件 | 文件 | 大小（字节） | SHA-256 |
|---|---|---:|---|
| 主端 2.13.5 | `build-online/releases/Fluent-Studio-2.13.5-win32-x64-Setup.exe` | 236542516 | `1ac85d09d7203aed070e90071dcdbe7cda33f6a4027f99157f816e42cd17ea20` |
| Replay 2.12.5 | `build-replay/releases/Fluent-Studio-Replay-2.12.5-win32-x64-Setup.exe` | 315814133 | `f6c26e1194504dd4cb41395908fa379f21d708e77a72d9976398aae25638f1bf` |

两份安装包的元数据大小和摘要均与实际文件一致；构建事务日志均已进入 `complete`，旧交付副本保留在 `.local/build-backups`。线上发布包与上表本地产物的大小和摘要一致。

### 线上发布记录（2026-12-25）

- 主端 2.13.5 和 Replay 2.12.5 均按可选更新发布并激活；同版本签名界面已先行发布。
- 主端包含从 2.13.4 升级的差量包，大小为 53,421,861 字节，SHA-256 为 `1b210985c65b791cd2836c38c98830a8afa10df5b443d9d829d31e18b95c5c0f`。
- 发布器对 S3 完整包及差量包进行完整回读并重算摘要后，才事务性登记版本和更新通道。外部探针另用实际原生更新校验函数验证清单签名及下载描述，公网 S3 范围请求均返回 206；两端安装器 footer、载荷大小与摘要、差量 ZIP 头均匹配本地产物。
- [官网](https://fluent.shamirocloud.cn/) 对外版本分别为主端 2.13.5、Replay 2.12.5；API、管理后台和官网健康接口均返回 2.9.1。
- 后端升级已保留 `/var/backups/fluentstudio/20261224T122107Z` 备份。服务器上传使用 SSH/SCP 直连；本机网页和 API 核验使用 7890 代理。此次中断产生的安装包临时文件已清理，既有旧版本与构建日志未作删除。
- 配置序列化和磁盘写入目前仍在服务线程同步执行。F01 缩减重复验证和复制，尚未实现独立、有序的异步持久化队列；大配置保存仍可能阻塞，应保留并发 GSI 基准作为后续依据。
- 布局包保留 32 MiB、完整配置包保留 64 MiB 单素材兼容上限，并继续检查整包预算。40 MiB WAV 可在本地上传和使用，但布局包导出会清楚拒绝，不裁剪、不静默遗漏；完整备份中任何超限素材也不能被无提示排除。此轮没有推出大素材新归档格式。
- 导入 API 仍持有收到的压缩包 Buffer，逐项解压减少的是展开后同时驻留的素材；不能把它描述为全程零拷贝或所有内存常数化。
- F06 已拆出完赛战报的实时传输；`director:tick` 和 HLAE 兼容快照仍保留原有路径字段，本轮缓存其派生计算，没有另建路径传输协议。
- OBS 当前输出无法确认时仍需导播人工核实直播画面。恢复按钮提供明确操作，不自动假定 OBS 断线意味着直播已经恢复。
- 发布事务可以回滚可捕获的本地错误，也已验证四个重命名边界强制退出后的显式恢复。恢复入口为 `node scripts/recover-artifact-promotion.mjs --root <交付根目录> --journal <事务日志>`；它只恢复本地产物。遇到文件身份或位置含糊时保留现场并拒绝猜测覆盖。远端两个独立发布动作不是分布式原子事务，恢复日志不能撤销已经激活的远端版本，重试发布前仍须核对线上状态；这些进程退出用例也不等同于实际断电和磁盘故障验证。
- 本轮未据本机 Win11 结果宣称实际 Win10 现场验证通过，也未重新修改受固定摘要约束的观察模型实验基线。

## 结构和后续维护

配置提交新增可信快照验证、工作副本上下文和上传写入凭据的共用边界；画布提取统一历史及保存版本判断；个人与团队同步共用流程、通过作用域参数表达差异；布局与完整备份共用归档引擎。此次保留现有业务迁移、授权和输出接口，不作大范围机械拆分。

三个云端服务健康响应改从组件版本及构建清单派生，交付清单同时记录提交、文件摘要和能力。CI 在双端构建前增加语言检查、根业务测试、云端测试和干净交付验证，保留既有类型检查、保护探针、安装器验证及资源一天过期配置。
