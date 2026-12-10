# 本机验证

2026-11-14，当前发布2.1.14。摄像头使用本地跨源动态播放器、地图比分使用隔离GSI输入验证。旧持包与死亡问题的真实数据回放记录保留于下方；完整OBS同步联调、远端VDO.Ninja播放和新性能基准未执行，下方旧版性能数值为历史采样。

## 2.1.14 本轮验证

- 在2.1.13构建上新增第三人称回归，稳定复现无观战对象时摄像头数量从10变0（third-person-before-v2114.log）。根因FocusCard早退null，销毁PlayerCameraDeck。
- 新版保持FocusCard和PlayerCameraDeck挂载，使用hidden隐藏无观战对象的中心卡片，不改GSI身份或流URL。生产构建通过。
- 浏览器十路动态播放器专项通过：缺player、缺steamid、空ID、0、观战者ID不在allplayers五类原始GSI输入，中心卡片隐藏且无选中路，十路iframe保留并维持DOM身份；每次返回第一人称后无新播放器文档请求。原暂停/切人/隐藏释放、4K及武器弹药覆盖检查继续通过。
- 最终2.1.14 EXE摄像头专项通过缺player/缺steamid/外部观战ID的往返，双路保留且不增加请求；真实隐藏遮罩仍卸载、重新开启恢复。异常及失败请求0。脚本与报告沿用v2112名，内部version为2.1.14；归档副本为player-camera-v2114-report.json、packaged-camera-v2114-report.json。

## 2.1.13 本轮验证

- 生产构建通过。修复focus-bar层级，使向上定位的focus-ammo位于选中摄像头iframe之上。
- 复用 `player-camera-v2112-smoke.mjs` 扩充1080/4K检查：加载十路动态播放器后，在枪械图标、弹匣数字及备用弹数各自中心检测顶层实际元素，均为focus-ammo内元素。为允许穿透HUD参与命中检查，测试临时启用overlay pointer-events，随后恢复；不改变绘制层级。整个摄像头预载/切换/隐藏/持久化专项通过，异常及失败请求0。
- 最终2.1.13 EXE复用 `packaged-camera-v2112-smoke.mjs` 验证武器弹药位于实际跨源iframe之上，弹匣24、备用/90正确，连续切摄像头不重连、关闭遮罩释放/恢复继续通过。异常及失败请求0。报告沿用v2112名，内部version为2.1.13。

## 2.1.12 本轮验证

- 最终生产构建、91项Node、旧animation/iteration动效回归通过。URL验证扩充分辨率及码率别名，VDO默认cover=1、scale=100、videobitrate=4000，显式参数不被覆盖。
- `map-series-v2111-smoke.mjs`沿用原名更新：A/B使用不同强调色，队标计算背景分别匹配，宽高相等；地图整条背景仍rgb(16,33,77)与iem-panel.svg。原比分同步、选图队优先、中场/加时/换图历史/手动/demo隔离回归通过，异常及失败请求0。
- `player-camera-v2112-smoke.mjs`：本场十路同时加载，选手池第11位未上场不加载；四次切人各iframe DOM身份与文档请求数不变，9路后台定时绘图持续。暂停进出保留全部，离场只卸对应路，切源/禁用/清空仅影响对应路；模拟hidden全十路卸载恢复。1080/4K居中16:9 cover、无PLAYER标、URL参数和旧配置/保存回归均过，异常及失败请求0。
- 画面孔径1080为296×172、16:9 iframe约305.765×172居中裁切；4K分别592×344、611.531×344。测试使用无黑边的跨源动态Canvas验证容器覆盖，不能证明真实远端源的实际像素清晰度。
- `packaged-camera-v2112-smoke.mjs`在最终EXE通过两路上场/未上场第三人隔离、后台更新、连续切换iframe身份和文档请求不变、接收Canvas像素、16:9 cover、无PLAYER标；真实关闭遮罩全接收器卸载再开恢复。隐藏时document.visibilityState仍visible，新增fluentOutput通知有效。异常及失败请求0；报告packaged-camera-v2112-report.json。
- 原packaged-smoke在最终2.1.12 EXE通过三透明层、8次整窗雷达采样、4K雷达904×904、暂停恢复/遮罩开关/隐藏对照，JS异常0。58个ASAR代码/构建文件字节一致，manifest运行字段一致，报告asar-v2212.json。

