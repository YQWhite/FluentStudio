# 双模型切镜 V2 · 使用说明

[完整评测报告](REPORT.md)　/　[可逐次查看的镜头对照](review.html)　/　[四组数据表](evaluation/comparison.csv)　/　[模型文件](observer-assets/models/checkpoints/yuzi_dual_112_192.json)

本包为鱼籽杯 × FluentStudio 导播源码适配。已完成离线回放、配置测试和隔离源码副本接入测试。未改动已安装的软件、仓库或线上默认配置。

**升级重点是切镜代码。** V2 继续使用 V1 的双模型文件和名称。仅替换 JSON 不会启用新策略。新策略启用时，有效对局中 `evaluate` 的 `cameraMode` 为 `adaptive-v2`。

## 立即查看和试跑

直接打开同目录的 [review.html](review.html) 即可离线查看 1,211 次击杀、逐帧视角和时点覆盖率。上方选择录像及提前量，下方选择对照组和筛选范围，支持逐次查看最后 3 秒。视角编号为 P1 至 P10，轨迹由记录生成，不含视频和真实玩家身份。

在本说明所在的 `package` 目录执行以下命令。运行环境为 Node.js v24.24.0、Python 3.14，均只使用内置模块。无需启动游戏、客户端或服务器。

```powershell
node .\example\camera-demo.mjs
node --test .\tests\dual.test.mjs .\tests\camera.test.mjs
python -B .\repro\verify.py
python -B .\repro\audit_review.py
```

第一条命令调用 V1 和 V2，按时间顺序处理验证录像的首个连续片段。输出切镜时刻、目标和当前原因，并逐帧比对全部 417 个参考视角。第二条运行 18 项测试。第三条从封存的逐帧记录独立重算四组覆盖率、切镜稳定性、整场重采样区间和时间曲线。第四条检查复盘页结构、脚本语法和内嵌数据。单帧打分示例仍在 `example/demo.mjs`，其中 `priority` 为原评分层的排序值，实际观察对象以 `evaluate().observed` 为准。

## 接入源码

