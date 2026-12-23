using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Microsoft.Win32;

namespace FluentStudioInstaller
{
    internal static class Common
    {
#if REPLAY
        internal const string Product = "Fluent Studio Replay";
        internal const string RegistryName = "FluentStudioReplay";
        internal const string TestRegistrySuffix = "-Replay";
        internal const string VersionSuffix = "";
        internal static bool RegistersAssociations { get { return false; } }
#else
        internal const string Product = "Fluent Studio";
        internal const string RegistryName = "FluentStudio";
        internal const string TestRegistrySuffix = "";
        internal const string VersionSuffix = " LTS";
        internal static bool RegistersAssociations { get { return true; } }
#endif
        internal const string ApplicationFile = Product + ".exe";
        internal const string UninstallerFile = "Uninstall " + Product + ".exe";
        internal const string ManifestFile = ".fluent-install-files.json";
        internal const string HistoryFile = ".fluent-install-history.json";
        internal static string RegistryPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + RegistryName;
        internal const string LayoutProgId = "FluentStudio.Layout";
        internal const string ConfigProgId = "FluentStudio.Configuration";
        internal const string CampathProgId = "FluentStudio.CameraPaths";
        internal static string ClassesPath { get { return TestRoot == null ? @"Software\Classes" : RegistryPath + @"\Classes"; } }
        internal static string TestRoot;
        internal static string DesktopShortcut { get { return Path.Combine(TestRoot ?? Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), Product + ".lnk"); } }
        internal static string MenuShortcut { get { return Path.Combine(TestRoot == null ? Environment.GetFolderPath(Environment.SpecialFolder.Programs) : Path.Combine(TestRoot, "StartMenu"), Product + ".lnk"); } }
        internal static void UseTestIntegrations(string testRoot)
        {
            if (String.IsNullOrEmpty(testRoot)) throw new InvalidOperationException("测试集成需要隔离临时目录。");
            ValidateTarget(Path.Combine(testRoot, "integration-target"), testRoot);
            TestRoot = Full(testRoot);
            RegistryPath = @"Software\ShamiroCloud\FluentStudioInstallerTests\" + Path.GetFileName(TestRoot) + TestRegistrySuffix;
        }
        internal static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 1024 * 1024 };
        internal static string Version { get { return Assembly.GetExecutingAssembly().GetName().Version.ToString(3); } }
        internal static string Self { get { return Assembly.GetExecutingAssembly().Location; } }
        internal static bool Has(string[] args, string flag) { return args.Any(value => String.Equals(value, flag, StringComparison.OrdinalIgnoreCase)); }
        internal static string Argument(string[] args, string flag)
        {
            for (int i = 0; i < args.Length; i++)
            {
                if (String.Equals(args[i], flag, StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) return args[i + 1];
                if (args[i].StartsWith(flag + "=", StringComparison.OrdinalIgnoreCase)) return args[i].Substring(flag.Length + 1);
            }
            return null;
        }
        internal static string Quote(string value) { return "\"" + value.Replace("\"", "\\\"") + "\""; }
        internal static string Full(string value) { return Path.GetFullPath(value).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar); }
        internal static bool Same(string a, string b) { return String.Equals(Full(a), Full(b), StringComparison.OrdinalIgnoreCase); }
        internal static bool Within(string root, string value)
        {
            return Full(value).StartsWith(Full(root) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
        }
        internal static string RelativeFile(string relative)
        {
            if (String.IsNullOrEmpty(relative) || relative.Length > 240 || relative.Contains("\\") || relative.StartsWith("/") || relative.IndexOf(':') >= 0 || relative.Any(c => c < 32 || c == 127)) throw new InvalidDataException("安装文件路径无效。");
            foreach (string part in relative.TrimEnd('/').Split('/'))
            {
                string basename = part.Split('.')[0].ToUpperInvariant();
                if (String.IsNullOrEmpty(part) || part == "." || part == ".." || part.EndsWith(".") || part.EndsWith(" ") || basename == "CON" || basename == "PRN" || basename == "AUX" || basename == "NUL" || (basename.Length == 4 && (basename.StartsWith("COM") || basename.StartsWith("LPT")) && basename[3] >= '1' && basename[3] <= '9')) throw new InvalidDataException("安装文件路径无效。");
            }
            return relative.TrimEnd('/').Replace('/', Path.DirectorySeparatorChar);
        }
        internal static void ValidateTarget(string directory, string testRoot)
        {
            string target = Full(directory);
            if (target.Length > 200 || Same(target, Path.GetPathRoot(target)) || Same(target, Environment.GetFolderPath(Environment.SpecialFolder.UserProfile)) || Same(target, Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)) || Same(target, Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData))) throw new InvalidOperationException("请选择单独的程序安装文件夹。");
            string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
            if (Same(target, windows) || Within(windows, target)) throw new InvalidOperationException("不能安装到 Windows 系统目录。");
            string parent = Path.GetDirectoryName(target);
            for (string check = target; !String.IsNullOrEmpty(check); check = Path.GetDirectoryName(check))
                if (Directory.Exists(check) && (File.GetAttributes(check) & FileAttributes.ReparsePoint) != 0) throw new InvalidOperationException("安装路径不能包含目录链接。");
            if (!String.IsNullOrEmpty(testRoot))
            {
                string root = Full(testRoot);
                if (!Path.GetFileName(root).StartsWith("fluent-installer-test-", StringComparison.Ordinal) || !Same(Path.GetDirectoryName(root), Path.GetTempPath()) || !Within(root, target)) throw new InvalidOperationException("测试安装只能写入指定的隔离临时目录。");
            }
#if REPLAY
            string mainDefault = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Fluent Studio");
            if (Same(target, mainDefault) || Within(mainDefault, target)) throw new InvalidOperationException("请选择独立的 Fluent Studio Replay 安装文件夹。");
            for (string check = target; !String.IsNullOrEmpty(check); check = Path.GetDirectoryName(check))
                if (File.Exists(Path.Combine(check, "Fluent Studio.exe")) || File.Exists(Path.Combine(check, "Uninstall Fluent Studio.exe"))) throw new InvalidOperationException("请选择独立的 Fluent Studio Replay 安装文件夹。");