## 2.1.11 本轮验证

- 最终 TypeScript / Vite 生产构建和 91 项 Node 测试通过。摄像头字段向后兼容、HTTP/S URL 验证、VDO.Ninja 参数保留、SteamID 唯一匹配及地图换边同步包含在核心测试中。
- `player-camera-v2111-smoke.mjs`：隔离32222/32223，真实跨源iframe运行动态Canvas播放器；同名不同SteamID、预览/重连/关闭、只加载当前一路、HP更新不重载、切源等待头像、禁用/空链接、重启持久化、VDO参数及非法链接均通过，1080/4K布局通过。隐藏/恢复使用模拟visibility事件，验证实际iframe卸载与重新加载；不是实际操作系统最小化测试。
- 摄像头专项额外延迟真实PUT响应，在服务器保存后继续改链接；旧响应不清新修改dirty，取消/删除锁定，新修改再次保存成功。浏览器异常及失败请求均为0。
- `map-series-v2111-smoke.mjs`：隔离32221，顶栏与地图当前比分一致，B选图方比分反转、中场换边、加时、地图结束输红赢绿、决胜图中性、换图历史、重启、固定pickerKey随队伍改名保持身份、模拟对局不写真实记录、手动模式与旧自定义内容保留均过。底色rgb(16,33,77)、几何底纹、队标透明背景经计算样式确认。地图专项与旧 `map-veto-smoke.mjs` 均无JS异常和失败请求。
- 原 `animation-smoke.mjs` / `iteration-smoke.mjs` 动效回归通过，报告errors与failedRequests均为空。
- `packaged-camera-v2111-smoke.mjs`：实际2.1.11 EXE的控制台预览与原生HUD加载跨源动态播放器。读取接收端Canvas像素验证脚本实际运行，切SteamID后旧frame detached、只留新一路，错误为0。不是远端真实VDO.Ninja推拉流联通验证。
- 最终 `packaged-smoke.mjs`：实际EXE三透明图层、8次完整窗口雷达采样、4K雷达904×904、暂停恢复、遮罩开关及隐藏对照通过，JS异常0。ASAR中57个server/shared/electron/构建JS/CSS/HTML文件与工作区逐字节一致，打包manifest运行字段与2.1.11源码一致。
- 报告：`player-camera-v2111-report.json`、`map-series-v2111-report.json`、`packaged-camera-v2111-report.json`、`packaged.json`、`asar-v2211.json`，均在 `test-results`。摄像头4K截图和地图比分截图一并保留。

## 2.1.10 本轮验证

- 构建与83项Node测试通过。实际0号位为GSI slot9，唯一存活C4库存、bomb.player同SteamID，但bomb.state=dropped；12帧均bomb XY精确等于玩家、Z始终+40并随动。输入保存为live-carrier-sequence-v220.json及tests/fixtures/c4-attached-dropped-v2210.json，旧版bombCarrier均为null。
- 新附着证据只适用于dropped、唯一活库存、同owner、XY≤2且Z约+40；首包即可持有。地面/离身/错owner/缺坐标/已下包与拆除等不能被覆盖，不改BombClock。
- `live-c4-carrier-v2210-smoke.mjs`经真实12帧→隔离HTTP→server→fresh Canvas，每帧红圈418–451像素，实际dist Worker92红像素且0号红圈可见。真掉包和库存滞后时0、freshWorker0，捡回437；planted/defusing/defused/exploded无圈。原gsi-carrier-v219与carrier-radar回归通过。
- 实际15秒闪光采样最高仅1（slot8，8个正值样本）。侧栏改用被闪状态，不按255比例打折，白层48%→68%。专项直接输入1测得峰值RGB[176.415,184.26,185.935]，原背景[39.105,62.36,78.355]；相对上一版值1约2.9倍增亮，1与255均完整响应。非观战玩家值1、短闪、连续闪、衰减包、死亡清理、0后淡出均过。
- 旧iteration回归全过；最终EXE2.1.10三透明层、8次整窗雷达、4K/暂停/遮罩恢复及隐藏对照通过，无JS异常。48个ASAR server/shared/构建脚本样式文件与源码构建字节一致。


