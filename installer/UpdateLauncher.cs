using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

// A GUI-subsystem process without a window or UI. Console PowerShell cannot be
// launched with DETACHED_PROCESS by Electron on supported Windows builds.
internal static class UpdateLauncher
{
    private static readonly object LogLock = new object();
    private static string Quote(string value) { return "\"" + value.Replace("\"", "\\\"") + "\""; }
    // 转存更新助手的 stdout 和 stderr，并把退出码原样传给调用方，便于定位安装失败。
    [STAThread]
    private static int Main(string[] args)
    {
        string directory = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
        if (args.Length != 0 || !Regex.IsMatch(Path.GetFileName(directory), "^\\.fluent-update-[a-f0-9]{32}$")) return 2;
        string log = Path.Combine(directory, "helper-host.log");
        try
        {
            string script = Path.Combine(directory, "helper.ps1"), plan = Path.Combine(directory, "plan.json");
            if (!File.Exists(script) || !File.Exists(plan)) throw new IOException("Prepared helper files are missing.");
            string powershell = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), @"WindowsPowerShell\v1.0\powershell.exe");
            using (StreamWriter writer = new StreamWriter(log, true, new UTF8Encoding(false)))
            using (Process process = new Process())
            {
                writer.AutoFlush = true;
                writer.WriteLine("Native GUI update host starting PowerShell; host PID=" + Process.GetCurrentProcess().Id);
                process.StartInfo = new ProcessStartInfo(powershell, "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File " + Quote(script) + " -PlanPath " + Quote(plan))
                {
                    WorkingDirectory = directory,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (e.Data != null) lock (LogLock) writer.WriteLine(e.Data); };
                process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (e.Data != null) lock (LogLock) writer.WriteLine(e.Data); };
                process.Start();
                process.StandardInput.Close();
                process.BeginOutputReadLine(); process.BeginErrorReadLine();
                process.WaitForExit();
                writer.WriteLine("PowerShell exited with code " + process.ExitCode);
                return process.ExitCode;
            }
        }
        catch (Exception error)
        {
            try { File.AppendAllText(log, error.ToString() + Environment.NewLine, new UTF8Encoding(false)); } catch { }
            return 1;
        }
    }
}
