# 安装器启动兼容性与诊断

报告环境：Windows 10 20H2，OS Build 19042.804（2021-02-09 KB4601319）。微软文档列出该系统内置 .NET Framework 4.8；不能仅凭 Win10 / Win11 差异判定闪退原因。

本次代码审计未发现安装流程必须调用 Win11 API。新版仅在 Build 22000 以上调用 DWM 装饰接口，Win10 使用默认标题栏。客户端 Electron 与 WPF 安装器是不同进程，安装器未显示与安装后客户端退出要分开诊断。补充反馈为窗口框短暂出现、内容尚未绘制即退出，重点排查 WPF 初始布局、图标 / 字体及渲染阶段。

用户确认使用官网最新包，并提供了 `FluentStudio-2.13.2-LTS-win-x64-Setup.exe`。实测大小 236277925 字节，SHA-256 为 `278d8efa6dd3f5ea5a0351ebc0657cb9b57edf8e4e6c73ee4f87142a45fbbf6e`，与正式发布记录完全一致，因此已排除旧包及传输损坏。窗口框短暂出现也说明已进入窗口创建阶段，不能将问题直接归为缺少运行库。

另外发现桌面 FluentStudio 目录下的通用交付件 `Fluent Studio Setup.exe` 仍为 2.12.1，这是独立的交付问题，不是本次闪退根因。发布流程现会在 LTS 发布成功后同步刷新该通用交付件及元数据，避免继续分发旧版本；历史版本保留在源码的 build-online/releases。

## 已确认的代码问题与处理

- 原构建直接引用构建机 .NET Framework 实现程序集，没有固定 API 基线。改为 net48 项目，固定 Microsoft.NETFramework.ReferenceAssemblies.net48 1.0.3，并验证生成的 TargetFrameworkAttribute。客户机不需要安装 .NET SDK、.NET 8 / 10 或 .NET Framework 4.8.1。
- 原入口直接引用 WPF 类型，部分加载失败可发生在入口 JIT 阶段，超出同一方法内 try/catch。新增无 WPF 类型的 Bootstrap，通过禁止内联的方法进入安装逻辑，以 BCL / Win32 错误出口记录早期失败。
- 原来仅带 `/log` 时保存错误，且写日志失败会再次抛异常。现在启动自动记录版本、系统 Build / UBR、.NET Release、进程架构、启动阶段和异常；指定日志不可写时回退；不自动上传。
- 增加 Dispatcher / AppDomain 未处理异常记录。图标改为内嵌 ICO，按 OnLoad 方式读取并冻结，避免从约 236 MB 的 SFX 文件通过 Shell / GDI+ 提取图标；图标异常采用默认图标。安装器窗口采用软件渲染，减少旧图形驱动路径的依赖。软件渲染仅影响安装器，未改变客户端的图形设置。

## 日志位置

默认：`%LOCALAPPDATA%\FluentStudio\InstallerLogs\setup-日期-进程号.log`。

若该目录不可写，回退到 `%TEMP%\FluentStudioInstallerLogs`。也可指定 `/log "完整文件路径"`。窗口无法初始化时，尽量使用独立 Win32 对话框提示异常和日志路径，避免再次依赖 WPF。

记录不包含账号凭据、网站令牌或整个环境变量列表。CLR 本身尚未启动、系统直接拦截或原生崩溃等情况可能早于托管日志，此时仍需 Windows Application Error / .NET Runtime 事件或 WER 记录。

## 验证边界

当前实际测试机器为 Windows 11 Build 28000，没有可用的 Windows 10 19042 虚拟机。已在隔离目录验证 net48 编译、真实隐藏窗口启动、软件渲染、缺失依赖异常、Dispatcher 异常、不可写日志回退，以及安装 / 回滚 / 卸载。不能将这些测试表述为已在用户的 19042.804 环境复现并确认修复。

若兼容版本在该用户环境仍异常，新的启动日志可区分 CLR / WPF 加载、窗口创建、解包安装与客户端启动阶段，再进一步定位。

参考：[KB4601319](https://support.microsoft.com/en-gb/servicing/os/windows-10/2021/02/february-9-2021-kb4601319-os-builds-19041-804-and-19042-804)、[.NET Framework 与 Windows 版本](https://learn.microsoft.com/en-us/dotnet/framework/install/on-windows-and-server)、[WPF 软件渲染](https://learn.microsoft.com/en-us/dotnet/api/system.windows.media.renderoptions.processrendermode)、[Win11 圆角 API](https://learn.microsoft.com/en-us/windows/win32/api/dwmapi/ne-dwmapi-dwm_window_corner_preference)。
