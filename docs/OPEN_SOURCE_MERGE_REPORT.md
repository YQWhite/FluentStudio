# 主项目合并与部署记录

日期：2026-12-26。已完成 UI 合并、普通开源构建、账户与计时限制移除、语言修复及云端部署。用户负责继续人工检查桌面界面。

## 交付

| 内容 | 位置 |
| --- | --- |
| 主机安装包 | `C:\Users\WWC\Desktop\FluentStudio\源码\build-open-source\studio\releases\Fluent-Studio-2.13.5-open-source-win32-x64-Setup.exe` |
| Replay 安装包 | `C:\Users\WWC\Desktop\FluentStudio\源码\build-open-source\replay\releases\Fluent-Studio-Replay-2.12.5-open-source-win32-x64-Setup.exe` |
| ClientDev 源码备份 | 见 SOURCE_BACKUP.json；仅备份 ClientDev，698 个文件 |
| 官网、API、管理后台 | `build-20261226133326449-149f90`，blue 实例 |
| 根目录后端交付文件 | 已同步，见 BACKEND_DELIVERY_SYNC.json |

主机 SHA256：`6792165a9e065379a27d6ab55bf5f585c2772793d878dd50654accb148cd4f41`，250027011 字节。

Replay SHA256：`7a48d87ff481b570b38fa402861a963673acb3c1112d3ae299e08a0525eddb41`，331424774 字节。

客户端只在本地打包。未调用发布接口、未改变 LTS / Replay 发布指针、未提交或推送 GitHub。没有备份主项目源码。

## 功能与边界

- 新 UI 使用真实 Electron preload、IPC 与本地后端。完整自绘窗口栏保留拖动、最小化、最大化还原和关闭到托盘。
- 本地 HUD、画布、自动导播、语音、赛事和配置功能不依赖账户版本或使用预算。账户、团队成员、云同步和设备配对继续校验其身份及数据访问权限。
- 使用普通 JavaScript 和标准 ASAR，移除混淆、字节码、界面加密与反调试构建；保留原生回放、模型、EasyTier、诊断和 Replay FFmpeg 资源及第三方许可。
- 账户管理和退出操作固定于浮窗底部；状态栏区分本地服务、云服务与同步状态。
- 搜索输入组不再叠加全宽和水平留白；设置页内联子导航、嵌套操作提示已接入翻译。清理英文 316 项、繁体中文 78 项中的模型分词标记，检查其余非简体语言，并保留技术名称中的正常下划线。

## 自查与审查

最初两轮业务自查均为客户端 651 通过、1 跳过、0 失败；后端 81 通过。跳过项为未指定原生 Replay Worker 测试路径，补充指定打包后的 Worker、FFmpeg 与 FFprobe 后已实际执行通过。

代码审查发现并修复：

1. 后台账户刷新可能与资料修改并发，旧读取覆盖新资料；现在与账户操作使用同一队列。
2. 云服务错误及恢复未及时通知 renderer；增加独立状态通知，恢复不会重置账户或团队上下文。
3. systemd 内联环境值中的百分号会被展开；按 unit 语法转义，并完整继承三个环境文件。拒绝使用过期回滚日志覆盖更新的部署。
4. 取消账户分组后，历史分组公告可能扩大接收范围；历史分组和奖励公告保持隐藏，管理员明确选择新受众后才能重新发布。移除后台旧兑换、奖励和计时控件及处理分支。
5. 预览数据来源、保存与云同步反馈、重复打包输出替换及 ASAR 字典链接路径已修正并覆盖相应业务检查。
6. 补充处理用户人工检查反馈：账户退出入口、搜索框右侧溢出、内联设置漏译和本地模型分词标记。

修复后增加完整自查；最终源码结果：

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| 客户端业务 | 657 通过，0 失败，0 跳过 | test-results/self-check-5-client.log |
| 云端业务、官网与后台真实页面 | 82 通过，0 失败，0 跳过 | test-results/self-check-5-cloud.log |
| 部署器逻辑 | 本机与服务器 5 通过 | test-results/deployment-proxy-readiness.log、backend-dry-run-final.log |
| 类型与两套前端构建 | 通过 | test-results/self-check-4-build.log |
| 六语言目录 | 5634 条，全部缺失为 0 | test-results/self-check-5-i18n.log |
| 账户、设置翻译、搜索窗口尺寸 | 通过；6 个设置子页英文检查、5 种非简体导航切换、3 种尺寸及两种侧栏状态 | tests/account-popover-browser.test.mjs |
| 主机、Replay 普通归档与安装器摘要 | 通过 | build-open-source/studio/verification.json、replay/verification.json |
| 打包后的真实原生 IPC | 通过；窗口操作、全部页面、文字及数字持久化、六语言、配置包实际导入导出 | test-results/final-native-studio.log、final-native-replay.log |

第四轮完整执行中的两次失败来自 Windows 为测试分配了 Fetch 禁用端口。已修复测试监听器选择，完整第五轮通过；没有通过跳过业务断言来消除失败。

最终复审未发现待修复的 P1/P2 问题。审查重点为账户与团队隔离、输出语义、原生窗口与导入导出、翻译处理、资源打包及部署切换和回滚。上述完成依据包含真实数据读写、异常路径与 IPC，不以页面 smoke 为完成标准。

## 在线部署

部署包 SHA256：`5ac89565a81c5c9890843c7d22abad54497c0d5d9e07d014086b16d51f301ad2`。官网、API、后台 HTTPS 健康检查均返回相同 buildId；三个服务运行于 loopback 的 32200–32202，开机启动已启用，原服务停止并禁用。网站统一登录仍启用，公开方案接口返回 openSource 且无付费版本。

首次切流时，Nginx reload 尚未完成就执行了代理校验，自动回滚到原服务。修正为等待三个 HTTPS 入口均到达候选版本，并增加相应部署器测试，再以新不可变 buildId 成功部署。旧 Nginx worker 请求已排空。

持续监测 1026 次探测，记录 1 次网络请求失败；已保留原始监测记录，不将此次过程宣称为完全零失败。最终三个服务均健康。活动流式响应排空、跨实例配对状态和邮件任务完成由独立功能测试覆盖。证据位于 test-results/deployment/availability.json、https-health-final.json、features-final.json、services-final.log 及 backend-deploy-final.log。

部署前后两条客户端发布响应摘要完全相同，见 test-results/deployment/client-releases-before.json 与 client-releases-after.json。没有发布本地测试安装包。

## 未执行的外部操作

没有启动真实 CS2、真实赛事录制或在生产账户执行登录和云同步写入。原生 Replay 通过本地 OBS 协议测试，实际游戏、采集设备、OBS 场景和生产云配置由用户继续人工检查。测试进程已退出，本地预览服务器关闭，线上三个服务保持运行。

## 后续账户修复

本报告保留合并基线的检查与安装包摘要。账户与团队头像、按钮对齐及备份提示的后续修复和最新安装包摘要见 ACCOUNT_PROFILE_FIX.md。