## 2.1.9 本轮验证

- 最终生产构建、80项Node测试、相关源文件格式检查通过。
- 实际记录发现：Dust2第8回合死亡后，烟479/198和inferno241的owner从SteamID变为271/456/230等短实体编号；2.1.8因此重建实例丢side。新parser过滤无效数字身份，保持同一道具原SteamID和side；实际片段固化在tests/fixtures/grenade-owner-death-v219.json。显式0年龄的原地云也保留展开态与原截止时间。HE/flash墓碑不因死亡handle重置。
- `real-grenade-death-v219-smoke.mjs`：实际244帧重构为原始格式JSON，经隔离HTTP服务349次归属断言保持CT/T/T；fresh Canvas中立白像素0。实际dist Worker差分排除地图白墙后，241有CT695/T1759色像素，仅4/2807抗锯齿混合白边（不是白云），479/198中立白像素0。该测试区别于此前仅用0/-1的构造回放。
- `gsi-carrier-v219-smoke.mjs`：首局warmup→freeze库存迟到、owner0/-1/未知玩家、旧terminal/drop隔离，初始无圈→432红像素，实际Worker138红像素；真掉包/旧库存/短缺bomb组件不复活，重新打开Worker红像素0；捡包另一玩家444红像素。下包/拆除、下一回合、provider与模式重置正确，未改爆炸deadline。
- `flashbang-radar-v219-smoke.mjs`：与同时间HE图像像素一致，双环450ms扩散淡出；70/220ms外半径20/38.83，亮度110→41→0，450ms归零。爆后即隐藏、长残留不重复，明确爆炸/引信证据与临近引信消失覆盖，早丢包不假爆。
- `equipment-v218-smoke.mjs`扩充：左右1080/4K枪位固定，仅右侧table-gun矩阵X=-1，头像/道具/护甲不镜像；侧栏主副枪/道具过渡为0s，即时高亮。
- 闪光峰值48%，实际背景RGB约[39,62,78]→[136,148,153]，较上版增亮约1.9倍；短30ms弱闪、快速255→64衰减包、连续闪、观战隔离、死亡清理通过。80ms亮起+250ms峰值保留+1.3s淡出。
- `c4-sway-v219-smoke.mjs`：周期5000ms、首次4000ms不变，活动4000–4500ms，±6°/±2px，下一周期采样相同；轻呼吸3000ms/1.01保留，安装/拆除/off不摇动。旧iteration与赛制/C4/素材/赞助整合通过。
- 首局、死亡、flash及原三个Canvas和原GSI归属专项全部通过；实际EXE2.1.9三透明层、8次雷达采样、4K/暂停恢复/遮罩切换/隐藏对照通过，无JS异常。最终49个ASAR文件与server/shared/构建JS/CSS等逐字节一致。


## 2.1.8 本轮验证

