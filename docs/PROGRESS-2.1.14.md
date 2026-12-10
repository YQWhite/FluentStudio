# 2.1.14 已完成

用户要求修复第三人称返回第一人称时摄像头重载，并确认第三人称隐藏中心卡片是正常行为。

- 原因：FocusCard没有有效观战对象就return null，导致整套PlayerCameraDeck卸载。2.1.13构建加回归后稳定复现摄像头10→0。
- 修复：卡片始终保留挂载，无观战对象时仅hidden隐藏；十路摄像头按SteamID保留，返回第一人称选中原接收器。无人观战时不显示陈旧选手资料，没有改GSI或摄像头URL。
- 生产构建通过。浏览器五类缺失/无效观战对象往返输入均验证中心卡片隐藏、十路DOM身份不变、无新文档请求。原预载/暂停/隐藏释放/4K和武器弹药显示专项继续通过。
- 最终EXE往返切换也保留双路、请求数不变；关闭原生遮罩仍正常释放，重新开启恢复。两套专项异常及失败请求0。报告归档test-results/player-camera-v2114-report.json、packaged-camera-v2114-report.json；脚本沿用v2112名。
- EXE：release/2.1.14/win-unpacked/Fluent Observer.exe，package/lock/Studio/启动均2.1.14。所有新代码FluentUI，旧项目与用户3199服务未动。

测试使用本地跨源动态播放器，未验证远端VDO.Ninja和完整游戏/OBS联通。上一轮详细记录见RELEASE-2.1.13.md。