适配 [FluentStudio 331935a](https://github.com/YQWhite/FluentStudio/tree/331935ab45f57b4a7918df215b202f2c19d64763) 及上一版鱼籽杯双模型源码补丁。使用独立的该版源码副本，先关闭该副本的运行进程。示例路径应替换为包含 `server` 与 `observer-assets` 的源码根目录。请勿指向已经打包的安装目录或 app.asar。

```powershell
$source = 'D:\FluentStudio-source'
node .\integrate.mjs --check $source
```

检查结果会区分原版源码和 V1。按结果只执行对应的一条接入命令，再执行验证。

| 当前状态 | 操作 |
|---|---|
| 干净原版，检查结果为 original | `node .\integrate.mjs --apply $source` |
| 已接入上一版，检查结果为 V1 | `node .\integrate.mjs --upgrade $source` |
| 已是 V2，核对已接入文件 | `node .\integrate.mjs --verify $source` |
| 从 V2 恢复 V1 源码 | `node .\integrate.mjs --downgrade $source` |
| 从 V2 恢复原始源码 | `node .\integrate.mjs --restore $source` |

脚本核对导播入口、特征模块、原始检查点以及已存在的适配文件，拒绝覆盖不匹配的内容。新装时保留原预测器的逐字节副本 `server/observer/fluent-base.mjs`。升级只新增 V2 所需文件并替换预测入口。降级和还原仅移除内容仍符合校验值的对应文件。恢复原版前先在应用内选择原模型，脚本不修改用户账号配置。用 V1 自带的 `--restore` 可从 V1 再恢复原版。

接入后按 FluentStudio 原有构建方式加载该源码，选择 **YuziCup × FluentStudio · Dual 112/192**，再开启自动切镜。若构建使用固定的资源清单，请确保包含 `observer-assets/models/checkpoints/yuzi_dual_112_192.json` 和新增的导播模块。V2 只在选中有效的双模型、自动导播打开、对局帧有效时参与选镜。内置原版仍使用原有策略。

## 接口与快速回退

```js
import { KillPredictor } from './server/observer/kill-predictor.mjs';
const p = new KillPredictor('./observer-assets/models/checkpoints');
p.loadModel('yuzi_dual_112_192.json');
p.updateStrategy({ autoSwitchEnabled: true, dualEnabled: true, dualCameraEnabled: true });
export function observe(frame, nowMs) {
  const r = p.evaluate(frame, nowMs);
  return { view: r.observed, mode: r.cameraMode, state: r.cameraState, scores: r.predictions };
}
```

每场或每个回放时间线使用独立实例。按时间顺序提供当前帧与递增的毫秒时间，相同实例不要对同一帧先打分再选镜。回合、来源切换或时间倒退时控制器会重置，主动跳播也可调用 `p.resetSmoothing(true)`。输入格式见 [单帧样例](example/frame.json)，完整调用示例见 [连续回放](example/camera-demo.mjs)。

- **回到 V1 控镜**　执行 `p.updateStrategy({dualEnabled:true,dualCameraEnabled:false})`，保留双模型并交还原策略。
- **回到微调评分**　执行 `p.updateStrategy({dualEnabled:false})`，继续用当前 JSON 中的微调 Transformer。
- **重新启用 V2**　执行 `p.updateStrategy({dualEnabled:true,dualCameraEnabled:true})`。更改模式会重置镜头和平滑状态。
- **回到内置原版**　在已包含原模型的源码环境里选择 `fluent_kill_transformer.json`。主包不重复附带该原版检查点。
- **关闭自动切镜**　执行 `p.updateStrategy({autoSwitchEnabled:false})` 后不提供自动目标。人工接管、电影镜头、配置和录制模式仍由原有导播入口控制。

`observed.reason` 表示实际保持或切换的原因。`cameraState.leader` 为当前领先选手，`pending` 为待确认目标，`confirmationMs` 是同一目标已连续确认的时间，`remainingMs` 是当前决策所报告的剩余时间。`leaderScore`、`observedScore` 是策略分数。击杀与交战概率估计分别读取 `predictions[i].dual.kill112` 和 `engage192`。暂停或输入不完整时可能回退到原控镜流程，协同权重不匹配时会报告 `dual-checkpoint-mismatch`。

### V2 参数

下列参数可通过 `updateStrategy` 传入。它们属于源码接口，未另加客户端设置页。默认值对应本次评测，改变参数后需要重新验证。

| 参数 | 默认值 | 用途 |
|---|---:|---|
| `cameraMinMs` | 1500 | 存活视角遇到强信号时的最短停留 |
| `cameraNormalMs` | 3250 | 普通候选的基础停留时间，较强候选可提前 750 ms |
| `cameraContactMs` | 625 | 当前交战重点保护时间，击杀后保护再延长 250 ms |
| `cameraDeathMs` | 750 | 死亡过渡参考值，紧急时可缩短，受最短总停留及原死亡上限共同约束 |
| `cameraMargin` | 0.078 | 基础切换优势，结合当前交战、近期切镜密度和候选强度调整 |
| `cameraIdleMs` | 13000 | 平静期视角轮换间隔 |

V2 使用独立的时间确认和动态阈值。V1 的 `hardMinHoldMs`、`minHoldMs`、`confirmTicks` 和旧判定分差等不直接控制 V2。V2 保留自动开关、回切开关与冷却、交战及死亡上限、道具和闲时轮换偏好。强势候选、接触保护和普通候选使用不同的确认时间，不能将所有设置理解成硬锁。

## 从完整复现包重新运行

主包已有全部四组结果与独立复核脚本。完整复现包额外提供 22 份匿名帧、独立事件标签和原版与微调版参考权重，共 46 个输入文件，校验值见 [inputs.sha256](evaluation/inputs.sha256)。两个压缩包是替代关系，单独解压完整包即可。请保留 `cache`、`work` 与 `package` 的相对位置。

在完整包的 `package` 目录执行任选一种复现实验。给每次实验使用一个尚不存在的输出目录。默认并行 5 组，`--workers` 可调整为 1 至 8。

```powershell
python -B .\repro\rerun.py ..\run-frozen
python -B .\repro\rerun.py ..\run-selection --select
```

默认模式会核验输入、重建适配代码、运行验证片段与测试组回放、复算统计，并逐帧核对结果。`--select` 模式还会在 14 份训练和 1 份验证录像上重建信号，重复最后一轮 72 组配置的筛选，确认策略与锁定值一致。若只需准备新的独立运行目录和校验依赖，可使用 `--prepare`。硬件不同会影响耗时，复现检查对比镜头轨迹、切换与事件，跳过耗时一致性要求。

本次开发已经运行策略筛选、四组回放及结果复算。`rerun.py` 的新建目录、源码重建与样例已单独测试。数据从匿名帧开始，排除了真实账号和原始录像。额外保留的 `repro/prepare.py` 记录本轮从原始 Demo 生成训练帧的方法，只有从源文件重新导出时才需要原始录像清单及 demoparser2 0.42.2。

## 文件位置

- [镜头决策](server/observer/models/yuzi-camera.mjs)　[评估入口](server/observer/kill-predictor.mjs)　[带决策接入点的预测器](server/observer/fluent-camera.mjs)
- [最终参数](evaluation/selection.json)　[代码和数据锁定](evaluation/runtime-lock.json)　[逐录像结果](evaluation/comparison.csv)
- [完整击杀清单](evaluation/kills.csv)　[切镜记录](evaluation/switches.csv)　[四条轨迹](evaluation/timeline.csv.gz)
- [模块测试](evaluation/unit-tests.txt)　[接入验证](evaluation/integration.txt)　[独立复核](evaluation/verification.txt)　[包内文件校验值](SHA256SUMS.txt)
