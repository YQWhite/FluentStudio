# 素材与参考

- `public/assets/logos/`、`public/assets/maps/`、`public/assets/fonts/` 复用用户提供的旧项目资源，来源目录为 `cs2-bp-overlay - dev/public`。
- `shared/maps.json` 从旧项目 `public/logos/radars/*/meta.json5` 提取。坐标采用这些底图配套的标定，不混用原版 overview 标定。
- 旧 `smoke.webm`、`smoke.mp4`、`fire.mp4`、`plant.gif`、`defuse.gif` 没有进入新版运行资源。
- 2.1.1 清除了未使用的旧 `smoke.webp`、`fire.webp`；两者均为1920×1080动画 WebP。新烟火由 `src/radar/effects.ts` 自绘，不使用这些动画文件。
- 2.1.2 顶部 C4 轮廓按用户提供的清晰白色截图提取并分离按键，详见 `scripts/trace-reference-c4.mjs` 与 `docs/references/c4-trace.json`；键盘7355608动画为本项目实现。深蓝几何纹理 `iem-panel.svg`、侧栏动态烟云、护甲轮廓由本项目代码绘制。
- 连续运动参考录于用户授权操作的本机 IEM 北京播放器，位于 `docs/references/beijing-fx-motion.mp4`；参考录像不打入 EXE。
- 烟火轮廓为24相位自绘帧缓存；侧栏烟火为独立实心SVG/CSS。2.1.4增加分离上升尖焰，雷达实际48px对照见 `test-results/radar-fx-phases-v214.png`；侧栏对照为 `test-results/sidebar-fire-v214-review.png`。这些对照图不会作为运行精灵图加载。
- 2.1.5侧栏烟火提高至约60–65px，使用CSS路径形变，检查图 `test-results/sidebar-shapes-v215-review.png`；地图细描边和镂空秒表通过Canvas绘制，检查图 `test-results/radar-detail-v215.png`。三格C4屏为代码SVG，检查图 `test-results/c4-input-v215.png`，均不引入运行视频素材。
- 2.1.6十种手枪按原SVG实际轮廓归一到80×32、枪体高度26的共同画布，位于 `public/assets/marks/weapons/`；半甲 `armor-shell.svg` 复用全甲外壳、去掉中间头盔。UI矢量仍为内置资源，不要求用户上传。
- 赞助商横幅参考旧项目 `public/style.css` 的 `#mod-sponsor` 及 `main.js` 的 `SponsorEngine`：透明底、右侧细竖线、260×90、多图淡化。运行实现为独立React组件；可编辑的Logo/头像/赞助图片由应用上传至本机数据目录 `uploads/`，没有路径输入框。演示可通过 `FLUENT_DEMO_SPONSOR_DIR` 选择本地图片目录上传到隔离录屏服务，原始图片不自动打入EXE。
- 通用工作台图标使用 lucide-react。2.1.7 的死亡统计镂空 X 由 `DeathIcon.tsx` 自绘，击杀准星保留。T 暂停纹理 `iem-panel-gold.svg` 沿用现有深蓝几何分区并重配深金色，不增加位图或视频素材。Fluent Observer 闪电图标为本项目代码绘制。
- 用户要求的白色透明 Logo 位于 `public/assets/marks/fluent-white.svg`，沿用原闪电形状。
- 2.1.7 增加相同闪电路径的紧边界版 `fluent-tight.svg`，仅用于顶栏徽记及右上水印的视觉对齐；赞助图用一次性透明边界测量适配显示，保留上传原图和长宽比。
- 2.1.0 以用户打开的 IEM 北京 2026 决赛为主要参考；本机截图保存在 `docs/references/beijing-full-hud.png` 与 `beijing-timeout-user.png`，其中的照片/赞助商图没有被当作运行素材使用。
- IEM 视觉参考：[ESL 官方 Katowice 2025 转播](https://www.youtube.com/watch?v=LtOKXUd6mfY)。
- 技术参考：[Electron BrowserWindow](https://www.electronjs.org/docs/latest/api/browser-window)、[Electron Tray](https://www.electronjs.org/docs/latest/tutorial/tray)、[Valve GSI 文档](https://developer.valvesoftware.com/wiki/Counter-Strike:_Global_Offensive_Game_State_Integration)。
