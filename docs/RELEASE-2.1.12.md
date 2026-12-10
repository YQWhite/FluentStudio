# 2.1.12 已完成

用户本轮确认：地图BP选图队标背后加队伍强调色正方形，仅队标区，比分继续深蓝；取消单独队标配置。摄像头去掉PLAYER CAM/PLAYER VIEW小标，处理上下黑边，提高一点清晰度，所有本场摄像头同时预加载，切人不重新连接。

## 实现

- SeriesBar队标使用chosen.color，22×22方形；地图名/比分仍主视觉蓝与几何底纹。固定队伍身份不受中场/加时换边影响；没有新增单独图标字段。
- 新PlayerCameraDeck只遍历当前GSI比赛参与者，按SteamID保持已启用接收器；切人只改data-selected合成可见性，不改src或卸载。未选中路继续连接，离场/禁用/清空源卸载对应路。
- 独立focus-information使用Presence keepMounted，暂停包装隐藏后保留播放器，恢复不重连；其他Presence保持原有生命周期。全局稳定头像节点用于未就绪/无摄像头回退。
- PlayerCamera把网页视口保持16:9、居中覆盖原296×172孔径；VDO新增默认cover=1、scale=100、videobitrate=4000，保留显式参数及分辨率/码率别名。去掉两个PLAYER小标。提升接收参数不代表给低分辨率源生成新细节。
- electron/overlay-preload.cjs只暴露输出可见性；main在show/hide及加载完成通知，确保backgroundThrottling=false的原生遮罩也能在关闭后释放摄像头。普通浏览器继续使用document visibility，恢复后预载各路。

## 已完成验证

- 生产构建、91项Node、原animation/iteration通过。
- 地图同步专项复用原脚本名，验证两队不同强调色、方形几何、深蓝底纹与比分同步历史规则，异常0。
- 十路跨源动态播放器专项通过：四次切人不增加请求、不替换iframe，9路后台绘图持续，第11名未上场不加载，暂停不重连、离场/切源/禁用/清空隔离、模拟hidden卸载恢复，4K/无badge/16:9 cover/持久化回归通过，异常及失败请求0。
- 报告test-results/player-camera-v2112-report.json、map-series-v2111-report.json；预览player-camera-v2112-hud.png、player-camera-v2112-hud-4k.png、map-series-v2111.png。
- 最终EXE为release/2.1.12/win-unpacked/Fluent Observer.exe，package/lock/Studio/启动脚本均2.1.12。原生摄像头专项验证控制台/遮罩预载、后台更新、连续切人不换iframe且无新请求、像素/16:9 cover/无标正确；实际关闭遮罩全部卸载，再开恢复。hidden时document仍visible，专用fluentOutput通知正常生效。报告packaged-camera-v2112-report.json，异常与失败请求0。
- 原packaged-smoke在最终EXE通过三透明层、8次雷达整窗采样、4K雷达904×904、暂停恢复/遮罩开关/隐藏对照，异常0。58个ASAR server/shared/electron/构建JS/CSS/HTML文件字节一致，manifest运行字段一致，报告asar-v2212.json。
- 所有隔离测试进程已退出；Root最终build后未改产品代码。camera_qa_v2111子代理的v2112浏览器/EXE专项已完成，未改产品源码。

真实远端VDO.Ninja接入、实际源清晰度及OBS全链路未验证。上一轮完整历史见RELEASE-2.1.11.md；新源码均FluentUI，未改旧工程或用户3199服务。

参数依据：[VDO.Ninja cover](https://docs.vdo.ninja/advanced-settings/mixer-scene-parameters/cover)、[scale](https://docs.vdo.ninja/advanced-settings/video-parameters/scale)、[videobitrate](https://docs.vdo.ninja/advanced-settings/video-bitrate-parameters/bitrate)。
