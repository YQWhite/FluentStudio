# UI 修改定位表

先改编排与共享组件，避免在各页追加重复样式。本表现对应已合并的正式主项目源码。

| 内容 | 文件 |
| --- | --- |
| 导航、名称、分组、搜索关键词 | `src/app/navigation.ts` |
| 窗口标题边框、侧栏、页面标题、状态栏 | `src/app/StudioShell.tsx` |
| 主导航选中背景移动、图标明暗过渡 | `src/app/SidebarNavigation.tsx`、`src/design/navigation-motion.css` |
| 右侧页面快照淡入淡出、快速导航与草稿保护 | `src/app/useStudioController.ts`、`src/design/navigation-motion.css`；浮窗定位导航与减少动态效果模式不启用快照动画 |
| 独立窗口背景、原图、亮度、模糊与遮罩 | `src/app/WindowBackground.tsx`、`src/design/window-background.css`；背景在动画外壳外固定渲染 |
| 正式品牌图标、浏览器图标与语言页标识 | `public/assets/branding/fluentstudio.svg`（按用户提供的 SVG 原样复制） |
| 页面懒加载与领域编辑器挂接 | `src/app/StudioApp.tsx` |
| 设置保存、导航、草稿保护、桌面状态 | `src/app/useStudioController.ts` |
| 搜索按钮展开的悬浮窗、深色模糊背景与键盘选择 | `src/app/CommandMenu.tsx`、`src/design/command-search.css` |
| 控件与选项索引、分区路径、定位与高亮 | `scripts/search-index.mjs`、`src/app/control-search.ts`、`src/app/search-types.ts`；Vite 在源码上写入 `data-search-id`，不依赖 DOM 顺序 |
| 首页关键操作、节目预览、播出场景、比赛/输出状态 | `src/app/pages/ControlRoom.tsx` |
| 节目预览网页的加载占位、首屏就绪与淡入 | `src/app/features/ProgramPreview.tsx`、`src/workbench/useProgramPreviewReady.ts`、`src/design/program-preview.css`；就绪消息仅用于节目预览内嵌网页 |
| 开播检查入口、按钮展开为悬浮面板的动画与定位 | `src/app/PreflightPopover.tsx`、`src/design/preflight-popover.css`；检查内容为 `src/studio/PreflightCheck.tsx` |
| 播出规则、转场设置、选手显示、赛事播报 | `src/app/pages/BroadcastControls.tsx` |
| 配置包导入导出与旧版迁移 | `src/app/features/ConfigurationPackage.tsx` |
| 账户按钮展开的悬浮窗、可选登录与个人云同步 | `src/app/AccountControl.tsx`、`src/design/account-popover.css`；遮罩与面板外框沿用搜索窗样式 |
| 导播随身控制台按钮展开的浮窗、配对地址与设备状态 | `src/components/LanConsoleEntry.tsx`、`src/styles/lan-console-entry.css`；复用账户浮窗的外框、动画与按钮交接规则，不显示背景遮罩 |
| 浮窗开关、原按钮隐藏与收回完成后的交接 | `src/app/usePopoverPresence.ts`；搜索、开播检查与账户共同使用 |
| 颜色、字体、圆角、应用布局 | `src/design/tokens.css` |
| 公共控件、弹窗、页签、空状态 | `src/design/ui.tsx`、`components.css` |
| 带按压与弹性过渡的统一开关 | `SwitchControl`；自动导播旧开关与外观设置共用，保留原点击处理与禁用状态 |
| iOS 粗滑杆、内部标签、逐帧反馈与提交限频 | `src/design/SliderControl.tsx`、`slider.css`；原生 range 保留键盘、范围、步进和搜索定位 |
| 深浅主题代码、内联代码与 CSS 编辑器配色 | `src/design/CodeBlock.tsx`、`code.css`、`src/studio/CanvasCssEditor.tsx` |
| 非文本控件的选取、光标与点击外框规则 | `src/design/interaction.css`；文本输入与代码容器保留编辑和选取，键盘焦点用颜色提示 |
| 下拉选择框、展开菜单与选项状态 | `src/design/select.css`；保留原有 select/option 和变更事件 |
| 页面、弹窗、时间轴及工具面板滚动条 | `src/design/scrollbars.css` |
| 固定子导航、独立内容滚动与嵌套分区高度 | `SectionTabs` / `SubpageLayout`，`src/design/useSectionViewport.ts`、`src/design/subnavigation.css`；导播工作台下方的横向分区滚到顶部后吸附 |
| 设置行左右对齐、按钮组与卡片内部间距 | `SettingRow`、`ActionGroup`、`nx-card-body` |
| 领域编辑器的统一外观 | `src/design/panels.css` |
| 旧版按钮、选项、语音与聊天选择、画布工具、团队表单的样式适配 | `src/design/feature-controls.css`；沿用 `--nx-*` 主题变量 |
| 自动导播六个子页的面板、配置提示、诊断、机位、模型与录制控件 | `src/design/observer-controls.css`；包括飞行快捷键条、地图筛选栏与雷达容器，总览三个总开关使用 `SwitchControl` |
| 局内互动的语音识别、模型状态与录音保留设置 | `src/listen-in/ListenInSettings.tsx`；桌面子导航为语音、文字、设置，搜索定位同步到设置页 |

