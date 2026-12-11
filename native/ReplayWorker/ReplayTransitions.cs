using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

static class ReplayTransitions
{
    public const string EnterName = "Fluent Replay · Stinger";
    public const string ReturnName = "Fluent Replay · Flash";
    public const int ReturnMs = 350;
    public const int EnterMs = 1600;

    static string? CollectionFile(string obs)
    {
        var scenes = Path.Combine(obs, "basic", "scenes");
        foreach (var filename in new[] { "user.ini", "global.ini" })
        {
            var ini = Path.Combine(obs, filename);
            if (!File.Exists(ini)) continue;
            var section = "";
            foreach (var line in File.ReadLines(ini))
            {
                var value = line.Trim();
                if (value.StartsWith('[')) section = value;
                if (section != "[Basic]" || !value.StartsWith("SceneCollectionFile=", StringComparison.OrdinalIgnoreCase)) continue;
                value = value[(value.IndexOf('=') + 1)..].Trim();
                if (string.IsNullOrEmpty(value) || Path.GetFileName(value) != value) return null;
                var file = Path.Combine(scenes, value.EndsWith(".json", StringComparison.OrdinalIgnoreCase) ? value : value + ".json");
                return File.Exists(file) ? file : null;
            }
        }
        if (!Directory.Exists(scenes)) return null;
        var files = Directory.GetFiles(scenes, "*.json");
        return files.Length == 1 ? files[0] : null;
    }

    static bool ObsRunning()
    {
        using var current = Process.GetCurrentProcess();
        foreach (var name in new[] { "obs64", "obs32", "obs" })
        {
            var processes = Process.GetProcessesByName(name);
            try { if (processes.Any(process => process.SessionId == current.SessionId)) return true; }
            finally { foreach (var process in processes) process.Dispose(); }
        }
        return false;
    }

    // OBS 只在载入场景集合时创建自定义转场。关闭 OBS 后才写入，并保留原配置备份。
    public static void Install(string video)
    {
        if (!Path.IsPathFullyQualified(video) || !File.Exists(video))
            throw new InvalidOperationException("找不到 Fluent Replay 转场视频。");
        var appData = Environment.GetEnvironmentVariable("APPDATA") ?? Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        var obs = Path.Combine(appData, "obs-studio");
        var file = CollectionFile(obs) ?? throw new InvalidOperationException("请先在 OBS 保存一套场景集合，再关闭 OBS 并重新配置回放。");
        if (JsonNode.Parse(File.ReadAllText(file)) is not JsonObject root)
            throw new InvalidOperationException("无法读取 OBS 场景集合。");
        var transitions = root["transitions"] as JsonArray ?? new JsonArray();
        var enter = JsonSerializer.SerializeToNode(new { name = EnterName, id = "obs_stinger_transition",
            settings = new { path = video.Replace('\\', '/'), transition_point = 750, preload = true } });
        var back = JsonSerializer.SerializeToNode(new { name = ReturnName, id = "fade_to_color_transition",
            settings = new { color = 4291940817L, switch_point = 23 } });
        JsonNode? Find(string name) => transitions.FirstOrDefault(item => item?["name"]?.GetValue<string>() == name);
        var oldEnter = Find(EnterName);
        var oldBack = Find(ReturnName);
        // OBS 在重新保存时可能补上默认值，用必需字段判断是否还要改动。
        static bool Contains(JsonNode? actual, JsonNode? required) =>
            required is JsonObject o && actual is JsonObject a
                ? o.All(kv => Contains(a[kv.Key], kv.Value))
                : JsonNode.DeepEquals(actual, required);
        if (Contains(oldEnter, enter) && Contains(oldBack, back)) return;
        if (ObsRunning()) throw new InvalidOperationException("请先关闭主机 OBS，再点一次「配置主机 OBS」。Fluent Studio 会写入两套转场并重新打开 OBS。");
        if (oldEnter != null) transitions.Remove(oldEnter);
        if (oldBack != null) transitions.Remove(oldBack);
        transitions.Add(enter); transitions.Add(back);
        if (root["transitions"] == null) root["transitions"] = transitions;
        var pending = file + ".fluent-" + Guid.NewGuid().ToString("N");
        try
        {
            File.WriteAllText(pending, root.ToJsonString(new JsonSerializerOptions { WriteIndented = true }), new UTF8Encoding(false));
            if (ObsRunning()) throw new InvalidOperationException("OBS 已重新打开，请关闭后再试。");
            File.Replace(pending, file, file + ".fluent-replay.bak");
        }
        finally { if (File.Exists(pending)) File.Delete(pending); }
    }
}
