using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

namespace FluentStudioInstaller
{
    // The entry point deliberately has no WPF types: catch assembly-loader failures outside the UI method.
    internal static class Bootstrap
    {
        [STAThread]
        public static int Main(string[] args)
        {
            try
            {
                StartupReport.Initialize(args);
                AppDomain.CurrentDomain.UnhandledException += delegate(object sender, UnhandledExceptionEventArgs eventArgs)
                {
                    StartupReport.Fail(eventArgs.ExceptionObject as Exception ?? new Exception("Unhandled non-CLS exception"), args, "unhandled-domain");
                };
                EnsurePlatform();
                if (StartupReport.IsIsolatedTest(args) && Environment.GetEnvironmentVariable("FLUENT_INSTALLER_TEST_FAIL_STARTUP") == "loader")
                    Assembly.Load("FluentStudioInstaller.MissingDependencyFixture");
                int code = Run(args);
                StartupReport.Write("process-exit", "code=" + code);
                return code;
            }
            catch (Exception error) { return StartupReport.Fail(error, args, "bootstrap-error"); }
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static int Run(string[] args) { return Program.Run(args); }

        private static void EnsurePlatform()
        {
            if (Environment.OSVersion.Platform != PlatformID.Win32NT || Environment.OSVersion.Version.Major < 10 || !Environment.Is64BitOperatingSystem)
                throw new PlatformNotSupportedException("Fluent Studio 需要 64 位 Windows 10 或 Windows 11。");
            object release;
            using (RegistryKey key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full"))
                release = key == null ? null : key.GetValue("Release");
            StartupReport.Write("platform", "framework-release=" + Convert.ToString(release));
            if (release == null || Convert.ToInt32(release) < 528040)
                throw new PlatformNotSupportedException("安装界面需要 .NET Framework 4.8。请通过 Windows 更新修复或安装 .NET Framework 4.8 后重试。");
        }
    }

    internal static class StartupReport
    {
        private static readonly object Gate = new object();
        internal static string LogPath;
        private static bool reported;
        internal static string Argument(string[] args, string flag)
        {
            for (int i = 0; i < args.Length; i++)
            {
                if (String.Equals(args[i], flag, StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) return args[i + 1];
                if (args[i].StartsWith(flag + "=", StringComparison.OrdinalIgnoreCase)) return args[i].Substring(flag.Length + 1);
            }
            return null;
        }
        internal static bool Has(string[] args, string flag)
        {
            foreach (string value in args) if (String.Equals(value, flag, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }
        internal static bool IsIsolatedTest(string[] args)
        {
            if (!Has(args, "/silent")) return false;
            try
            {
                string root = Argument(args, "/test-root");
                return !String.IsNullOrEmpty(root) && Directory.Exists(root) && Path.GetFullPath(root).StartsWith(Path.GetFullPath(Path.GetTempPath()).TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase);
            }
            catch { return false; }
        }
        private static void TryOpen(string filename)
        {
            if (LogPath != null || String.IsNullOrEmpty(filename)) return;
            try
            {
                string full = Path.GetFullPath(filename);
                Directory.CreateDirectory(Path.GetDirectoryName(full));
                File.WriteAllText(full, "Fluent Studio installer diagnostics\r\n", new UTF8Encoding(false));
                LogPath = full;
            }
            catch { }
        }
        internal static void Initialize(string[] args)
        {
            string filename = "setup-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmss-fff") + "-" + Process.GetCurrentProcess().Id + ".log";
            TryOpen(Argument(args, "/log"));
            if (IsIsolatedTest(args)) TryOpen(Path.Combine(Argument(args, "/test-root"), filename));
            try { TryOpen(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FluentStudio", "InstallerLogs", filename)); } catch { }
            try { if (LogPath == null) TryOpen(Path.Combine(Path.GetTempPath(), "FluentStudioInstallerLogs", filename)); } catch { }
            Write("bootstrap-start", "version=" + Assembly.GetExecutingAssembly().GetName().Version + "; target=.NETFramework,Version=v4.8; runtime=" + Environment.Version + "; os=" + Environment.OSVersion + "; os64=" + Environment.Is64BitOperatingSystem + "; process64=" + Environment.Is64BitProcess);
            try
            {
                using (RegistryKey key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
                    if (key != null) Write("windows", "build=" + Convert.ToString(key.GetValue("CurrentBuildNumber")) + "." + Convert.ToString(key.GetValue("UBR")) + "; display-version=" + Convert.ToString(key.GetValue("DisplayVersion")));
            }
            catch { }
        }
        internal static void Write(string stage, string detail)
        {
            lock (Gate)
            {
                try { if (LogPath != null) File.AppendAllText(LogPath, DateTime.UtcNow.ToString("o") + " [" + stage + "] " + detail + "\r\n", new UTF8Encoding(false)); }
                catch { }
            }
        }
        internal static int Fail(Exception error, string[] args, string stage)
        {
            Write(stage, error.ToString());
            if (!reported && !Has(args, "/silent"))
            {
                reported = true;
                string detail = "安装程序遇到错误，已停止。\r\n\r\n" + error.Message;
                if (LogPath != null) detail += "\r\n\r\n诊断日志：\r\n" + LogPath;
                try { NativeMessageBox(IntPtr.Zero, detail, Common.Product + " 安装诊断", 0x10 | 0x10000); } catch { }
            }
            return 1;
        }
        [DllImport("user32.dll", EntryPoint = "MessageBoxW", CharSet = CharSet.Unicode)]
        private static extern int NativeMessageBox(IntPtr owner, string text, string caption, uint type);
    }
}
