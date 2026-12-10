using Microsoft.Win32;
using System.ComponentModel;
using System.Diagnostics;
using System.Net.WebSockets;
using System.Runtime.Versioning;
using System.Security;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Channels;

static class ObsStartup
{
    public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(42);
    const string EnableInObs = "请在 OBS 的「工具 → WebSocket 服务器设置」中启用 WebSocket 服务器，然后重试。";
    static readonly string[] ProcessNames = ["obs64", "obs32", "obs"];

    // 仅在允许自动启动且当前会话没有 OBS 时尝试启动，随后轮询到 WebSocket 能应答版本查询。
    public static async Task<(Obs Client, JsonNode Version)> Connect(bool launch, Action<string, JsonNode> onEvent, CancellationToken token)
    {
        var appData = Environment.GetEnvironmentVariable("APPDATA") ?? Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        var configPath = Path.Combine(appData, "obs-studio", "plugin_config", "obs-websocket", "config.json");
        using var current = Process.GetCurrentProcess();
        var sessionId = OperatingSystem.IsWindows() ? current.SessionId : -1;
        var message = "等待 OBS 就绪超时。请检查 OBS 是否有启动提示需要确认，再重试。";
        Process? started = null;
        try
        {
            while (!token.IsCancellationRequested)
            {
                if (launch && OperatingSystem.IsWindows() && !IsRunning(sessionId))
                {
                    if (started is { HasExited: true })
                        throw new InvalidOperationException($"OBS 在连接前已退出（代码 {started.ExitCode}）。请尝试手动打开 OBS，检查启动提示。");
                    if (started == null) started = Launch(configPath, sessionId);
                }

                try
                {
                    var settings = await ReadSettings(configPath, token);
                    if (settings?["server_enabled"]?.GetValue<bool>() == false || settings == null)
                    {
                        message = EnableInObs;
                        if (!launch) throw new InvalidOperationException(message);
                    }
                    else
                    {
                        message = "等待 OBS 就绪超时。请检查 OBS 是否有启动提示需要确认，再重试。";
                        var port = settings["server_port"]?.GetValue<int>() ?? 4455;
                        if (port is < 1 or > 65535) throw new InvalidOperationException("OBS WebSocket 的端口配置无效。");
                        var password = settings["server_password"]?.GetValue<string>() ?? "";
                        var ready = await TryConnect(port, password, onEvent, token);
                        if (ready.HasValue) return ready.Value;
                    }
                }
                catch (IOException) { } // OBS can replace its settings during startup.
                catch (JsonException) { message = "无法读取 OBS WebSocket 设置。请在 OBS 中保存一次 WebSocket 服务器设置，再重试。"; }
                await Task.Delay(300, token);
            }
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
        finally { started?.Dispose(); }
        throw new InvalidOperationException(message);
    }

    static async Task<(Obs, JsonNode)?> TryConnect(int port, string password, Action<string, JsonNode> onEvent, CancellationToken token)
    {
        using var attempt = CancellationTokenSource.CreateLinkedTokenSource(token);
        attempt.CancelAfter(TimeSpan.FromSeconds(2));
        Obs? client = null;
        try
        {
            client = await Obs.Connect(port, password, attempt.Token);
            var version = await client.Call("GetVersion", null, attempt.Token);
            client.Subscribe(onEvent);
            var ready = client;
            client = null;
            return (ready, version);
        }
        catch (Exception issue) when (issue is WebSocketException or ObsDisconnected or ChannelClosedException
            or ObsFailure { Code: 207 } or OperationCanceledException)
        {
            // Retry refused connections, stalled handshakes/requests, and OBS's NotReady response.
            return null;
        }
        finally { if (client != null) await client.DisposeAsync(); }
    }

    static async Task<JsonObject?> ReadSettings(string path, CancellationToken token)
    {
        try { return JsonNode.Parse(await File.ReadAllTextAsync(path, token)) as JsonObject; }
        catch (Exception issue) when (issue is FileNotFoundException or DirectoryNotFoundException) { return null; }
    }

    // 同一 Windows 会话的启动请求共用互斥锁，避免并发改写配置或打开两个 OBS 实例。
    [SupportedOSPlatform("windows")]
    static Process? Launch(string configPath, int sessionId)
    {
        using var mutex = new Mutex(false, @"Local\FluentStudio.ObsStartup");
        try { if (!mutex.WaitOne(0)) return null; }
        catch (AbandonedMutexException) { } // The previous launcher exited; we now own the lock.
        try
        {
            if (IsRunning(sessionId)) return null;
            var executable = FindExecutable() ?? throw new InvalidOperationException("未找到 OBS Studio。请安装 OBS，或手动启动自定义目录中的 OBS。");
            var directory = Path.GetDirectoryName(executable)!;
            var root = Path.GetFullPath(Path.Combine(directory, "..", ".."));
            if (new[] { "portable_mode", "obs_portable_mode", "portable_mode.txt", "obs_portable_mode.txt" }
                .Any(marker => File.Exists(Path.Combine(root, marker))))
                throw new InvalidOperationException("请手动启动便携版 OBS，并在 OBS 中启用 WebSocket 服务器。");

            ConfigureWebSocket(configPath, sessionId);
            if (IsRunning(sessionId)) return null;
            // Launch a desktop window without attaching OBS to the worker's JSON pipes.
            var start = new ProcessStartInfo(executable) { WorkingDirectory = directory, UseShellExecute = true };
            // Missing scene assets should not block automated startup behind a modal dialog.
            start.ArgumentList.Add("--disable-missing-files-check");
            const string ndiVariable = "NDI_RUNTIME_DIR_V6";
            var runtime = Environment.GetEnvironmentVariable(ndiVariable, EnvironmentVariableTarget.User)
                ?? Environment.GetEnvironmentVariable(ndiVariable, EnvironmentVariableTarget.Machine);
            if (!string.IsNullOrWhiteSpace(runtime)) Environment.SetEnvironmentVariable(ndiVariable, runtime);
            return Process.Start(start) ?? throw new InvalidOperationException("Windows 没有启动 OBS。请尝试手动打开 OBS。");
        }
        catch (Win32Exception issue)
        {
            throw new InvalidOperationException("Windows 无法启动 OBS。请检查 OBS 是否可以手动打开。" + issue.Message, issue);
        }
        catch (JsonException issue)
        {
            throw new InvalidOperationException("无法读取 OBS WebSocket 设置。请手动打开 OBS 并保存一次 WebSocket 服务器设置。", issue);
        }
        finally { mutex.ReleaseMutex(); }
    }

    // 仅为未就绪的配置补齐服务器设置，先备份原文件，写回前再次确认 OBS 尚未启动。
    [SupportedOSPlatform("windows")]
    static void ConfigureWebSocket(string path, int sessionId)
    {
        var existed = File.Exists(path);
        var settings = existed ? JsonNode.Parse(File.ReadAllText(path))?.AsObject() ?? new JsonObject() : new JsonObject();
        var enabled = settings["server_enabled"]?.GetValue<bool>() == true;
        var auth = !enabled || settings["auth_required"]?.GetValue<bool>() != false;
        var needsPassword = auth && string.IsNullOrEmpty(settings["server_password"]?.GetValue<string>());
        if (enabled && !needsPassword) return;

        if (existed) File.Copy(path, path + ".before-fluent-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        settings["server_enabled"] = true;
        settings["server_port"] ??= 4455;
        settings["auth_required"] = auth;
        if (needsPassword) settings["server_password"] = Convert.ToHexString(RandomNumberGenerator.GetBytes(18));
        var staged = path + ".fluent-" + Guid.NewGuid().ToString("N");
        try
        {
            File.WriteAllText(staged, settings.ToJsonString());
            if (!IsRunning(sessionId)) File.Move(staged, path, true);
        }
        finally { File.Delete(staged); }
    }

    [SupportedOSPlatform("windows")]
    static bool IsRunning(int sessionId)
    {
        foreach (var name in ProcessNames)
        {
            var processes = Process.GetProcessesByName(name);
            try
            {
                foreach (var process in processes)
                {
                    try { if (!process.HasExited && process.SessionId == sessionId) return true; }
                    catch (InvalidOperationException) { } // Exited between enumeration and inspection.
                    catch (Win32Exception)
                    {
                        // Treat an inaccessible (e.g. elevated) instance as running unless we can place it in another session.
                        try { if (process.SessionId == sessionId) return true; }
                        catch (Win32Exception) { return true; }
                        catch (InvalidOperationException) { }
                    }
                }
            }
            finally { foreach (var process in processes) process.Dispose(); }
        }
        return false;
    }

    [SupportedOSPlatform("windows")]
    static string? FindExecutable()
    {
        var roots = new List<string>();
        foreach (var hive in new[] { RegistryHive.LocalMachine, RegistryHive.CurrentUser })
        foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
        {
            try
            {
                using var baseKey = RegistryKey.OpenBaseKey(hive, view);
                using var key = baseKey.OpenSubKey(@"SOFTWARE\OBS Studio");
                if (key?.GetValue(null) is string root && Path.IsPathFullyQualified(root)) roots.Add(root);
            }
            catch (Exception issue) when (issue is SecurityException or UnauthorizedAccessException or IOException) { }
        }
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        roots.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "obs-studio"));
        roots.Add(Path.Combine(local, "obs-studio"));
        roots.Add(Path.Combine(local, "Programs", "obs-studio"));
        return roots.Select(root => Path.Combine(root, "bin", "64bit", "obs64.exe")).FirstOrDefault(File.Exists);
    }
}
