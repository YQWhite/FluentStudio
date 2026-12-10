# 2.1.6 已完成

新一轮进行中的记录见 [PROGRESS-2.1.7.md](PROGRESS-2.1.7.md)，用户仍在追加细节，尚未最终打包。以下为上轮 2.1.6 完成记录。

## 当前产物

- release/2.1.6/win-unpacked/Fluent Observer.exe
- 启动 Fluent Observer.cmd 已指向2.1.6，旧版仍保留；先从托盘退出旧版再启动新版。
- test-results/hud-detail-demo.mp4：40.08秒，新HUD/赞助轮播/战术暂停/技术暂停/返回HUD。
- 本轮报告：iteration-report.json、revision-v216-report.json、animation-report.json、radar-detail-v216.json、benchmark.json、packaged.json。
- 所有新代码仍在FluentUI，原旧工程仅只读参考，未修改；用户正常实例3199未干预。

## 本轮完成

- 主HUD右栏从右滑入，左栏从左滑入；观战2px阵营描边/9px辉光、280ms淡化；HP26px和3px内边距。
- 手枪统一80×32画布、实际轮廓26px；半甲新外壳SVG，护甲放大22px。烟火贴底且保留入退。
- A/B队伍身份固定，服务端TeamSideResolver统一输出teamSides；SteamID阵容/已确认成员优先于滞后队名，规则猜测不压过首次真实队名。中场与连续OT换边，OT开始保持上一半场阵营，支持手动及自定义半场回合数。
- BO1/3/5可设置，方块同步、BO5紧凑；切BO时同步已有BEST OF/BO文字，比分和阵营条同中心。
- 战术暂停用当前阵营底色，技术暂停中立深蓝+白∞；装备表名字区14%阵营色。新增技术暂停演示按钮。
- 独立BombClock保存爆炸期限，defuse中5/10秒kit计时不覆盖红条，取消/重拆不重启；技术暂停冻结剩余、恢复平移，重复enriched包不双延长。无独立爆炸信息的中途加入不伪造红条。
- 雷达道具按owner实际CT/T高亮色，缺owner保留本回合已知阵营；有flames只画小火堆，不叠中心大火。末3秒直接在图标内顺时针裁空大圆区，不画白盘/边圈；末300ms缩回，到期零面积，提前移除烟火也缩回。
- HE已爆炸残留包不复活/不重复波；显式detonated/exploded优先，缺字段时标准1.5s引信+停速/停位及最多200ms容差推断，特殊服务器仍需校准。
- 赞助横幅按旧项目透明风格，shared/layout坐标1500,40,260×90，右白线2px；双层500ms真交叉淡化，默认10秒，可3–120秒/24项，隐藏停轮播、排序删除和空图隐藏。
- 战队Logo、选手/教练头像、赞助图片全部用应用文件上传、本机uploads保存、预览替换清除，不输入路径。UI内置图标不开放。修复新增空赞助项被验证拒绝的问题。
- 旧单张sponsorLogo配置自动迁移保持可见；录屏可用FLUENT_DEMO_SPONSOR_DIR选旧图目录，经API上传隔离数据目录，原赞助图不自动打包。
- demo烟火用递增age与新ID，inferno含3个小火cell，支持战术/技术暂停场景。

## 本轮验证

- 最终TypeScript/Vite生产构建通过；47项Node测试全通过。
- 旧iteration专项与动画/SteamID池上传/未保存保护回归全通过，JS/资源错误为空。
- revision-v216真实HTTP/DOM：半场/连续OT和滞后队名身份一致；左右−25/+25至0；BO及分数/条中心误差<=.000061px；暂停底色/∞/名字色；双5秒C4不覆原deadline，技术暂停前后剩余28.994秒一致；实际文件上传落盘；赞助真实交叉fade采样[.691904,.308096]、隐藏>3秒停轮播、排序删除清空均过。
- 真实Canvas：只有3个小火cell，无中心大火；owner色、顺时针镂空、300ms缩回、残留HE和Offscreen/fallback一致。
- 4K40组烟火（每火3cells）/10选手：30档平均30FPS、drawMs3.58；低负载15FPS/2.62ms；60档平均60FPS/3.36ms。Worker绘制/交接采样，不是CS2帧耗时。
- 实际2.1.6 EXE运行：三独立遮罩、8次整窗雷达检查、4K透明层与暂停恢复、隐藏对照均通过，无JS异常。
- 最终app.asar的JS/CSS、server/shared、归一手枪/护甲资源与已构建源码字节一致；视频已转换MP4。

## 后续

等待用户新反馈，或真实CS2与OBS同步联调。烟火与无明确事件的HE时长采用标准回退，需要实际服务器校准；当前模拟/桌面验证不能宣称正式转播性能。用户此前已给真实游戏截图，本轮没有主动启动或控制游戏，不应笼统说用户没有开游戏。

本轮代理regression_v216、integration_v216、audit_v216在daemon重启前曾中断；恢复后的clock_sides_fix_v216和finish_integration_v216均完成。不要重新跑已完成的子任务。
隔离测试32195/32196/32197均已退出，无本轮常驻进程。所有新代码在指定FluentUI目录，未更改原工程或发布到外部。