- 生产构建、68项 Node 测试、相关代码格式检查通过。新增占位 owner、缺失年龄语义、火区子节点消失、唯一前驱实体继承、新消费者归属及双闪槽位测试。
- `gsi-grenade-owner-v218-smoke.mjs` 经真实 HTTP `/gsi` 输入构造的原始 GSI JSON，再取服务端发布帧绘制实际 Canvas：投掷者死亡后白像素为0，CT像素4854，PNG与死亡前完全一致。新打开的实际dist Worker雷达仍有989个CT像素；旧回合残留经过over/提前回合数变化/freezetime/live，服务端发布0道具，重开Worker亦无效果。真实新投掷恢复。缺team、owner 0/-1、缺失年龄、inferno新ID与子节点移除均覆盖；未知来源不猜附近玩家阵营。
- `equipment-v218-smoke.mjs`：左右暂停表1080/4K缺甲/缺主枪/缺副枪时列坐标一致；HE/火/烟/闪逐个高亮，独立双闪精确选第二枚，聚合计数双闪消费后保留第二unit，切观战与新回合不串。一次固定等待在并行负载下未覆盖过渡完成，已改为轮询实际过渡结束，两次通过。
- `center-panels-v218-smoke.mjs`：公告位置640,704，短640×116、长640×142，底846不挡focus，Logo/文案纵向中心一致，4K等比。胜利退出450ms，clip左边0→100%，父/子不淡化；0/150/350ms同一impact节点、头像/队标/名字/统计/比分仍存在，随后卸载。reduced120ms及off隐藏均通过。
- 赞助实际像素间距：1080两侧25px，4K归一后25/24.5px；留白归一、宽图比例与轮播继续通过。赛制/C4/上传/赞助整合及旧iteration回归通过。旧闪光回归改成等待真实淡出阶段，避免180ms保持期间过早取样。
- 最新EXE验证通过：版本2.1.8、3透明层、8次整窗雷达采样、4K 904×904、暂停恢复/遮罩开关/隐藏对照，无JS异常；46个ASAR文件（server/shared及构建JS/CSS/标志）与源码构建字节一致。


## 2.1.7 本轮验证

- 最终 TypeScript / Vite 构建及 59 项 Node 测试通过。新增 SteamID 阵容绑定、烟火实例归属、回合边界隔离与掉落 C4 插值回归。
- `roster-binding-v217-smoke.mjs`：赛事卡搜索并绑定同名不同 SteamID 选手、首发排序、取消、未保存切页保护、创建可复用战队、套用 B、池修改同步两边、重启持久化均通过。
- `map-veto-smoke.mjs`：下拉地图/队伍/状态、数字比分、增删排序、BO 补齐、旧自定义内容保留、7 图上限、刷新持久化；1480/900 宽无横向溢出。
- `flash-v217-smoke.mjs`：白层完整覆盖 310×72，峰值 25% 白色合成像素正确；短弱闪、180ms 保持、1.1s 淡出与重复闪光均过。
- `carrier-radar-smoke.mjs`、`utility-identity-radar-smoke.mjs` 与原 `radar-detail-smoke.mjs`：带包红边/观战置顶、死亡掉包下包去圈；烟缺 owner 前后像素完全一致且不重新入场；over/提前回合号变化/freezetime/live 多次残留不显示，低龄复用新实体恢复。CT 燃烧弹 alias 与罐体字形逐像素一致，T 仍为瓶；地上 C4 为红色，无金色像素。Worker / fallback、烟火倒计时及 HE 继续通过。
- `revision-v216-smoke.mjs` 已更新：主 HUD 与暂停界面 BO1/3/5 每队分别 1/2/3 格，点亮数正确；T 暂停深金棕纹理/白字，赛制、换边、双 C4 时钟、上传及赞助轮播整合通过。原 iteration / animation 回归通过。
- `logo-alignment-v217-smoke.mjs`：真实上传 G2/FLC/带偏移透明留白的 G2，主体均高 64px、中心 y85；水印主体高 63px、中心 y84.5，4K 归一后 63.5px/y84.75，误差 <=0.5px。透明留白前后主体 bbox 一致，轮播返回不漂移，7:1 宽图保持比例。
- 最新 2.1.7 EXE 的 3 个透明层、8 次完整窗口雷达采样、4K 雷达 904×904、暂停恢复/遮罩开关与隐藏对照通过，无 JS 异常。最终 ASAR 中 38 个构建脚本/样式/关键 shared/server/新增 SVG 与源码构建逐字节一致。

