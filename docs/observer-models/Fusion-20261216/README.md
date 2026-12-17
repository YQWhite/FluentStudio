# 鱼籽杯 × FluentStudio 双输出模型 v1

[查看对比报告](REPORT.md)　·　[权重文件](fusion.json)　·　[逐场与分地图结果](evaluation/metrics.csv)

本包是本地离线候选，包含两套已冻结基础模型、联合预测层、特征适配器、推理程序、匿名示例和训练评估记录。模型格式为 yuzibei-fluent-dual-v1。原版 FluentStudio 的单输出模型加载器无法直接读取这个文件，不要覆盖安装目录的 fluent_kill_transformer.json。请使用随包的运行程序。代码和训练资料仅用于本机开发验证，未核实对外分发许可。

## 快速试用

解压后在含本文件的目录运行。示例需要 Node.js 24，无需安装 npm 包。该命令读取随包提供的一帧真实匿名输入。

~~~powershell
node .\runtime\fusion.mjs
~~~

[示例输入](example.json) · [预期结果](example-output.json)。第一位选手的 pEngage 约为 0.7184，pKill 约为 0.4389。每个选手一条记录，两个概率可以同时为正，不能求和。输出槽位按 CT 在前、T 在后、阵营内按标识排序，slot 为 1 到 10。它是本帧的模型槽位，换边会改变，不能直接视为直播切换编号。

| 字段 | 定义 |
| --- | --- |
| pEngage | 未来 192 tick 内造成伤害或击杀的概率 |
| pKill | 未来 112 tick 内取得有效对敌击杀的概率 |
| alive | 是否存活。出局选手两个概率都为零 |
| legacyAvailable | 旧模型是否给此选手生成有效候选。缺少候选时融合模型仍能输出 |

## 从一份原始 Demo 读取指定帧

Node.js 与 Python 均需在 PATH 中。验证环境为 Python 3.14、demoparser2 0.42.2、pandas 3.0.6。示例中的路径和 tick 请替换为同一份实际录像中的有效回合时刻。

~~~powershell
python -m pip install demoparser2==0.42.2 pandas==3.0.6
python -B .\demo.py "D:\Matches\sample.dem" 12418
~~~

该脚本只读本机文件。要求 64 tick/s，五对五、阵容完整、双方至少一人存活、已结束冻结期，并有前 8 tick 的运动数据。回合尾段不足三个完整预测秒时，输出解释需要谨慎。代码不连接游戏、服务器或直播软件。

## 在代码中调用

~~~javascript
import { loadFusion } from './runtime/fusion.mjs';
import fs from 'node:fs';
const model = loadFusion();
const { frame } = JSON.parse(fs.readFileSync('example.json', 'utf8'));
const results = model.predict(frame);
const first = results.filter(r => r.alive).sort((a,b) => b.pKill - a.pKill)[0];
console.log(first);
~~~

批量输入可运行 node runtime/fusion.mjs --stdin。每行一个完整 frame 对象，UTF-8 JSON，输出每行是十个槽位的结果。不要在流模式中发送外层示例对象。

[frame.py](runtime/frame.py) 中的 prepare_frame 接受当前和 8 tick 前的两组原始选手状态、地图、当前 tick、回合开始 tick、近期事件与回合序号。字段及用法见 [demo.py](demo.py)。Python 层生成匿名的 players、bomb、legacy 及 history。legacy 为每个槽位的基础规则分和八项原特征，没有候选用 null。history 为造成伤害、受到伤害、获得击杀、对当前存活选手造成伤害和受到当前存活选手攻击的时间衰减信号，包含相应的死亡事件。模型只使用当前时刻及之前的事件。不能用事后统计回填。

## 复算

训练用矩阵另存为 FluentStudio-Fusion-Matrices-20261216.zip。将主包和矩阵包解压到同一父目录，打开主包目录。refit.py 只读取 14 份训练和 1 份验证数据，写入一个尚不存在的新目录。首次与复训的检查点均已按 SHA-256 验证。

~~~powershell
python -m pip install -r .\reproduce\requirements.txt
python -B .\reproduce\refit.py ..\FusionMatrices ..\NewFusionRun
~~~

[源文件快照](reproduce/source/) 保存本次数据准备、训练、对比及核验实现，完整重做特征提取还需原始录像、旧项目封存工作器及上轮训练和评分目录，未将这些原始材料打入主包。直接复训使用单独矩阵包即可。基础编码器和特征工程来自 [FluentStudio 331935a](https://github.com/YQWhite/FluentStudio/tree/331935ab45f57b4a7918df215b202f2c19d64763)，森林、候选规则和快照适配器来自鱼籽杯 12 月 15 日归档。

## 评估文件

- evaluation/metrics.csv 中 kill112、event192 分别对应上次击杀和交战基准。uniform64 为固定间隔概率评估。common 为旧模型有候选的子集，full 为全体存活选手。calibratedBaseline 为真表示三个参照模型使用训练集共同候选拟合的各任务校准参数。full 沿用相同的校准参数。
- native-predictions.csv.gz 和 periodic-predictions.csv.gz 是匿名逐选手输出。legacy、original、tuned 是原始分数，空值表示无候选。fusion_event、fusion_kill 是融合版概率。计算校准基准时，先将原始分数限制在 [0.000001, 0.999999]，取对数几率，应用 calibration.json 的斜率与截距后再取 sigmoid。每个模型参数按交战、击杀的顺序排列。
- native 样本偏向击杀前时段，仅评价击杀。周期文件中 period 为 1、2 的行共同用于每秒取样的评估，等于 2 的行构成原有两秒间隔基准。分数的非空范围和原始标签定义都影响分母。
- SHA256SUMS.txt 列出除自身以外的全部文件。安装目录和项目 Git 工作树未修改。
