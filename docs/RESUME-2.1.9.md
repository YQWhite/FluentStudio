# 2.1.9 已完成

新一轮真实GSI修复进行中，见 [PROGRESS-2.1.10.md](PROGRESS-2.1.10.md)。以下为上轮2.1.9完成记录。

## 产物

- `release/2.1.9/win-unpacked/Fluent Observer.exe`，package/lock/Studio/启动脚本均为2.1.9。用户运行中的2.1.8未关闭或修改，需要从旧托盘退出后启动新版。
- 全部新代码在FluentUI，原旧项目未修改。
- 原始记录：`test-results/live-frames-v219.json`，只读socket录制40秒244帧，含游戏SteamID/位置，仅本机保存，不进入EXE。没有切换用户模式或控制游戏。
- 主要报告：real-grenade-death-v219、gsi-carrier-v219、flashbang-radar-v219、c4-sway-v219、flash-v217、equipment-v218、iteration、revision-v216、packaged、asar-v219。

## 改动

- 首局C4红圈：`shared/bomb-carrier.mjs`基于SteamID与唯一存活库存回退，处理失效/未知owner、库存迟到及有边界证据的旧回合状态；服务端附加bombCarrier，fresh Worker立即一致。真正掉包/下包去圈，未改BombClock字段/期限。
- 真实烟火死亡变白：已从用户实际2.1.8记录抓到owner从SteamID变为271/456/230等短实体handle。`grenadeOwner`过滤纯数字非SteamID身份及uint64(-1)，保留demo非数字id；已知同实例归属不丢，原地0年龄不降级云/不延长期限，HE/flash墓碑也不会重置。实际片段固化tests/fixtures/grenade-owner-death-v219.json，不能再只用0/-1玩具数据宣称解决。
- 暂停右侧仅主副枪水平镜像，其他图标/头像/文字不动；侧栏主副枪/手持道具高亮取消opacity过渡。
- 侧栏被闪白层48%、80ms亮起、至少250ms峰值保持、1.3s淡出；非零衰减包不能抢断峰值，连续闪续保持。
- C4摇动周期仍5s、首触发4s，单次从1s变500ms，±6°/±2px；轻呼吸不变。
- 地图闪光弹加入HE同款双环450ms扩散淡出，爆后原图标立即隐藏，残留不重复；明确事件优先，否则有界引信/停速证据推断。

## 最终验证

构建、80项Node与格式检查全过。实际244帧经隔离HTTP349次归属断言，3个真实死亡案例保持原阵营，fresh Canvas中立白像素0；实际Worker排除地图白墙后只见极少抗锯齿混色而无白云。首局/真掉包/捡包/安装/拆除与fresh Worker、flash冲击波、原全部雷达专项通过。

镜像1080/4K/即时高亮、增强闪光像素和短/连续/下降包、C4周期/幅度采样、旧iteration、赛制/C4/上传/赞助整合全部通过。实际EXE三透明层、8次整窗雷达、4K及暂停/遮罩恢复通过，无JS错误；ASAR49文件与最新源码构建一致。详见docs/VALIDATION.md。

代理radar_owner_v218、equipment_v218、center_v218均完成。最终build后没有产品代码变化，仅测试脚本与文档补全。隔离测试均退出，不要结束用户正常3199实例；避免并行build使浏览器lazy chunk失效。未做新性能benchmark或完整OBS同步联调。
