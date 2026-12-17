# YuziCup × FluentStudio · Dual 112/192

**本地候选模型与源码接入包**　·　2026 年 12 月 16 日　·　[三组对比报告](REPORT.md)

对同一帧同时估计 1.75 秒内对敌击杀和 3 秒内交战的可能性。鱼籽杯交战模型与 FluentStudio 微调模型保留各自权重，低置信度时小幅提高即将交战的选手优先级。原有选镜策略继续控制镜头停留和切换。逐帧测试领先，连续回放击杀覆盖率与内置版接近。

**请同时使用源码适配和模型文件。** 只把 JSON 放进未接入的 FluentStudio，原预测器只认识其中的微调 Transformer，无法执行双模型评分。本包没有修改已安装的 Electron 应用，也不需要连接游戏、登录或联网。

## 立即运行

在本说明所在的 `package` 目录打开 PowerShell。示例和模块测试只需 Node.js，本次用 v24.24.0。最后一条命令另需 Python 与 NumPy。

```powershell
node .\example\demo.mjs
node --test .\tests\dual.test.mjs
python -B .\repro\verify_results.py
```

第一条命令输出示例帧中十个选手位的两项估计、两支路分数和优先级。示例取自验证录像，选手已替换为编号。第二条命令核验模型、两支路参考值、导播配置、切换与异常回退。第三条命令从包内的逐选手记录及镜头时间线独立复算命中、排序、概率误差和按录像抽样的区间，无需原始 Demo。预期最后一行为 `OK`。

## 接入 FluentStudio 源码

