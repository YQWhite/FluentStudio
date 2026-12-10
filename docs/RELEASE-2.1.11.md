# 2.1.11 已完成

2026-11-14。本轮用户选择摄像头使用播放器网页（如VDO.Ninja），不实现推拉流；要求自动同步地图比分、选图队在前、输红赢绿，选图队标区域使用赛事深蓝与几何底纹。

## 完成内容

- `shared/camera.mjs` 验证HTTP/S网页链接，VDO.Ninja默认添加cleanoutput=1、noaudio=1，保留显式参数。`shared/library.mjs` 中可选cameraUrl/cameraEnabled按SteamID解析，旧档案与GSI收录兼容，不按名字或槽位匹配。
- 选手页的 `PlayerCameraSettings` 提供链接、启用、预览、重连和关闭。编辑链接/换档案时卸载旧预览。`PlayerCamera` 只加载当前观战选手iframe，切换/隐藏释放旧源，未配置/禁用/未载入显示头像。摄像头不改中心卡片的外层节点、武器与血条。
- Library增加draft revision保护，保存响应迟到时不清之后修改的dirty状态，保存中SteamID/取消/删除锁定。
- `shared/map-series.mjs` 自动同步配置中当前地图，先按 `resolveTeams` 固定A/B身份归一比分，再按选图队在前显示，兼容中场/加时换边。只有实际比分/状态改变才持久化；明确gameover才确认胜负，换图缺最终信号时保留中性历史。
- 稳定pickerKey防止队伍改名/交换名称影响历史；重复同名地图结束、启动旧live记录、已完成历史均做保护。模拟对局只派生frame.mapSeries，不写真实veto。可关「自动同步当前地图比分」手动编辑，旧自定义比分保留。
- SeriesBar及MapVetoEditor显示选图队比分在前；已结束赢绿输红，进行中/决胜图中性。BP条深蓝#10214d和iem-panel.svg底纹；队标/序号背景透明，无浅色方块。BO胜场方块及既有HUD细节保持。

## 产物与验证

- EXE：`release/2.1.11/win-unpacked/Fluent Observer.exe`。package、lock、Studio、启动脚本均为2.1.11。启动新版前需从托盘退出旧版，保留EXE同目录资源。
- 最终生产构建、91项Node通过。旧animation/iteration动效回归通过。
- 摄像头最终跨源动态网页专项通过，覆盖SteamID、单路生命周期、HP不重载、保存/延迟保存并发编辑、VDO参数、非法链接、4K、重启；模拟visibility验证卸载恢复。报告 `test-results/player-camera-v2111-report.json`。
- 地图自动比分专项及原手动BP专项通过：B方优先、换边、加时、输红赢绿、历史保留、改名、重复图、重启、demo隔离等。报告 `test-results/map-series-v2111-report.json`。
- 实际EXE跨源网页摄像头、原生遮罩切人卸载及像素验证通过；原EXE三透明层、8次雷达采样、4K、暂停恢复、遮罩切换与隐藏对照通过。57个ASAR代码/构建文件字节一致，manifest运行字段一致。
- 预览 `test-results/player-camera-v2111-settings.png`、`player-camera-v2111-hud.png`、`player-camera-v2111-hud-4k.png`、`map-series-v2111.png`、`packaged-camera-v2111.png`。
- 未测试真实远端VDO.Ninja、实际OS最小化释放或OBS全链路。本轮没有新性能基准，不引用旧数值为本轮结果。

所有新代码仍在FluentUI；旧工程、用户3199服务及用户GSI模式未修改。隔离测试进程已退出。series_sync_v2111与camera_qa_v2111子代理已完成，最终build后未改产品代码。

参数参考：[VDO.Ninja cleanoutput](https://docs.vdo.ninja/advanced-settings/design-parameters/cleanoutput)、[noaudio](https://docs.vdo.ninja/advanced-settings/audio-parameters/noaudio)、[iframe文档](https://docs.vdo.ninja/guides/iframe-api-documentation)。
