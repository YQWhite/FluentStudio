# 安装器启动兼容性与诊断

报告环境：Windows 10 20H2，OS Build 19042.804。表现为安装窗口框短暂出现，内容尚未绘制即退出。当前开发机为 Windows 11 Build 28000，没有可用的相同 Win10 虚拟机。

## 三份用户日志确认的故障

2026-12-23 提供的 `setup-20261223-100825-009-25964.log`、`setup-20261223-100831-473-21992.log`、`setup-20261223-100834-933-26004.log` 均来自 2.13.3，并记录相同调用栈：

```text
[platform] framework-release=533325
[render-mode] SoftwareOnly
[window-handle-created] initializing-window
System.TypeInitializationException: System.Windows.Automation.Peers.AutomationPeer
  System.TypeLoadException: Method 'GetSelection' in type
  'MS.Internal.Automation.SelectionProviderWrapper' from assembly 'PresentationCore'
  does not have an implementation.
  at AutomationPeer.Initialize / .cctor
  at AutomationPeer.RaiseFocusChangedEventHelper
  at KeyboardDevice.ChangeFocus
  at HwndKeyboardInputProvider.OnSetFocus
```

窗口获得键盘焦点时，WPF 初始化 UI Automation 类型失败，因此首屏未绘制即退出。Release 533325 对应已安装 .NET Framework 4.8.1；软件渲染也已生效。不能再将这次崩溃归因于未安装 .NET 或默认 GPU 渲染。

WPF 上游 [issue #8056](https://github.com/dotnet/wpf/issues/8056) 记录了同样异常，由 PresentationCore 与 UIAutomationProvider / UIAutomationTypes 文件版本混用触发。这支持运行时接口不匹配这一方向，但用户日志没有这些 DLL 的实际文件版本，无法断言是哪次系统更新、哪份文件或第三方修改造成，也不能仅凭系统 Build 推断。不得直接替换用户系统 DLL。

此前提供的官网 2.13.2 安装包实测大小 236277925 字节、SHA-256 `278d8efa6dd3f5ea5a0351ebc0657cb9b57edf8e4e6c73ee4f87142a45fbbf6e`，与正式记录一致，已排除旧包及传输损坏。

## 2.13.4 / Replay 2.12.4 的处理

- 安装与卸载界面改用 .NET Framework WinForms / Windows 原生控件，完全移除 PresentationCore、PresentationFramework、WindowsBase、System.Xaml 程序集引用。安装器不再执行日志中报错的 WPF AutomationPeer 初始化路径。
- 保留标准文本框、按钮、复选框、进度条和辅助功能名称；不通过禁用辅助功能规避异常。
- 目录选择优先使用现有原生文件夹选择接口，失败后回退到原生 FolderBrowserDialog。
- 保留固定 net48 参考程序集、独立 Bootstrap、自动诊断及 Win32 兜底错误窗口。UI 线程与 AppDomain 异常可记录；不自动上传日志。
- 安装引擎继续在旁目录完整解包后切换，失败时回滚；卸载仅按清单移除程序文件，保留用户配置与未列入清单的文件。
- 桌面通用交付件仍在 LTS 发布成功后同步刷新，保留旧版本备份。

历史 2.13.3 的 net48 编译基线、软件渲染和日志补强有独立价值，但用户日志已证明它们不足以解决这次运行时接口不匹配。

## 日志位置

默认：`%LOCALAPPDATA%\FluentStudio\InstallerLogs\setup-日期-进程号.log`。不可写时回退到 `%TEMP%\FluentStudioInstallerLogs`，也可指定 `/log "完整文件路径"`。

新界面启动日志包含 `[ui-framework] WinForms`、`[render-mode] NativeControls`，以及窗口创建和显示阶段。隔离启动测试还会主动遍历键盘与辅助功能控件，并核实已加载程序集不含 WPF。

记录不包含账号凭据、网站令牌或整个环境变量列表。CLR 尚未启动、系统直接拦截或原生崩溃可能早于托管日志，此时需 Windows Application Error / .NET Runtime 事件或 WER 记录。

## 验证边界

隔离测试覆盖：安装器与 Replay 编译、net48 元数据与无 WPF 引用、真实窗口启动、键盘与辅助功能对象、离屏界面渲染、界面按钮触发异步安装、缺失依赖 / UI 线程异常诊断、不可写日志回退、安装 / 回滚 / 卸载及用户文件保留。正式两端安装包另做启动、完整性与发布校验。

以上测试在开发机执行，不能表述为已在用户的 19042.804 环境复现并确认修复。已通过移除依赖消除日志中明确报错的代码路径，仍需该用户使用新安装包复测。

参考：[.NET Framework 版本检测](https://learn.microsoft.com/en-gb/dotnet/framework/migration-guide/how-to-determine-which-versions-are-installed)、[WPF 同类异常](https://github.com/dotnet/wpf/issues/8056)、[.NET Framework 与 Windows 版本](https://learn.microsoft.com/dotnet/framework/install/versions-and-dependencies)。