| 页面 | 主要文件 | 复用的领域编辑器 |
| --- | --- | --- |
| 导播工作台 | `src/app/pages/ControlRoom.tsx` | `BroadcastDesk`、`MediaSettings`；开播检查由 `StudioShell` 中的 `PreflightPopover` 打开 |
| 自动导播 | `src/observer/ObserverWorkspace.tsx` | `src/observer/components/panels/` |
| 击杀回放 | `src/studio/panels/ReplayControl.tsx` | `ReplayTransport` |
| 语音捕获 | `src/studio/panels/VoiceCapture.tsx` | BOT 与选手绑定界面 |
| 局内互动 | `src/listen-in/CommunicationsPanel.tsx` | `ListenInPanel`、`ChatPanel`、`ListenInSettings`；语音与文字页不重复显示子页标题 |
| 锦标赛管理 | `src/studio/panels/Tournaments.tsx` | `TournamentFormatDiagram` |
| 比赛配置 | `src/app/pages/MatchPage.tsx` | `MatchSetup`、`MapVetoEditor`、`Graphics`、`Library` |
| 画布编辑 | `src/studio/panels/CanvasEditor.tsx` | 图层树、属性、规则、曲线编辑器 |
| 素材与布局 | `src/studio/panels/Customization.tsx` | 图片裁剪、选手素材与布局设置 |
| 小地图 | `src/studio/panels/RadarSettings.tsx` | 雷达配置 |
| 输出设置 | `src/studio/panels/OutputSettings.tsx` | OBS 来源、画布分辨率 |
| 软件设置 | `src/app/pages/SettingsPage.tsx` | GSI、网站数据、外观、语言、配置、诊断 |
| 团队空间 | `src/components/Account.tsx` 的 `WorkspaceSettings` | 可选登录后的空间管理 |

## 边界

页面子导航统一使用 SectionTabs / SubpageLayout 与共享的基础样式。导播工作台将横向分区放在预览、播出控制和比赛状态之后，滚到工作区顶部后吸附；其他桌面页面保留设置页参考的左侧导航，导航保持原位，内容区独立滚动。窄窗口按共享组件规则切换为横向排列并保持固定。嵌套导航按父内容区剩余高度布局。SectionTabs 保留已访问内容，由领域控制器管理内容的页面使用 SubpageLayout。

`src/components/Studio.tsx` 保留为兼容导出，实际新页面在 `src/app/`。配置字段名、服务路由和领域编辑逻辑沿用原版。正式客户端使用真实 preload、Electron IPC 和本地后端，不包含浏览器示例账户或桌面适配器。

`src/components/Overlay.tsx` 用于实际 HUD 输出与节目预览；只有 `/preview?editor=1` 使用编辑器模拟数据。预览保留 HUD 输出开关，不自动开启屏幕遮罩或播放音频。
# 2026-12-26 输入与窗口栏更新

窗口栏由 `src/app/StudioShell.tsx` 与 `src/design/tokens.css` 管理；品牌文字随侧栏折叠隐藏，分割线使用 subgrid 跟随侧栏宽度，专业 Logo 与主导航图标对齐。

文本控件统一位于 `src/components/ui`，共享字段使用 shadcn Input、InputGroup、Textarea、Field；数字输入由 `src/design/NumericInput.tsx` 适配 coss NumberField。主题在 `src/design/shadcn.css`，继续使用现有设计变量。实际失焦保存通知由 `src/design/save-feedback.ts` 跟踪本地写入与云同步结果。圣诞入口通过 `src/client-appearance.ts` 的 `seasonalThemesEnabled = false` 隐藏，实现与用户偏好保留。

账户浮窗的管理与退出操作固定在底部，正文独立滚动。状态栏区分本地服务、云服务与同步状态，点击云状态可打开账户浮窗。搜索 InputGroup 使用自动宽度，避免全宽与左右留白叠加。

`AccountControl` 在个人工作区显示个人头像，团队空间中显示团队头像与名称，退出团队后跟随桌面状态恢复个人身份。打开浮窗会刷新官网资料；头像加载失败时显示对应的个人首字或团队图标。底部按钮统一两列等宽。旧配置恢复在 `CloudSyncSettings` 中使用独立的折叠备份列表，不再使用同步冲突提示样式。

`scripts/i18n-source.mjs` 同时处理内联子导航、嵌套 JSX 内容和操作区提示；技术属性、路径及用户输入不翻译。`scripts/translate-catalogs.py` 清理模型分词标记，`shared/i18n.mjs` 在目录校验时拒绝残留标记。
