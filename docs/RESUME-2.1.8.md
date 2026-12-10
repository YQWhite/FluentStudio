# 2.1.8 已完成

新一轮2.1.9进行中，见 [PROGRESS-2.1.9.md](PROGRESS-2.1.9.md)。以下为上轮2.1.8完成记录。

## 当前产物

- `release/2.1.8/win-unpacked/Fluent Observer.exe`；package、lock、Studio、启动脚本均为2.1.8。先退出旧托盘实例再启动，旧发布保留。
- 所有代码在FluentUI，原工程未修改。只读尝试3199未连通，未干预用户实例；测试均用隔离端口并关闭。
- 预览：`test-results/announcement-v218-short.png`、`announcement-v218-long.png`、`round-panel-v218-mid-exit.png`、`equipment-v218-pause.png`、`equipment-v218-held.png`、`gsi-grenade-owner-v218-worker-smoke.png`。

## 修复

- 道具死亡后变白的实际规范化缺口：owner 0/-1等占位、缺失年龄归零、火区首子节点变化会误重建。`UtilityClock`保留已知归属，服务端统一丰富`ownerSide`，重新打开Worker仍恢复；实体更换只有同类型/近距离/前驱唯一才关联。新回合残留直接在服务端过滤，真实新投掷正常。未知来源保持中性，不按最近玩家猜。normalized weapons还保留原实体id。
- 暂停装备改成固定护甲/道具/主枪/副枪槽位，左右镜像位置固定，空槽不挪动。新样式 `src/styles/equipment.css`。
- 侧栏道具传active，未手持58%亮度、手持白色；`shared/grenade-slots.mjs`按实体key或聚合ammo+reserve跟踪逻辑单元，双闪只亮一枚，消费后保留第二单元，切人/回合/存活状态隔离。
- 赞助横幅x1554，右侧水印不动，竖线两边约25px；原对齐与透明留白适配保留。
- 公告改640宽、x640/y704，紧边Logo和文案纵向对齐；短116高、长最多142高，底846避开focus。
- 胜利面板保留进入，退出450ms从左向右擦除+阵营扫色；Presence保留最后完整内容到结束。简化120ms，off直接隐藏。

## 验证

构建、68项Node、格式检查通过。原始格式GSI回放经真实HTTP→服务端→Canvas以及实际dist Worker专项通过，死亡前后已知烟PNG相同、白像素0；服务端过滤旧回合残留，fresh Worker无重播。装备1080/4K/双闪、公告长短/4K/退出中完整内容、赞助间距/轮播、整合与旧iteration回归均过。最终EXE三透明层、8次雷达采样、4K与暂停/遮罩恢复通过，无JS异常；ASAR46文件一致。

详情 `docs/VALIDATION.md`，本轮没有真实比赛联调或新性能基准。不要把构造GSI回放称作真实CS2测试。

代理 radar_owner_v218、equipment_v218、center_v218 全部完成，生产代码在最后统一build后无变化。不要重做完成项。后续仍需避免并行build让正在测试的浏览器lazy chunk失效。