## 2.1.6 保留验证记录

## 已验证

- TypeScript 与 Vite 生产构建通过；47项Node测试通过，覆盖独立C4时钟、技术暂停冻结、SteamID换边与连续加时、BO/赞助校验、道具插值、爆炸残留、身份池及本机服务。
- 浏览器页面无 JS 异常、无资源请求失败；OBS 页面透明，没有 video 元素。
- 1920×1080、2560×1440、3840×2160 画面等比缩放，无比分板越界。
- 4K 下雷达使用 904×904 实际像素画布（逻辑宽度 452），不是拉伸低分辨率位图。
- 切换模拟场景、下包倒计时、分层捕获、图层开关及兼容 Canvas 回退通过。
- Electron 控制台 + 3 个遮罩层的 OS 渲染 PID 各不相同。
- 强制令雷达渲染进程崩溃后自动恢复，其他图层保留。
- 关闭主窗口收起托盘，遮罩可独立开关。
- 修复了画布内部已绘制但桌面预览偶发空白的问题：Worker 输出完整 ImageBitmap，由显示画布显式提交；最多一帧等待显示确认，避免帧队列积压。
- 源码启动连续 6 次整窗截图通过。打包 EXE 经过初始显示、隐藏恢复、缩小/还原、暂停恢复和遮罩开关共 8 次整窗像素检查，均检测到雷达；隐藏雷达的对照截图检测结果为 0。检查直接读取完整窗口截图，不单独截取画布来触发重绘。
- 实际 EXE 的透明雷达层截图为 3840×2160，雷达区域为 904×904；暂停播报层包含 10 行装备，无 JS 异常。
- 按用户参考图验证 DOM 实测坐标：分数板 (760,28,400,104)、暂停总条 (45,766,1825,66)、左右装备表和中央品牌块均符合测量表；2K/4K 等比缩放。
- 页面操作验证 SteamID 锁定、同名不同 ID、头像上传、改名保留身份、战队套用及未保存修改保护。
- 连续模拟验证伤害反馈、死亡收短、观战切换、回合胜利与回合表现、顶栏独立拆弹条；自制击杀条已停用。
- 切换观战玩家连续31帧保持中心卡片、内容、头像和血条同一DOM，alpha=1、头像已载入，不播放入场动画；切到低血量选手不生成跨玩家红段，真实受伤仍产生正确红段。
- 侧栏主枪优先、手持副枪/近战/换弹仍保留原主枪节点，无主枪时手枪移到上方且不重复，只有近战时不显示武器；下行雷火烟闪排序和重复闪保留。左右满载主副枪、四个投掷物及三件随身装备均在卡片内，副枪与装备至少3px间隔。
- 右侧仅主、副枪图标镜像；手枪统一轮廓后仍保留方向范围，其余道具、装备、头像和左侧枪械方向不变。
- 前版`test:details`已验证100→76→52单一累计红段和32px中心红层；本轮iteration继续验证累计停留/统一淡出、初始人数提示、安装连续性及变红等回归。
- `test:iteration`通过：HP100为26px文字、两边墨迹留白各约3.05px，1080p/4K无溢出；观战2px描边/9px辉光与280ms淡化实采中段[.638,.362]至[0,1]；10种手枪实际bbox归一到26px高，40px副枪及满载设备组不重叠。烟火贴底并保留路径形变/入退，C4纯透明度入退、弱闪光和其他旧回归通过。
- 顶栏C4在短null包与安装切换中保持同SVG/arrival节点，12帧采样均opacity=1，未闪白。安装进度0/.4/.75/1对应输入栏0/1/2/3格，安包后保留3格全满；已安装呼吸1%/3秒、轻摆5秒，尾段实采±3度，钳子不晃。钳子交叉淡化，并按拆除进度红→中间色→白，取消后恢复红C4。红/深蓝条分别y136/y146、高6px，间隔4px，中心收缩，两侧采样Alpha全0。
- 明确defused成功状态后钳子变绿，over及随后缺失bomb包2.2秒仍保留同一节点，红蓝条移除；下一回合清除，尾随旧defused包不重新显示；freezetime也清除。零倒计时及CT回合胜利不会单独触发绿色成功图标。
- `revision-v216-smoke`真实HTTP/DOM整合通过：固定队伍跨半场及连续OT的侧别/比分/颜色一致，已确认成员优先于滞后队名；左右恢复入场−25/+25px至0；BO1/3/5对应方块，比分与条中心误差不超过0.000061px。战术阵营底色、技术中立蓝底白∞、名字14%阵营色均通过。
- 同一专项确认两项GSI计时均变5秒时红条仍按安装期限走，取消/再次拆除不重启；拆除中的技术暂停前后爆炸剩余28.994秒不变，恢复后平移截止时间。未知独立期限不伪造红条。
- 队标、教练头像和两张赞助图片通过真实文件输入上传，落盘于隔离数据目录uploads，无路径框。赞助横幅实测(1500,40,260,90)、透明底/2px右线；交叉淡化实采[.691904,.308096]，隐藏超过3秒停止轮播，排序/删除/清空后无空竖线。
- 冻结父容器和标签不闪：固定数字同DOM且无运行循环，数字变化的新节点在elapsed=0时即opacity=.18，full/reduced短闪分别220/180ms，off关闭。7355608、1080p/4K血量边界、强调色作用域、空血纹理裁切、公告/特殊昵称排版和自制击杀条停用均继续通过。
- `node scripts/radar-detail-smoke.mjs`真实Canvas检查通过：不再绘独立白盘，直接裁空图标圆形区域；末300ms缩回、0秒金色像素为0，重叠孔保留后方CT蓝烟。有3个火区cell时恰绘3张小火、原中心仅地图像素；飞行CT道具129个蓝色像素，owner缺失不变。HE残留1.5至5.9秒不复活/不重复冲击波，提前移除缩回、Offscreen/fallback一致。