#endif
            if (Directory.Exists(target) && Directory.EnumerateFileSystemEntries(target).Any() && (!File.Exists(Path.Combine(target, ApplicationFile)) || !File.Exists(Path.Combine(target, "resources", "app.asar")))) throw new InvalidOperationException("该文件夹已有其他文件。请选择空文件夹或现有 " + Product + " 安装目录。");
        }
        internal static void EnsureStopped(string directory)
        {
            string expected = Path.Combine(Full(directory), ApplicationFile);
            foreach (Process process in Process.GetProcessesByName(Product))
            {
                using (process)
                {
                    string filename = null;
                    try { filename = process.MainModule.FileName; } catch { continue; }
                    if (Same(filename, expected)) throw new InvalidOperationException(Product + " 正在运行，请先退出程序，再重试安装或卸载。");
                }
            }
        }
        internal static void EnsureNoOtherInstance()
        {
            foreach (Process process in Process.GetProcessesByName(Product))
                using (process) if (!process.HasExited) throw new InvalidOperationException("检测到 " + Product + " 已在运行。请先退出已有程序，再点击“完成”启动新版本。");
        }
        internal static void Move(string source, string destination)
        {
            Exception last = null;
            for (int i = 0; i < 30; i++)
            {
                try { Directory.Move(source, destination); return; }
                catch (IOException error) { last = error; Thread.Sleep(250); }
                catch (UnauthorizedAccessException error) { last = error; Thread.Sleep(250); }
            }
            throw new IOException("安装文件仍被占用，请关闭程序后重试。", last);
        }
        // 更新后只刷新仍指向本目录的卸载条目，避免覆盖用户已迁移的安装登记。
        internal static void Register(string directory, bool existingOnly)
        {
            using (RegistryKey existing = Registry.CurrentUser.OpenSubKey(RegistryPath))
            {
                if (existingOnly && (existing == null || !Same(Convert.ToString(existing.GetValue("InstallLocation", "")), directory))) return;
            }
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(RegistryPath))
            {
                key.SetValue("DisplayName", Product);
                key.SetValue("DisplayVersion", Version);
                key.SetValue("Publisher", "ShamiroCloud");
                key.SetValue("InstallLocation", directory);
                key.SetValue("DisplayIcon", Path.Combine(directory, ApplicationFile));
                key.SetValue("UninstallString", Quote(Path.Combine(directory, UninstallerFile)));
                key.SetValue("QuietUninstallString", Quote(Path.Combine(directory, UninstallerFile)) + " /silent");
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            }
            if (RegistersAssociations)
            {
                RegisterLayouts(directory);
                RegisterConfigurations(directory);
                RegisterCameraPaths(directory);
            }
        }
        internal static void RegisterConfigurations(string directory)
        {
            string command = Quote(Path.Combine(directory, ApplicationFile)) + " " + Quote("%1");
            using (RegistryKey type = Registry.CurrentUser.CreateSubKey(ClassesPath + "\\" + ConfigProgId))
            {
                type.SetValue("", "Fluent Studio 完整配置包");
                type.SetValue("FluentStudioOwner", Full(directory));
                using (RegistryKey icon = type.CreateSubKey("DefaultIcon")) icon.SetValue("", Quote(Path.Combine(directory, "config-package.ico")) + ",0");
                using (RegistryKey open = type.CreateSubKey(@"shell\open\command")) open.SetValue("", command);
            }
            using (RegistryKey extension = Registry.CurrentUser.CreateSubKey(ClassesPath + @"\.fluentconfig"))
            {
                string current = Convert.ToString(extension.GetValue("", ""));
                if (TestRoot == null)
                {
                    if (String.IsNullOrEmpty(current)) using (RegistryKey merged = Registry.ClassesRoot.OpenSubKey(".fluentconfig")) current = merged == null ? "" : Convert.ToString(merged.GetValue("", ""));
                    using (RegistryKey choice = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.fluentconfig\UserChoice"))
                    {
                        string chosen = choice == null ? "" : Convert.ToString(choice.GetValue("ProgId", ""));
                        if (!String.IsNullOrEmpty(chosen) && chosen != ConfigProgId) current = chosen;
                    }
                }
                if (String.IsNullOrEmpty(current) || current == ConfigProgId) extension.SetValue("", ConfigProgId);
                using (RegistryKey choices = extension.CreateSubKey("OpenWithProgids")) choices.SetValue(ConfigProgId, new byte[0], RegistryValueKind.None);
            }
            if (TestRoot == null) SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero);
        }
        internal static void RegisterLayouts(string directory)
        {
            string command = Quote(Path.Combine(directory, ApplicationFile)) + " " + Quote("%1");
            using (RegistryKey type = Registry.CurrentUser.CreateSubKey(ClassesPath + "\\" + LayoutProgId))
            {
                type.SetValue("", "Fluent Studio UI 布局");
                type.SetValue("FluentStudioOwner", Full(directory));
                using (RegistryKey icon = type.CreateSubKey("DefaultIcon")) icon.SetValue("", Quote(Path.Combine(directory, "layout-file.ico")) + ",0");
                using (RegistryKey open = type.CreateSubKey(@"shell\open\command")) open.SetValue("", command);
            }
            using (RegistryKey extension = Registry.CurrentUser.CreateSubKey(ClassesPath + @"\.fluentlayout"))
            {
                string current = Convert.ToString(extension.GetValue("", ""));
                if (TestRoot == null)
                {
                    if (String.IsNullOrEmpty(current)) using (RegistryKey merged = Registry.ClassesRoot.OpenSubKey(".fluentlayout")) current = merged == null ? "" : Convert.ToString(merged.GetValue("", ""));
                    using (RegistryKey choice = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.fluentlayout\UserChoice"))
                    {
                        string chosen = choice == null ? "" : Convert.ToString(choice.GetValue("ProgId", ""));
                        if (!String.IsNullOrEmpty(chosen) && chosen != LayoutProgId) current = chosen;
                    }
                }
                // Register an available handler without replacing another app's
                // default. Never modify Explorer's protected UserChoice value.
                if (String.IsNullOrEmpty(current) || current == LayoutProgId) extension.SetValue("", LayoutProgId);
                using (RegistryKey choices = extension.CreateSubKey("OpenWithProgids")) choices.SetValue(LayoutProgId, new byte[0], RegistryValueKind.None);
            }
            if (TestRoot == null) SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero);
        }
        internal static void RegisterCameraPaths(string directory)
        {
            string command = Quote(Path.Combine(directory, ApplicationFile)) + " " + Quote("%1");
            using (RegistryKey type = Registry.CurrentUser.CreateSubKey(ClassesPath + "\\" + CampathProgId))
            {
                type.SetValue("", "Fluent Studio 摄像机运镜配置");
                type.SetValue("FluentStudioOwner", Full(directory));
                using (RegistryKey icon = type.CreateSubKey("DefaultIcon")) icon.SetValue("", Quote(Path.Combine(directory, "fluentcampath.ico")) + ",0");
                using (RegistryKey open = type.CreateSubKey(@"shell\open\command")) open.SetValue("", command);
            }
            using (RegistryKey extension = Registry.CurrentUser.CreateSubKey(ClassesPath + @"\.fluentcampath"))
            {
                string current = Convert.ToString(extension.GetValue("", ""));
                if (TestRoot == null)
                {
                    if (String.IsNullOrEmpty(current)) using (RegistryKey merged = Registry.ClassesRoot.OpenSubKey(".fluentcampath")) current = merged == null ? "" : Convert.ToString(merged.GetValue("", ""));
                    using (RegistryKey choice = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.fluentcampath\UserChoice"))
                    {
                        string chosen = choice == null ? "" : Convert.ToString(choice.GetValue("ProgId", ""));
                        if (!String.IsNullOrEmpty(chosen) && chosen != CampathProgId) current = chosen;
                    }
                }
                if (String.IsNullOrEmpty(current) || current == CampathProgId) extension.SetValue("", CampathProgId);
                using (RegistryKey choices = extension.CreateSubKey("OpenWithProgids")) choices.SetValue(CampathProgId, new byte[0], RegistryValueKind.None);
            }
            if (TestRoot == null) SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero);
        }
        [System.Runtime.InteropServices.DllImport("shell32.dll")]
        private static extern void SHChangeNotify(uint eventId, uint flags, IntPtr item1, IntPtr item2);
        internal static void Shortcut(string filename, string target)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(filename));
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            object shell = Activator.CreateInstance(shellType);
            object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { filename });
            Type shortcutType = shortcut.GetType();
            shortcutType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { target });
            shortcutType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { Path.GetDirectoryName(target) });
            shortcutType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { Product });
            shortcutType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, new object[0]);
            System.Runtime.InteropServices.Marshal.FinalReleaseComObject(shortcut);
            System.Runtime.InteropServices.Marshal.FinalReleaseComObject(shell);
        }
    }

    internal static class Program
    {
        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        internal static int Run(string[] args)
        {
            try
            {
#if UNINSTALLER
                return Uninstaller.Run(args);
#else
                Options options = Options.Parse(args);
                StartupReport.Write("options-ready", "silent=" + options.Silent);
                if (!options.Silent || !String.IsNullOrEmpty(Common.Argument(args, "/render-test")) || Common.Has(args, "/ui-smoke"))
                {
                    RenderOptions.ProcessRenderMode = System.Windows.Interop.RenderMode.SoftwareOnly;
                    StartupReport.Write("render-mode", Convert.ToString(RenderOptions.ProcessRenderMode));
                }
                string render = Common.Argument(args, "/render-test");
                if (!String.IsNullOrEmpty(render))
                {
                    Common.ValidateTarget(Path.Combine(options.TestRoot ?? "", "render-target"), options.TestRoot);
                    if (String.IsNullOrEmpty(options.TestRoot) || !Common.Within(options.TestRoot, render)) throw new InvalidOperationException("渲染测试必须使用隔离临时目录。");
                    SetupWindow preview = new SetupWindow(options);
                    FrameworkElement element = (FrameworkElement)preview.Content;
                    element.Measure(new Size(632, 552)); element.Arrange(new Rect(0, 0, 632, 552)); element.UpdateLayout();
                    System.Windows.Media.Imaging.RenderTargetBitmap bitmap = new System.Windows.Media.Imaging.RenderTargetBitmap(700, 630, 96, 96, PixelFormats.Pbgra32);
                    DrawingVisual background = new DrawingVisual();
                    using (DrawingContext drawing = background.RenderOpen()) { drawing.DrawRectangle(new SolidColorBrush(System.Windows.Media.Color.FromRgb(23, 28, 33)), null, new Rect(0, 0, 700, 630)); drawing.PushTransform(new TranslateTransform(34, 26)); drawing.DrawRectangle(new VisualBrush(element), null, new Rect(0, 0, 632, 552)); }
                    bitmap.Render(background);
                    System.Windows.Media.Imaging.PngBitmapEncoder encoder = new System.Windows.Media.Imaging.PngBitmapEncoder(); encoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(bitmap));
                    using (FileStream output = File.Create(render)) encoder.Save(output);
                    preview.Close();
                    return 0;
                }
                if (options.Silent && !Common.Has(args, "/ui-smoke"))
                {
                    Installation result = Engine.Install(options, (progress, message) => { }, CancellationToken.None);
                    if (options.Launch) Engine.Launch(result);
                    return 0;
                }
                Application application = new Application();
                application.DispatcherUnhandledException += delegate(object sender, System.Windows.Threading.DispatcherUnhandledExceptionEventArgs eventArgs)
                {
                    StartupReport.Fail(eventArgs.Exception, args, "dispatcher-error");
                    eventArgs.Handled = true;
                    application.Shutdown(1);
                };
                SetupWindow window = new SetupWindow(options);
                if (Common.Has(args, "/ui-smoke"))
                {
                    if (!StartupReport.IsIsolatedTest(args)) throw new InvalidOperationException("界面启动测试需要隔离临时目录与静默模式。");
                    Common.ValidateTarget(Path.Combine(options.TestRoot, "ui-smoke-target"), options.TestRoot);
                    window.ShowInTaskbar = false; window.ShowActivated = false; window.WindowState = WindowState.Minimized;
                    window.Loaded += delegate
                    {
                        window.Dispatcher.BeginInvoke(System.Windows.Threading.DispatcherPriority.ApplicationIdle, new Action(delegate
                        {
                            if (Environment.GetEnvironmentVariable("FLUENT_INSTALLER_TEST_FAIL_STARTUP") == "dispatcher") throw new InvalidOperationException("Installer dispatcher failure fixture");
                            window.Close();
                        }));
                    };
                }
                return application.Run(window);
#endif
            }
            catch (Exception error)
            {
                return StartupReport.Fail(error, args, "setup-error");
            }
        }
    }