已匹配 [YQWhite/FluentStudio 331935a](https://github.com/YQWhite/FluentStudio/tree/331935ab45f57b4a7918df215b202f2c19d64763) 的预测器、特征模块和导播调用方式。请在该版本的单独源码副本操作。安装目录、app.asar 和已有改动的预测器不适用于本脚本。示例路径需改为对应的源码根目录。

```powershell
$source = 'D:\FluentStudio-source'
node .\integrate.mjs --check $source
node .\integrate.mjs --apply $source
node .\integrate.mjs --verify $source
```

1. `--check` 只读取文件，核对上游预测器、特征提取、导播入口、原模型和目标路径。版本不符或存在同名文件会停止。
2. `--apply` 把原预测器逐字节保存在 `server/observer/fluent-base.mjs`，增加三个 `yuzi-*.mjs` 模块和独立模型文件，最后替换预测入口。原版模型和原特征模块保持不变。`--verify` 复核接入文件。
3. 使用项目原有开发或构建流程加载该源码副本。在导播模型列表选择 **YuziCup × FluentStudio · Dual 112/192**，文件名为 `yuzi_dual_112_192.json`。原始模型仍是内置默认项。若使用独立的资源打包清单，需确认新文件随 `observer-assets/models/checkpoints` 一并分发。
4. 首次使用可先在本地 Demo 上试运行。有效双边对局帧调用 `evaluate` 时应返回 `dualStatus === 'dual'`。本次验证涵盖模块、配置校验和隔离环境下的接入及还原，未启动完整客户端或试播。

**恢复内置版**时先在模型列表切回 `fluent_kill_transformer.json`。如果还要撤销源码接入，关闭该源码副本的运行进程，再执行下列命令。脚本校验已接入内容，遇到本地修改会停止。它只还原原预测入口、移除本次新增且内容匹配的文件，不写用户配置。

```powershell
node .\integrate.mjs --restore $source
node .\integrate.mjs --check $source
```

## 在自己的调用端使用

```js
import { KillPredictor } from './server/observer/kill-predictor.mjs';
const p = new KillPredictor('./observer-assets/models/checkpoints');
p.loadModel('yuzi_dual_112_192.json');
p.updateStrategy({ autoSwitchEnabled: true, dualEnabled: true });
export function nextFrame(frame, nowMs) {
  const result = p.evaluate(frame, nowMs);
  return { status: result.dualStatus, observed: result.observed, players: result.predictions };
}
```

每条时间线创建一个实例，按时间顺序输入帧。换回合或跳播可调用 `p.resetSmoothing(true)`。如只需看原始预测，用 `p.predictFrame(frame, nowMs)` 取代此次 `evaluate`，避免两次写入同一历史。原有 `forwardTransformer` 只接受特征张量，直接调用它只能得到微调支路分数。

| 输出 | 解释 |
|---|---|
| `kill112` | 未来 112 tick 内有效对敌击杀估计 |
| `engage192` | 未来 192 tick 内造成伤害或击杀的估计，至少等于击杀估计 |
| `tuned`、`forest` | 两支路独立分数。旧规则没有找到合格对手时 `forest` 为 `null` |
| `priority` | 送入原策略的排序值，包含低置信度时的交战修正。请勿当作概率 |
| `predictions[i].dual`、`observed.dual` | 经 `evaluate` 后，在对应选手位上取得上述明细。原控镜字段仍用于原有策略 |

参考输入见 [example/frame.json](example/frame.json)。支持至多十名选手，两队均须有存活选手，身份标识应唯一且非空。推荐提供当前 tick、回合、地图、双方阵营、位置、方向、移动、生命值、护甲等原始字段。示例使用 `pastEvents`，普通调用可以使用原来的 `recentHurt` 和 `recentKill`。有明确时间的未来事件不会被用作过去的证据。

- 在调用端执行 `p.updateStrategy({dualEnabled:false})` 可退回微调版。恢复为 `true` 会重置平滑历史。没有额外引入客户端界面开关。
- 暂停、回合结束、身份冲突或必要状态不足时，有效的基础支路可单独工作。遇到 `frame-unavailable` 时请检查对局状态及字段。`dual-checkpoint-mismatch` 表示协同权重与代码绑定的校验值不符，应核对整包。基础 JSON 或 Transformer 本身损坏时需重新加载有效文件。
- 预测器仅接受与本包匹配的协同权重。自训文件需要独立评测并同步校验值。不要跳过权重验证。

## 评测资料与复现

| 文件 | 内容 |
|---|---|
| [模型](observer-assets/models/checkpoints/yuzi_dual_112_192.json) | 两套底层权重、双时间窗合并层及校准系数 |
| [固定协议](evaluation/protocol.json) · [训练选择](evaluation/locked.json) | 版本、训练分区、缓存哈希及选参结果 |
| [逐帧结果](evaluation/compare.csv) · [按录像与地图](evaluation/by-demo-map.csv) | 首选、前二、AUC、AP、概率误差。配对分数在 `native-paired.npz` 和 `uniform-paired.npz` |
| [逐次击杀](evaluation/kills.csv) · [时间线](evaluation/timeline.csv.gz) | 每次击杀的双方、击杀前视角和提前一秒的视角，均以录像内编号表示 |
| [分支贡献](evaluation/ablation.json) · [独立复核记录](evaluation/verification.txt) | 去掉分支输入后重训的结果、成对抽样和逐一剔除录像的结果 |
| [模块测试](evaluation/unit-tests.txt) · [接入测试](evaluation/source-integration.txt) | 包内测试与隔离源码副本的切换、还原记录 |
| [校验清单](SHA256SUMS.txt) | 包内文件 SHA-256。复算脚本默认一并检查 |

**主包可直接评分和复算指标。** 如需从特征重新训练或从头逐帧跑三套导播，请单独解压完整复现实验包，保留其目录层次。该包包含相同的 `package`、22 份特征缓存、7 份匿名时间线、对应事件结果、基准权重及上一轮对照输入。未包含原始录像、真实选手 ID 表或账号配置。原始训练和回放输入的清单见 [inputs.sha256](evaluation/inputs.sha256)。

在完整复现实验包内的 `FluentStudio-Dual-20261216\package` 运行。测试环境为 Python 3.14、Node.js 24，依赖见 [requirements.txt](repro/requirements.txt)。命令要求新的输出目录，避免覆盖原始评测结果。

```powershell
python -m pip install -r .\repro\requirements.txt
python -B .\repro\rerun.py ..\..\run-comparison
python -B .\repro\rerun.py ..\..\run-full --fit --ablation --replay
```

第一种复现实验使用锁定权重和缓存，重新通过 JavaScript 完成逐帧比较。完整模式另重训合并层、检查权重哈希、重新执行三项分支实验和 111,218 帧连续回放，核对镜头轨迹与击杀明细。硬件和数值库差异可能影响逐字节重训校验及计时。可先省略 `--fit` 和 `--ablation`，使用本包锁定的权重。只想复算已有结果时无需安装这一整组依赖。

原始 Demo 到匿名时间线的生成代码位于 `repro/telemetry.py`，需要 demoparser2 0.42.2 及单独保管的原始文件清单。完整复现实验从已生成的匿名缓存开始，无需这些原始文件。
