# 2.1.10 已完成

本轮两个真实GSI反馈已实现、回放/界面/EXE验证并打包。启动入口已切2.1.10。用户运行中的2.1.9未关闭或修改，退出旧托盘后启动新版。

## 实际数据与修复

- Root直接读3199/api/state，显示0号是GSI slot9：活着且有唯一C4库存，bomb.player同SteamID，但bomb.state=dropped，所以2.1.9给bombCarrier=null。随后12帧证实bomb XY始终与该玩家精确重合，Z恒+40且随动。证据test-results/live-carrier-current.json和live-carrier-sequence-v220.json，实际fixture tests/fixtures/c4-attached-dropped-v2210.json。
- shared/bomb-carrier.mjs增加严谨附着证据：仅dropped+唯一活库存+同owner+XY≤2、Z约+40视为持有，从首包生效；清除伪drop的ground latch。真正地面/离身drop、库存滞后、错owner、缺坐标和所有已下包状态仍无圈，未改BombClock。
- Root只读采15秒实际闪光，最高仅1（slot8八个正值样本）。旧0–255曲线会削弱该值。PlayerFlash改为任何有限正值表示被闪并完整亮起，0后保持/淡出；白层提高68%，80ms亮起/250ms峰值/1.3秒淡出保留。

## 产物与验证

- release/2.1.10/win-unpacked/Fluent Observer.exe；package/lock/Studio/启动均2.1.10。所有新代码仍FluentUI，旧工程未动，无游戏操作/切模式/干预用户实例。
- 生产构建、83项Node通过。
- live-c4-carrier-v2210-smoke：实际12帧HTTP回放每帧418–451红圈像素，actual Worker92，目视0号红圈可见。真掉包0/freshWorker0，捡回437，已下包/拆除均无圈。旧首局/原红圈Canvas回归和tsc通过。
- flash-v217-smoke（沿用旧名）：输入实际值1得到完整68%峰值，RGB由[39.105,62.36,78.355]增至[176.415,184.26,185.935]，比上一版值1约2.9倍增亮。短/重复/非零衰减/非观战值1/显式0优先/死亡清理均过，仍有淡出。旧iteration通过。
- 最终EXE：三透明层、8次整窗雷达采样、4K 904×904、暂停恢复/遮罩开关/隐藏对照通过，无JS异常；ASAR48文件一致。
- 预览test-results/live-c4-v2210-carried.png（0号有红圈）、flash-v217-peak-card.png（新版68%峰值）。报告live-c4-v2210-report.json、flash-v217-report.json、iteration-report.json、packaged.json、asar-v2210.json。

live_c4_v2210代理已完成，最终build后未修改产品。所有隔离测试已退出，用户3199继续运行。OBS完整联调和新性能benchmark未执行，不重复宣称。避免并行build导致浏览器lazy chunk失效。
