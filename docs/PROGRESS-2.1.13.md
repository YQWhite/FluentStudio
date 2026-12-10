# 2.1.13 已完成

用户要求恢复摄像头画面上的枪械与弹药提示。根因是新camera-view的z-index:1跨过focus-bar的自动层级，遮住向上定位的focus-ammo。focus-bar显式z-index:2，恢复原位置武器、弹匣与备用弹数；不改摄像头预载或切换逻辑。

- 最终生产构建通过；浏览器十路摄像头专项和1080/4K的武器/弹药顶层实际元素检查通过，截图目视可见。
- 最终2.1.13 EXE摄像头专项通过：枪械图标、24与/90不被iframe遮挡；双路预载、连续切换不重连、后台更新、关闭遮罩释放/恢复继续通过。异常及失败请求0。
- 脚本和报告沿用player-camera-v2112、packaged-camera-v2112名字，报告内部version为2.1.13。历史核心规则验证见VALIDATION.md，本轮仅修复CSS层级及版本。
- EXE：release/2.1.13/win-unpacked/Fluent Observer.exe。package/lock/Studio/启动脚本均2.1.13。新源码都在FluentUI，未改旧工程或用户3199服务。
- 摄像头仍保留十路预加载、16:9居中铺满和VDO清晰度参数；PLAYER CAM/PLAYER VIEW小标继续去掉。地图队标方形强调色及比分规则保持。