#if !UNINSTALLER
    internal sealed class Options
    {
        internal string Directory;
        internal string TestRoot;
        internal bool Silent;
        internal bool Desktop = true;
        internal bool StartMenu = true;
        internal bool Registry = true;
        internal bool Launch = true;
        internal static Options Parse(string[] args)
        {
            Options result = new Options();
            result.Directory = Common.Argument(args, "/dir") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", Common.Product);
            if (Common.Argument(args, "/dir") == null)
                using (RegistryKey installed = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(Common.RegistryPath))
                {
                    string previous = installed == null ? null : Convert.ToString(installed.GetValue("InstallLocation", ""));
                    if (!String.IsNullOrWhiteSpace(previous) && System.IO.Directory.Exists(previous) && File.Exists(Path.Combine(previous, Common.ApplicationFile))) result.Directory = previous;
                }
            result.TestRoot = Common.Argument(args, "/test-root");
            result.Silent = Common.Has(args, "/silent");
            result.Desktop = !Common.Has(args, "/no-shortcuts");
            result.StartMenu = result.Desktop;
            result.Registry = !Common.Has(args, "/no-registry");
            result.Launch = !Common.Has(args, "/no-launch");
            if (!String.IsNullOrEmpty(result.TestRoot))
            {
                if (!result.Silent) throw new InvalidOperationException("隔离测试必须使用静默模式。");
                result.Desktop = result.StartMenu = result.Registry = result.Launch = false;
                if (Common.Has(args, "/test-integrations"))
                {
                    Common.UseTestIntegrations(result.TestRoot);
                    result.Desktop = result.StartMenu = result.Registry = true;
                }
            }
            return result;
        }
    }
    internal sealed class Installation
    {
        internal string Directory;
        internal string Backup;
    }
    internal static class Engine
    {
        internal static readonly byte[] Magic = Encoding.ASCII.GetBytes("FLUENT_STUDIO_SETUP_V1");
        internal static void Copy(Stream source, Stream target, long length, Action<long> progress, CancellationToken cancellation)
        {
            byte[] buffer = new byte[128 * 1024];
            long remaining = length;
            while (remaining > 0)
            {
                cancellation.ThrowIfCancellationRequested();
                int read = source.Read(buffer, 0, (int)Math.Min(buffer.Length, remaining));
                if (read == 0) throw new EndOfStreamException("安装包不完整。");
                target.Write(buffer, 0, read);
                remaining -= read;
                progress(read);
            }
        }
        // 安装包将 ZIP 附在可执行文件后，尾部元数据提供归档范围和校验值，供解压前核对。
        internal static void ExtractPayload(string filename, string zip, CancellationToken cancellation)
        {
            using (FileStream source = File.Open(filename, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                if (source.Length < 82 || source.Length > 1024L * 1024 * 1024) throw new InvalidDataException("安装包大小无效。");
                if (source.ReadByte() != 'M' || source.ReadByte() != 'Z') throw new InvalidDataException("安装程序格式无效。");
                source.Seek(-80, SeekOrigin.End);
                byte[] footer = new byte[80];
                if (source.Read(footer, 0, footer.Length) != footer.Length) throw new InvalidDataException("安装包信息不完整。");
                for (int i = 0; i < 32; i++) if (footer[i] != (i < Magic.Length ? Magic[i] : 0)) throw new InvalidDataException("安装包标记无效。");
                ulong offset = BitConverter.ToUInt64(footer, 32), size = BitConverter.ToUInt64(footer, 40);
                if (offset == 0 || size < 100 || size > 1024UL * 1024 * 1024 || offset > (ulong)source.Length || size != (ulong)source.Length - 80 - offset) throw new InvalidDataException("安装包范围无效。");
                source.Position = (long)offset;
                using (FileStream target = File.Open(zip, FileMode.CreateNew, FileAccess.Write, FileShare.None)) Copy(source, target, (long)size, bytes => { }, cancellation);
                using (SHA256 sha = SHA256.Create())
                using (FileStream target = File.OpenRead(zip))
                {
                    byte[] hash = sha.ComputeHash(target);
                    for (int i = 0; i < hash.Length; i++) if (hash[i] != footer[48 + i]) throw new InvalidDataException("安装包校验失败，请重新下载。");
                }
            }
        }
        // 先在目标旁完整解压，再确认程序已退出并切换目录；提交失败时尝试恢复旧目录。
        internal static Installation Install(Options options, Action<double, string> progress, CancellationToken cancellation)
        {
            string directory = Common.Full(options.Directory);
            Common.ValidateTarget(directory, options.TestRoot);
            Common.EnsureStopped(directory);
            string parent = Path.GetDirectoryName(directory);
            System.IO.Directory.CreateDirectory(parent);
            string transaction = Path.Combine(parent, ".fluent-install-" + Guid.NewGuid().ToString("N"));
            string stage = Path.Combine(transaction, "new-app");
            string zip = Path.Combine(transaction, "payload.zip");
            string backup = Path.Combine(parent, ".fluent-backup-" + Guid.NewGuid().ToString("N"));
            bool previousMoved = false, installed = false;
            System.IO.Directory.CreateDirectory(stage);
            try
            {
                progress(1, "正在校验安装包…");
                ExtractPayload(Common.Self, zip, cancellation);
                progress(8, "正在准备程序文件…");
                using (ZipArchive archive = ZipFile.OpenRead(zip))
                {
                    if (archive.Entries.Count == 0 || archive.Entries.Count > 5000) throw new InvalidDataException("安装文件数量无效。");
                    HashSet<string> paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    long total = 0, extracted = 0;
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        string relative = Common.RelativeFile(entry.FullName);
                        int mode = (entry.ExternalAttributes >> 16) & 0xf000;
                        if (!paths.Add(relative) || (mode != 0 && mode != 0x8000 && mode != 0x4000)) throw new InvalidDataException("安装包包含无效文件。");
                        if (entry.Length < 0 || entry.Length > 1024L * 1024 * 1024) throw new InvalidDataException("安装文件大小无效。");
                        total = checked(total + entry.Length);
                        if (total > 2L * 1024 * 1024 * 1024) throw new InvalidDataException("安装文件总大小无效。");
                    }
                    if (!paths.Contains(Common.ApplicationFile) || !paths.Contains("resources" + Path.DirectorySeparatorChar + "app.asar") || !paths.Contains(Common.UninstallerFile) || !paths.Contains(Common.ManifestFile)) throw new InvalidDataException("安装包缺少必要文件。");
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        cancellation.ThrowIfCancellationRequested();
                        string relative = Common.RelativeFile(entry.FullName);
                        string output = Path.Combine(stage, relative);
                        if (!Common.Within(stage, output)) throw new InvalidDataException("安装路径无效。");
                        if (entry.FullName.EndsWith("/")) { System.IO.Directory.CreateDirectory(output); continue; }
                        System.IO.Directory.CreateDirectory(Path.GetDirectoryName(output));
                        using (Stream input = entry.Open())
                        using (FileStream target = File.Open(output, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                            Copy(input, target, entry.Length, bytes => { extracted += bytes; progress(8 + 82.0 * extracted / Math.Max(total, 1), "正在安装 " + Path.GetFileName(relative)); }, cancellation);
                    }
                }
                cancellation.ThrowIfCancellationRequested();
                Common.EnsureStopped(directory);
                string previousVersion = null;
                string previousManifest = Path.Combine(directory, Common.ManifestFile);
                if (File.Exists(previousManifest) && new FileInfo(previousManifest).Length < 1024 * 1024)
                {
                    try
                    {
                        Dictionary<string, object> previous = Common.Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(previousManifest, Encoding.UTF8));
                        object previousValue;
                        if (previous.TryGetValue("version", out previousValue))
                        {
                            string candidate = Convert.ToString(previousValue);
                            Version parsed;
                            if (System.Version.TryParse(candidate, out parsed) && candidate.Split('.').Length == 3) previousVersion = candidate;
                        }
                    }
                    catch { }
                }
                File.WriteAllText(Path.Combine(stage, Common.HistoryFile), Common.Json.Serialize(new { previousVersion = previousVersion, currentVersion = Common.Version }), new UTF8Encoding(false));
                progress(92, "正在完成安装…");
                if (System.IO.Directory.Exists(directory)) { Common.Move(directory, backup); previousMoved = true; }
                if (!String.IsNullOrEmpty(options.TestRoot) && Environment.GetEnvironmentVariable("FLUENT_INSTALLER_TEST_FAIL_COMMIT") == "1") throw new IOException("隔离测试：模拟文件替换失败。");
                Common.Move(stage, directory);
                installed = true;
                if (options.Registry) Common.Register(directory, false);
                if (options.Desktop) Common.Shortcut(Common.DesktopShortcut, Path.Combine(directory, Common.ApplicationFile));
                if (options.StartMenu) Common.Shortcut(Common.MenuShortcut, Path.Combine(directory, Common.ApplicationFile));
                progress(100, "安装完成");
                return new Installation { Directory = directory, Backup = previousMoved ? backup : null };
            }
            catch
            {
                if (installed && System.IO.Directory.Exists(directory)) Common.Move(directory, Path.Combine(transaction, "failed-app"));
                if (previousMoved && System.IO.Directory.Exists(backup) && !System.IO.Directory.Exists(directory)) Common.Move(backup, directory);
                throw;
            }
            finally
            {
                // Only the newly-created transaction is eligible for cleanup.
                if (System.IO.Directory.Exists(transaction) && Path.GetFileName(transaction).StartsWith(".fluent-install-", StringComparison.Ordinal) && Common.Same(Path.GetDirectoryName(transaction), parent))
                    try { System.IO.Directory.Delete(transaction, true); } catch { }
            }
        }
        // 安装完成后首次启动失败时，若有旧版备份则恢复，失败的新目录留供排查。
        internal static void Launch(Installation installation)
        {
            Common.EnsureNoOtherInstance();
            try { Process.Start(new ProcessStartInfo(Path.Combine(installation.Directory, Common.ApplicationFile)) { WorkingDirectory = installation.Directory, UseShellExecute = true }); }
            catch
            {
                if (installation.Backup != null && System.IO.Directory.Exists(installation.Backup))
                {
                    Common.EnsureStopped(installation.Directory);
                    string failed = installation.Directory + ".failed-" + Guid.NewGuid().ToString("N");
                    Common.Move(installation.Directory, failed);
                    Common.Move(installation.Backup, installation.Directory);
                }
                throw;
            }
        }
    }
    internal sealed class SetupWindow : Window
    {
        private readonly Options options;
        private readonly TextBox folder;
        private readonly CheckBox desktop, menu, launch;
        private readonly ProgressBar progress;
        private readonly TextBlock status;
        private readonly Button install, close, browse;
        private CancellationTokenSource cancellation = new CancellationTokenSource();
        private bool busy;
        private Installation installation;
        private static Brush Color(string value) { return (Brush)new BrushConverter().ConvertFromString(value); }
        private static TextBlock Text(string value, double size, string color) { return new TextBlock { Text = value, FontSize = size, Foreground = Color(color), TextWrapping = TextWrapping.Wrap }; }
        private static Button Button(string value, bool accent)
        {
            Button result = new Button { Content = value, MinHeight = 40, MinWidth = 94, Padding = new Thickness(18, 9, 18, 9), Cursor = System.Windows.Input.Cursors.Hand, Background = Color(accent ? "#D5FF25" : "#30373E"), Foreground = Color(accent ? "#131710" : "#E7EBEF"), BorderThickness = new Thickness(0), FontWeight = FontWeights.SemiBold };
            FrameworkElementFactory border = new FrameworkElementFactory(typeof(Border));
            border.Name = "ButtonSurface";
            border.SetValue(Border.CornerRadiusProperty, new CornerRadius(7));
            border.SetBinding(Border.BackgroundProperty, new System.Windows.Data.Binding("Background") { RelativeSource = System.Windows.Data.RelativeSource.TemplatedParent });
            FrameworkElementFactory content = new FrameworkElementFactory(typeof(ContentPresenter));
            content.SetValue(FrameworkElement.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            content.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
            border.AppendChild(content);
            ControlTemplate template = new ControlTemplate(typeof(Button)) { VisualTree = border };
            Trigger hover = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            hover.Setters.Add(new Setter(Border.BackgroundProperty, Color(accent ? "#E2FF66" : "#414C56"), "ButtonSurface"));
            template.Triggers.Add(hover);
            Trigger pressed = new Trigger { Property = System.Windows.Controls.Button.IsPressedProperty, Value = true };
            pressed.Setters.Add(new Setter(Border.BackgroundProperty, Color(accent ? "#BDDE24" : "#242B32"), "ButtonSurface"));
            template.Triggers.Add(pressed);
            Trigger disabled = new Trigger { Property = UIElement.IsEnabledProperty, Value = false };
            disabled.Setters.Add(new Setter(UIElement.OpacityProperty, 0.45));
            disabled.Setters.Add(new Setter(FrameworkElement.CursorProperty, System.Windows.Input.Cursors.Arrow));
            template.Triggers.Add(disabled);
            Trigger focused = new Trigger { Property = UIElement.IsKeyboardFocusedProperty, Value = true };
            focused.Setters.Add(new Setter(Border.BorderThicknessProperty, new Thickness(2), "ButtonSurface"));
            focused.Setters.Add(new Setter(Border.BorderBrushProperty, Color("#FFFFFF"), "ButtonSurface"));
            template.Triggers.Add(focused);
            result.Template = template;
            return result;
        }
        internal SetupWindow(Options options)
        {
            this.options = options;
            Title = "安装 " + Common.Product;
            Width = 700; Height = 630; MinWidth = 640; MinHeight = 610;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            ResizeMode = ResizeMode.CanMinimize;
            Background = Color("#171C21"); Foreground = Color("#F1F4F6"); FontFamily = new FontFamily("Segoe UI, Microsoft YaHei UI"); FontSize = 14;
            SourceInitialized += delegate
            {
                StartupReport.Write("window-handle-created", "initializing-window");
                try
                {
                    IntPtr handle = new System.Windows.Interop.WindowInteropHelper(this).Handle;
                    int dark = 1, rounded = 2, build = Environment.OSVersion.Version.Build;
                    if (build >= 22000)
                    {
                        DwmSetWindowAttribute(handle, 20, ref dark, sizeof(int));
                        DwmSetWindowAttribute(handle, 33, ref rounded, sizeof(int));
                    }
                }
                catch (Exception error) { StartupReport.Write("window-decoration-fallback", error.Message); }
            };
            try
            {
                using (Stream icon = Assembly.GetExecutingAssembly().GetManifestResourceStream("FluentStudioInstaller.Icon"))
                    if (icon != null)
                    {
                        System.Windows.Media.Imaging.BitmapFrame image = System.Windows.Media.Imaging.BitmapFrame.Create(icon, System.Windows.Media.Imaging.BitmapCreateOptions.PreservePixelFormat, System.Windows.Media.Imaging.BitmapCacheOption.OnLoad);
                        image.Freeze(); Icon = image;
                    }
            }
            catch (Exception error) { StartupReport.Write("window-icon-fallback", error.Message); }
            Loaded += delegate { StartupReport.Write("ui-loaded", "window-created"); };
            ContentRendered += delegate { StartupReport.Write("ui-content-rendered", "first-frame-ready"); };
            Grid root = new Grid { Margin = new Thickness(34, 26, 34, 28) };
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            StackPanel header = new StackPanel();
            DockPanel brand = new DockPanel { Margin = new Thickness(0, 0, 0, 22) };
            Border mark = new Border { Width = 44, Height = 44, CornerRadius = new CornerRadius(10), Background = Color("#D5FF25"), Child = new TextBlock { Text = "N", FontSize = 28, FontWeight = FontWeights.Black, Foreground = Color("#171C21"), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center }, Margin = new Thickness(0, 0, 14, 0) };
            brand.Children.Add(mark);
            StackPanel branding = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            branding.Children.Add(Text(Common.Product.ToUpperInvariant(), 18, "#F4F7F9"));
            branding.Children.Add(Text(Common.Version + Common.VersionSuffix, 12, "#9AA6B0"));
            brand.Children.Add(branding); header.Children.Add(brand);
            header.Children.Add(Text("为下一场转播做好准备", 27, "#F4F7F9"));
            TextBlock subtitle = Text("安装到当前用户，无需管理员权限。账号与赛事配置将保留。", 14, "#A8B3BC"); subtitle.Margin = new Thickness(0, 10, 0, 24); header.Children.Add(subtitle);
            root.Children.Add(header);
            Border card = new Border { Background = Color("#222930"), CornerRadius = new CornerRadius(12), Padding = new Thickness(22), BorderBrush = Color("#364049"), BorderThickness = new Thickness(1), VerticalAlignment = VerticalAlignment.Top };
            Grid.SetRow(card, 1);
            StackPanel body = new StackPanel(); body.Children.Add(Text("安装位置", 14, "#EFF2F4"));
            DockPanel folderRow = new DockPanel { Margin = new Thickness(0, 10, 0, 16) };
            browse = Button("浏览…", false); browse.Margin = new Thickness(10, 0, 0, 0); DockPanel.SetDock(browse, Dock.Right); folderRow.Children.Add(browse);
            folder = new TextBox { Text = options.Directory, Background = Color("#171D22"), Foreground = Color("#EDF1F3"), BorderBrush = Color("#44515B"), Padding = new Thickness(10), VerticalContentAlignment = VerticalAlignment.Center, MinHeight = 40 }; folderRow.Children.Add(folder); body.Children.Add(folderRow);
            desktop = new CheckBox { Content = "创建桌面快捷方式", Foreground = Color("#E2E8EC"), IsChecked = options.Desktop, Margin = new Thickness(0, 0, 0, 10) };
            menu = new CheckBox { Content = "添加到开始菜单", Foreground = Color("#E2E8EC"), IsChecked = options.StartMenu, Margin = new Thickness(0, 0, 0, 10) };
            launch = new CheckBox { Content = "完成后启动 " + Common.Product, Foreground = Color("#E2E8EC"), IsChecked = options.Launch };
            body.Children.Add(desktop); body.Children.Add(menu); body.Children.Add(launch); card.Child = body; root.Children.Add(card);
            StackPanel footer = new StackPanel(); Grid.SetRow(footer, 2);
            status = Text("离线安装包已就绪", 13, "#A8B3BC"); status.Margin = new Thickness(0, 18, 0, 10); footer.Children.Add(status);
            progress = new ProgressBar { Minimum = 0, Maximum = 100, Height = 5, Background = Color("#303A43"), Foreground = Color("#D5FF25"), BorderThickness = new Thickness(0), Margin = new Thickness(0, 0, 0, 22) }; footer.Children.Add(progress);
            StackPanel actions = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
            close = Button("取消", false); close.Margin = new Thickness(0, 0, 10, 0); install = Button("开始安装", true); actions.Children.Add(close); actions.Children.Add(install); footer.Children.Add(actions); root.Children.Add(footer); Content = root;
            browse.Click += delegate
            {
                try
                {
                    string selected = FolderPicker.Pick(new System.Windows.Interop.WindowInteropHelper(this).Handle, folder.Text);
                    if (selected != null) folder.Text = selected;
                }
                catch
                {
                    using (System.Windows.Forms.FolderBrowserDialog dialog = new System.Windows.Forms.FolderBrowserDialog { Description = "选择 " + Common.Product + " 安装文件夹", SelectedPath = folder.Text, ShowNewFolderButton = true })
                        if (dialog.ShowDialog() == System.Windows.Forms.DialogResult.OK) folder.Text = dialog.SelectedPath;
                }
            };
            close.Click += delegate { if (busy) { cancellation.Cancel(); status.Text = "正在取消安装…"; } else Close(); };
            // 同一按钮先执行后台安装，成功后才用于完成并可选启动。失败重试时会创建新的取消令牌。
            install.Click += async delegate
            {
                if (installation != null)
                {
                    try { if (launch.IsChecked == true) Engine.Launch(installation); Close(); } catch (Exception error) { StartupReport.Write("launch-error", error.ToString()); status.Text = error.Message; }
                    return;
                }
                options.Directory = folder.Text; options.Desktop = desktop.IsChecked == true; options.StartMenu = menu.IsChecked == true; options.Launch = false;
                StartupReport.Write("install-start", "user-confirmed");
                busy = true; install.IsEnabled = folder.IsEnabled = browse.IsEnabled = desktop.IsEnabled = menu.IsEnabled = false;
                try
                {
                    installation = await Task.Run(() => Engine.Install(options, (value, message) => Dispatcher.Invoke(new Action(() => { progress.Value = value; status.Text = message; })), cancellation.Token));
                    StartupReport.Write("install-complete", "success");
                    status.Text = Common.Product + " 已安装，可以开始使用。"; install.Content = "完成"; close.Content = "关闭"; install.IsEnabled = true;
                }
                catch (OperationCanceledException) { StartupReport.Write("install-cancelled", "original-installation-preserved"); status.Text = "已取消，原有程序保持完整。"; close.Content = "关闭"; }
                catch (Exception error) { StartupReport.Write("install-error", error.ToString()); status.Text = error.Message; close.Content = "关闭"; }
                finally
                {
                    busy = false;
                    if (installation == null)
                    {
                        install.IsEnabled = folder.IsEnabled = browse.IsEnabled = desktop.IsEnabled = menu.IsEnabled = true;
                        install.Content = "重试安装";
                        cancellation.Dispose(); cancellation = new CancellationTokenSource();
                    }
                }
            };
            Closing += delegate(object sender, System.ComponentModel.CancelEventArgs args) { if (busy) { args.Cancel = true; cancellation.Cancel(); status.Text = "正在取消安装…"; } };
        }
        [System.Runtime.InteropServices.DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
    }
    internal static class FolderPicker
    {
        [System.Runtime.InteropServices.ComImport, System.Runtime.InteropServices.Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
        private class FileOpenDialog { }
        [System.Runtime.InteropServices.ComImport, System.Runtime.InteropServices.Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), System.Runtime.InteropServices.InterfaceType(System.Runtime.InteropServices.ComInterfaceType.InterfaceIsIUnknown)]
        private interface IFileDialog
        {
            [System.Runtime.InteropServices.PreserveSig] int Show(IntPtr owner);
            void SetFileTypes(uint count, IntPtr filters);
            void SetFileTypeIndex(uint index);
            void GetFileTypeIndex(out uint index);
            void Advise(IntPtr events, out uint cookie);
            void Unadvise(uint cookie);
            void SetOptions(uint options);
            void GetOptions(out uint options);
            void SetDefaultFolder(IShellItem folder);
            void SetFolder(IShellItem folder);
            void GetFolder(out IShellItem folder);
            void GetCurrentSelection(out IShellItem item);
            void SetFileName([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] string filename);
            void GetFileName([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] out string filename);
            void SetTitle([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] string title);
            void SetOkButtonLabel([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] string label);
            void SetFileNameLabel([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] string label);
            void GetResult(out IShellItem result);
            void AddPlace(IShellItem item, int position);
            void SetDefaultExtension([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] string extension);
            void Close(int result);
            void SetClientGuid(ref Guid guid);
            void ClearClientData();
            void SetFilter(IntPtr filter);
        }
        [System.Runtime.InteropServices.ComImport, System.Runtime.InteropServices.Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), System.Runtime.InteropServices.InterfaceType(System.Runtime.InteropServices.ComInterfaceType.InterfaceIsIUnknown)]
        private interface IShellItem
        {
            void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
            void GetParent(out IShellItem parent);
            void GetDisplayName(uint name, [System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] out string result);
            void GetAttributes(uint mask, out uint attributes);
            void Compare(IShellItem other, uint hint, out int order);
        }
        [System.Runtime.InteropServices.DllImport("shell32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, PreserveSig = false)]
        private static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);
        internal static string Pick(IntPtr owner, string initial)
        {
            IFileDialog dialog = (IFileDialog)new FileOpenDialog();
            try
            {
                dialog.SetOptions(0x20 | 0x40 | 0x800 | 0x02000000);
                dialog.SetTitle("选择 " + Common.Product + " 安装文件夹");
                dialog.SetOkButtonLabel("选择文件夹");
                if (Directory.Exists(initial))
                {
                    Guid iid = new Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE");
                    IShellItem initialItem;
                    SHCreateItemFromParsingName(initial, IntPtr.Zero, ref iid, out initialItem);
                    try { dialog.SetFolder(initialItem); } finally { System.Runtime.InteropServices.Marshal.FinalReleaseComObject(initialItem); }
                }
                int result = dialog.Show(owner);
                if (result == unchecked((int)0x800704C7)) return null;
                System.Runtime.InteropServices.Marshal.ThrowExceptionForHR(result);
                IShellItem selected; dialog.GetResult(out selected);
                try { string path; selected.GetDisplayName(0x80058000, out path); return path; }
                finally { System.Runtime.InteropServices.Marshal.FinalReleaseComObject(selected); }
            }
            finally { System.Runtime.InteropServices.Marshal.FinalReleaseComObject(dialog); }
        }
    }
#else
    internal static class Uninstaller
    {
        // 卸载按清单生成清理计划，交由助手等待当前进程退出后删除程序文件。
        internal static int Run(string[] args)
        {
            string directory = Path.GetDirectoryName(Common.Self);
            string testRoot = Common.Argument(args, "/test-root");
            if (Common.Has(args, "/test-integrations")) Common.UseTestIntegrations(testRoot);
            if (Common.Has(args, "/refresh-registration")) { Common.Register(directory, true); return 0; }
            Common.ValidateTarget(directory, testRoot);
            Common.EnsureStopped(directory);
            string title = "卸载 " + Common.Product;
            if (!Common.Has(args, "/silent") && MessageBox.Show(title + "？账号、赛事配置与上传素材将保留。", title, MessageBoxButton.OKCancel, MessageBoxImage.Question) != MessageBoxResult.OK) return 0;
            string manifestPath = Path.Combine(directory, Common.ManifestFile);
            if (!File.Exists(manifestPath)) throw new InvalidOperationException("安装清单不存在，为保护其他文件，已停止卸载。");
            Dictionary<string, object> manifest = Common.Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(manifestPath, Encoding.UTF8));
            object[] listed = (manifest["files"] as System.Collections.IEnumerable).Cast<object>().ToArray();
            HashSet<string> files = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (object item in listed)
            {
                string relative = Common.RelativeFile(Convert.ToString(item));
                string filename = Path.Combine(directory, relative);
                if (!Common.Within(directory, filename)) throw new InvalidDataException("卸载清单路径无效。");
                files.Add(filename);
            }
            files.Add(manifestPath);
            files.Add(Common.Self);
            string transaction = Path.Combine(Path.GetTempPath(), "fluent-uninstall-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(transaction);
            string payload = Path.Combine(transaction, "plan.json");
            string helper = Path.Combine(transaction, "uninstall.ps1");
            File.WriteAllText(payload, Common.Json.Serialize(new { directory = directory, files = files.ToArray(), pid = Process.GetCurrentProcess().Id, registry = String.IsNullOrEmpty(testRoot) || Common.Has(args, "/test-integrations"), registryPath = Common.RegistryPath, associations = Common.RegistersAssociations, classesPath = Common.ClassesPath, layoutProgId = Common.LayoutProgId, configProgId = Common.ConfigProgId, campathProgId = Common.CampathProgId, desktop = Common.DesktopShortcut, menu = Common.MenuShortcut, applicationFile = Common.ApplicationFile }), Encoding.UTF8);
            File.WriteAllText(helper, Helper, new UTF8Encoding(true));
            Process.Start(new ProcessStartInfo("powershell.exe", "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File " + Common.Quote(helper) + " -Plan " + Common.Quote(payload)) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = transaction });
            return 0;
        }
        private const string Helper = @"param([string]$Plan)
$ErrorActionPreference='Stop'
$p=Get-Content -LiteralPath $Plan -Raw -Encoding UTF8 | ConvertFrom-Json
$root=[IO.Path]::GetFullPath($p.directory).TrimEnd('\')
$prefix=$root+'\'
try { Wait-Process -Id $p.pid -Timeout 30 -ErrorAction SilentlyContinue } catch {}
if (Get-Process -Id $p.pid -ErrorAction SilentlyContinue) { exit 1 }
$directories=New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
foreach($file in $p.files) {
  $target=[IO.Path]::GetFullPath($file)
  if(-not $target.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)){throw 'Unsafe uninstall target'}
  $parent=[IO.Path]::GetDirectoryName($target)
  while($parent.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)){[void]$directories.Add($parent);$parent=[IO.Path]::GetDirectoryName($parent)}
  if(Test-Path -LiteralPath $target -PathType Leaf){Remove-Item -LiteralPath $target -Force}
}
foreach($dir in ($directories | Sort-Object Length -Descending)){if((Test-Path -LiteralPath $dir -PathType Container) -and -not (Get-ChildItem -LiteralPath $dir -Force | Select-Object -First 1)){Remove-Item -LiteralPath $dir -Force}}
if($p.registry -and $p.associations){
  $type='HKCU:\'+$p.classesPath+'\'+$p.layoutProgId
  if((Test-Path -LiteralPath $type) -and (Get-ItemProperty -LiteralPath $type).FluentStudioOwner -eq $root){
    $extension='HKCU:\'+$p.classesPath+'\.fluentlayout'
    if(Test-Path -LiteralPath $extension){
      $extensionKey=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($p.classesPath+'\.fluentlayout',$true)
      try{if($extensionKey.GetValue('') -eq $p.layoutProgId){$extensionKey.DeleteValue('',$false)}}finally{$extensionKey.Dispose()}
      $choices=$extension+'\OpenWithProgids'
      if(Test-Path -LiteralPath $choices){$writeChoices=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($p.classesPath+'\.fluentlayout\OpenWithProgids',$true);try{$writeChoices.DeleteValue([string]$p.layoutProgId,$false)}finally{$writeChoices.Dispose()};$choiceKey=Get-Item -LiteralPath $choices;if($choiceKey.ValueCount -eq 0 -and $choiceKey.SubKeyCount -eq 0){Remove-Item -LiteralPath $choices -Force}}
      $extensionKey=Get-Item -LiteralPath $extension
      if($extensionKey.ValueCount -eq 0 -and $extensionKey.SubKeyCount -eq 0){Remove-Item -LiteralPath $extension -Force}
    }
    Remove-Item -LiteralPath $type -Recurse -Force
  }
  $campathType='HKCU:\'+$p.classesPath+'\'+$p.campathProgId
  if((Test-Path -LiteralPath $campathType) -and (Get-ItemProperty -LiteralPath $campathType).FluentStudioOwner -eq $root){
    $extension='HKCU:\'+$p.classesPath+'\.fluentcampath'
    if(Test-Path -LiteralPath $extension){
      $extensionKey=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($p.classesPath+'\.fluentcampath',$true)
      try{if($extensionKey.GetValue('') -eq $p.campathProgId){$extensionKey.DeleteValue('',$false)}}finally{$extensionKey.Dispose()}
      $choices=$extension+'\OpenWithProgids'
      if(Test-Path -LiteralPath $choices){$writeChoices=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($p.classesPath+'\.fluentcampath\OpenWithProgids',$true);try{$writeChoices.DeleteValue([string]$p.campathProgId,$false)}finally{$writeChoices.Dispose()};$choiceKey=Get-Item -LiteralPath $choices;if($choiceKey.ValueCount -eq 0 -and $choiceKey.SubKeyCount -eq 0){Remove-Item -LiteralPath $choices -Force}}
      $extensionKey=Get-Item -LiteralPath $extension
      if($extensionKey.ValueCount -eq 0 -and $extensionKey.SubKeyCount -eq 0){Remove-Item -LiteralPath $extension -Force}
    }
    Remove-Item -LiteralPath $campathType -Recurse -Force
  }  $configType='HKCU:\'+$p.classesPath+'\'+$p.configProgId
  if((Test-Path -LiteralPath $configType) -and (Get-ItemProperty -LiteralPath $configType).FluentStudioOwner -eq $root){
    $extension='HKCU:\'+$p.classesPath+'\.fluentconfig'
    if(Test-Path -LiteralPath $extension){
      $extensionKey=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($p.classesPath+'\.fluentconfig',$true)
      try{if($extensionKey.GetValue('') -eq $p.configProgId){$extensionKey.DeleteValue('',$false)}}finally{$extensionKey.Dispose()}
      $choices=$extension+'\OpenWithProgids'
      if(Test-Path -LiteralPath $choices){$writeChoices=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($p.classesPath+'\.fluentconfig\OpenWithProgids',$true);try{$writeChoices.DeleteValue([string]$p.configProgId,$false)}finally{$writeChoices.Dispose()};$choiceKey=Get-Item -LiteralPath $choices;if($choiceKey.ValueCount -eq 0 -and $choiceKey.SubKeyCount -eq 0){Remove-Item -LiteralPath $choices -Force}}
      $extensionKey=Get-Item -LiteralPath $extension
      if($extensionKey.ValueCount -eq 0 -and $extensionKey.SubKeyCount -eq 0){Remove-Item -LiteralPath $extension -Force}
    }
    Remove-Item -LiteralPath $configType -Recurse -Force
  }
}
if($p.registry){
  $key='HKCU:\'+$p.registryPath
  if((Test-Path -LiteralPath $key) -and ((Get-ItemProperty -LiteralPath $key).InstallLocation -eq $root)){
    if($p.associations -and $p.classesPath.StartsWith($p.registryPath+'\')){Remove-Item -LiteralPath ($key+'\Classes') -Recurse -Force -ErrorAction SilentlyContinue}
    Remove-Item -LiteralPath $key -Force
  }
  $shell=New-Object -ComObject WScript.Shell
  foreach($link in @($p.desktop,$p.menu)){if(Test-Path -LiteralPath $link){$shortcut=$shell.CreateShortcut($link);if($shortcut.TargetPath -eq (Join-Path $root $p.applicationFile)){Remove-Item -LiteralPath $link -Force}}}
}
if((Test-Path -LiteralPath $root -PathType Container) -and -not (Get-ChildItem -LiteralPath $root -Force | Select-Object -First 1)){Remove-Item -LiteralPath $root -Force}
Remove-Item -LiteralPath $Plan -Force
Remove-Item -LiteralPath $PSCommandPath -Force
$task=[IO.Path]::GetDirectoryName($Plan)
if(-not (Get-ChildItem -LiteralPath $task -Force | Select-Object -First 1)){Remove-Item -LiteralPath $task -Force}
";
    }
#endif
}