## 2.1.6 独立压力场景

4K浏览器页面，40组烟雾/燃烧区域（每个火区包含3个小火节点）和10名移动选手；每个预设取5次约1秒的统计样本。

| 预设                  | 平均实测雷达 FPS | 采样绘制耗时均值 |
| --------------------- | ---------------: | ---------------: |
| 均衡 30 FPS / 40 组   |               30 |          3.58 ms |
| 低负载 15 FPS / 16 组 |               15 |          2.62 ms |
| 均衡 60 FPS / 40 组   |               60 |          3.36 ms |

原始采样：[test-results/benchmark.json](../test-results/benchmark.json)。FPS 按显示端实际收到并提交的帧数统计；`drawMs` 是每次统计取样时的 Worker 绘制与整帧位图交接耗时，上表为 5 次取样的平均值。它不包含显示端与 GPU 完成合成的时间，也不代表 CS2 帧耗时；本次没有与 CS2 或正式 OBS 转播同时运行。此统计范围比旧的仅提交绘图指令更大，不能与旧数值直接比较。

截图与日志：`test-results/beijing-4k.png`、`beijing-timeout.png`、`round-win.png`、`defuse.png`、`library-players.png`、`library-teams.png`、`desktop-exe.png`、`desktop-radar-layer.png`、`desktop-timeout-layer.png`、`report.json`、`animation-report.json`、`packaged.json`。

本轮记录：`iteration-report.json`、`revision-v216-report.json`、`radar-detail-v216.json`、`benchmark.json`、`packaged.json`。新截图为`revision-v216-timeout.png`、`revision-v216-sponsor.png`、`revision-v216-sponsor-settings.png`与`radar-detail-v216.png`。完整演示录屏为 [hud-detail-demo.mp4](../test-results/hud-detail-demo.mp4)，包含本地上传的旧版赞助图、战术/技术暂停和返回HUD动画。
