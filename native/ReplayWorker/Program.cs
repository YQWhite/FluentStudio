using System.Diagnostics;
using System.Globalization;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Channels;

const string Live = "Fluent Replay · Capture";
const string Replay = "Fluent Replay · Playback";
const string Receive = "Fluent Replay · NDI";
const string Media = "Fluent · Replay Clip";
const string Transport = "Fluent · Replay Player";
const string Camera = "Fluent · CS2 Capture";
const string Hud = "Fluent · Replay HUD";
const string Ndi = "Fluent · Replay Receiver";
const int ReplayWidth = 1280, ReplayHeight = 720;
Console.InputEncoding = Encoding.UTF8;
Console.OutputEncoding = new UTF8Encoding(false);
var gate = new object();
// OBS 事件和命令响应共用标准输出，按行加锁写入以保持 JSON 消息完整。
void Write(object value) { lock (gate) Console.WriteLine(JsonSerializer.Serialize(value)); }
void Event(string kind, object? data = null) => Write(new { @event = kind, data });
var clips = new Dictionary<string, string>();
Obs? obs = null;
string? playing = null, returnScene = null;
string? replayNdiName = null, ndiOutputSource = null;
var transportConfigured = false;

while (await Console.In.ReadLineAsync() is { } line)
{
    string id = "";
    try
    {
        var cmd = JsonNode.Parse(line)!;
        id = cmd["id"]!.GetValue<string>();
        var action = cmd["action"]!.GetValue<string>();
        var input = cmd["data"] ?? new JsonObject();
        using var timeout = new CancellationTokenSource(action == "connect" ? ObsStartup.Timeout : TimeSpan.FromSeconds(18));
        var token = timeout.Token;
        object? output = null;
        if (action == "connect")
        {
            if (obs != null) await obs.DisposeAsync();
            obs = null;
            void ObsEvent(string name, JsonNode data)
            {
                if (name == "MediaInputPlaybackEnded" && data["inputName"]?.GetValue<string>() == Media)
                    Event("ended");
                if (name == "closed") Event("disconnected");
            }
            (obs, output) = await ObsStartup.Connect(input["launch"]?.GetValue<bool>() == true, ObsEvent, token);
        }
        else if (action == "spectate")
        {
            var slot = input["slot"]!.GetValue<int>();
            output = GameKeys.Select(slot);
        }
        else if (action == "install-transitions")
        {
            ReplayTransitions.Install(input["file"]!.GetValue<string>());
        }
        else
        {
            var client = obs ?? throw new InvalidOperationException("请先连接本机 OBS");
            Task<JsonNode> Call(string name, object? data = null) => client.Call(name, data, token);
            async Task<bool> SwitchWithTransition(string scene, string name, int duration, bool enabled)
            {
                if (!enabled)
                {
                    await Call("SetCurrentProgramScene", new { sceneName = scene });
                    return false;
                }
                var prior = await Call("GetSceneSceneTransitionOverride", new { sceneName = scene });
                await Call("SetSceneSceneTransitionOverride", new { sceneName = scene, transitionName = name, transitionDuration = duration });
                using var wait = CancellationTokenSource.CreateLinkedTokenSource(token);
                wait.CancelAfter(duration + 450);
                // Stinger 的 Ended 只是切点，VideoEnded 才代表视频完全播完。
                var ended = client.NextEvent("SceneTransitionVideoEnded", wait.Token,
                    data => data["transitionName"]?.GetValue<string>() == name);
                try
                {
                    await Call("SetCurrentProgramScene", new { sceneName = scene });
                    try { await ended; }
                    catch (OperationCanceledException) when (!token.IsCancellationRequested) {}
                    if (SceneName(await Call("GetCurrentProgramScene")) != scene)
                        throw new InvalidOperationException("OBS 未完成场景切换，已保留回放画面，请重试。");
                }
                finally
                {
                    wait.Cancel();
                    try { await ended; } catch (OperationCanceledException) {}
                    await Call("SetSceneSceneTransitionOverride", new { sceneName = scene,
                        transitionName = prior["transitionName"]?.GetValue<string>(),
                        transitionDuration = prior["transitionDuration"]?.GetValue<int>() is >= 50 and var old ? old : (int?)null });
                }
                return true;
            }
            async Task<bool?> BufferActive()
            {
                try { return (await Call("GetReplayBufferStatus"))["outputActive"]!.GetValue<bool>(); }
                catch (ObsFailure issue) when (issue.Code == 604 && issue.Message.Contains("Replay buffer is not available"))
                {
                    // OBS returns 604, not outputActive=false, when this profile has no replay output.
                    return null;
                }
            }
            async Task<string?> ProfileValue(string category, string key)
            {
                var settings = await Call("GetProfileParameter", new { parameterCategory = category, parameterName = key });
                return (settings["parameterValue"] ?? settings["defaultParameterValue"])?.GetValue<string>();
            }
            async Task EnsureAudioOutput(string name)
            {
                if ((await Call("GetInputMute", new { inputName = name }))["inputMuted"]?.GetValue<bool>() == true)
                    await Call("SetInputMute", new { inputName = name, inputMuted = false });
                var monitor = await Call("GetInputAudioMonitorType", new { inputName = name });
                if (monitor["monitorType"]?.GetValue<string>() == "OBS_MONITORING_TYPE_MONITOR_ONLY")
                    await Call("SetInputAudioMonitorType", new { inputName = name, monitorType = "OBS_MONITORING_TYPE_NONE" });
            }
            // 根据 OBS 输出模式和录像格式确定录制音轨，只补齐游戏源缺少的音轨。
            async Task RouteGameAudioToRecording(bool advanced, string category, string? quality)
            {
                var flv = string.Equals(await ProfileValue(category, "RecFormat2"), "flv", StringComparison.OrdinalIgnoreCase);
                static int ReadInt(string? value, int fallback) =>
                    int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var number) ? number : fallback;
                var tracks = 1;
                if (advanced && flv)
                {
                    var track = ReadInt(await ProfileValue(category, "FLVTrack"), 1);
                    tracks = 1 << (Math.Clamp(track, 1, 6) - 1);
                }
                else if (advanced || (!flv && !string.Equals(quality, "Stream", StringComparison.OrdinalIgnoreCase)))
                {
                    tracks = ReadInt(await ProfileValue(category, "RecTracks"), 1) & 0x3f;
                    if (tracks == 0)
                    {
                        if (advanced)
                            tracks = Math.Clamp(ReadInt(await ProfileValue(category, "TrackIndex"), 1), 1, 6);
                        else
                        {
                            await Call("SetProfileParameter", new { parameterCategory = category, parameterName = "RecTracks", parameterValue = "1" });
                            tracks = 1;
                        }
                    }
                }

                var sourceTracks = (await Call("GetInputAudioTracks", new { inputName = Camera }))["inputAudioTracks"];
                var missing = new Dictionary<string, bool>();
                for (var index = 0; index < 6; index++)
                {
                    var key = (index + 1).ToString(CultureInfo.InvariantCulture);
                    if ((tracks & (1 << index)) != 0 && sourceTracks?[key]?.GetValue<bool>() != true)
                        missing[key] = true;
                }
                if (missing.Count > 0)
                    await Call("SetInputAudioTracks", new { inputName = Camera, inputAudioTracks = missing });
            }
            async Task StartBuffer()
            {
                try { await Call("StartReplayBuffer"); }
                catch (ObsFailure issue) when (issue.Code == 500) { } // The operator started it concurrently.
                for (int attempt = 0; attempt < 24; attempt++)
                {
                    if (await BufferActive() == true) return;
                    await Task.Delay(200, token);
                }
                throw new InvalidOperationException("OBS 没有启动回放缓冲。请检查 OBS 的录像编码器和保存目录，再重试。");
            }
            async Task Scene(string name)
            {
                var existing = (await Call("GetSceneList"))["scenes"]!.AsArray();
                if (!existing.Any(item => item?["sceneName"]?.GetValue<string>() == name))
                    await Call("CreateScene", new { sceneName = name });
            }
            // OBS 输入源可跨场景复用。同名同类型时补建场景项并合并设置，同名异类时报告冲突。
            async Task Input(string scene, string name, string kind, object data)
            {
                var existing = (await Call("GetInputList"))["inputs"]!.AsArray()
                    .FirstOrDefault(item => item?["inputName"]?.GetValue<string>() == name);
                if (existing == null)
                    await Call("CreateInput", new { sceneName = scene, inputName = name, inputKind = kind, inputSettings = data, sceneItemEnabled = true });
                else
                {
                    if (existing["unversionedInputKind"]?.GetValue<string>() != kind && existing["inputKind"]?.GetValue<string>() != kind)
                        throw new InvalidOperationException("OBS 里已有同名但类型不同的输入源：" + name);
                    var inScene = (await Call("GetSceneItemList", new { sceneName = scene }))["sceneItems"]!.AsArray();
                    if (!inScene.Any(item => item?["sourceName"]?.GetValue<string>() == name))
                        await Call("CreateSceneItem", new { sceneName = scene, sourceName = name, sceneItemEnabled = true });
                    await Call("SetInputSettings", new { inputName = name, inputSettings = data, overlay = true });
                }
            }
            async Task Fit(string scene, string source, JsonNode video)
            {
                var item = await Call("GetSceneItemId", new { sceneName = scene, sourceName = source });
                await Call("SetSceneItemTransform", new { sceneName = scene, sceneItemId = item["sceneItemId"]!.GetValue<int>(),
                    sceneItemTransform = new { positionX = 0, positionY = 0, alignment = 5, boundsAlignment = 0,
                        boundsType = "OBS_BOUNDS_SCALE_INNER", boundsWidth = video["baseWidth"]!.GetValue<int>(), boundsHeight = video["baseHeight"]!.GetValue<int>() } });
            }
            async Task EnableItem(string scene, string source, bool enabled)
            {
                var item = await Call("GetSceneItemId", new { sceneName = scene, sourceName = source });
                await Call("SetSceneItemEnabled", new { sceneName = scene, sceneItemId = item["sceneItemId"]!.GetValue<int>(),
                    sceneItemEnabled = enabled });
            }
            // 在浏览器播放器和媒体源间切换时先撤掉旧源的 NDI 滤镜，避免两路同时使用同一个输出名称。
            async Task RouteReplayOutput(string source)
            {
                const string filterName = "Fluent · NDI Send";
                var filterSettings = new { ndi_filter_ndiname = replayNdiName };
                if (transportConfigured)
                {
                    var other = source == Media ? Transport : Media;
                    var previous = (await Call("GetSourceFilterList", new { sourceName = other }))["filters"]!.AsArray();
                    if (previous.Any(item => item?["filterName"]?.GetValue<string>() == filterName))
                        await Call("RemoveSourceFilter", new { sourceName = other, filterName });
                    await EnableItem(Replay, other, false);
                    await EnableItem(Replay, source, true);
                }
                var filters = (await Call("GetSourceFilterList", new { sourceName = source }))["filters"]!.AsArray();
                if (filters.Any(item => item?["filterName"]?.GetValue<string>() == filterName))
                    await Call("SetSourceFilterSettings", new { sourceName = source, filterName, filterSettings, overlay = true });
                else
                    await Call("CreateSourceFilter", new { sourceName = source, filterName, filterKind = "ndi_filter", filterSettings });
                ndiOutputSource = source;
            }
            switch (action)
            {
                case "setup-main":
                {
                    var ndiName = input["ndiName"]!.GetValue<string>();
                    var kinds = (await Call("GetInputKindList", new { unversioned = true }))["inputKinds"]!.AsArray();
                    if (!kinds.Any(kind => kind?.GetValue<string>() == "ndi_source"))
                        throw new InvalidOperationException("主机 OBS 未加载 DistroAV 的 NDI 输入源。请检查回放组件，安装后重新打开 OBS。");
                    await Scene(Receive);
                    // Connect before the replay scene goes on air so short clips keep their opening audio.
                    await Input(Receive, Ndi, "ndi_source", new { ndi_source_name = ndiName, ndi_audio = true, ndi_behavior = 0, ndi_bw_mode = 1, latency = 2, ndi_framesync = false });
                    await EnsureAudioOutput(Ndi);
                    await Fit(Receive, Ndi, await Call("GetVideoSettings"));
                    break;
                }
                case "setup-replay":
                {
                    var kinds = (await Call("GetSourceFilterKindList"))["sourceFilterKinds"]!.AsArray();
                    if (!kinds.Any(kind => kind?.GetValue<string>() == "ndi_filter"))
                        throw new InvalidOperationException("副机 OBS 未加载 DistroAV 的 NDI 输出滤镜。请检查回放组件，安装后重新打开 OBS。");
                    var video = await Call("GetVideoSettings");
                    await Scene(Live);
                    await Scene(Replay);
                    await Input(Live, Camera, "game_capture", new { capture_mode = "window", window = "Counter-Strike 2:SDL_app:cs2.exe", priority = 2, capture_audio = true });
                    try
                    {
                        var targets = (await Call("GetInputPropertiesListPropertyItems", new { inputName = Camera, propertyName = "window" }))["propertyItems"]!.AsArray();
                        var actual = targets.Select(item => item?["itemValue"]?.GetValue<string>())
                            .FirstOrDefault(name => name?.EndsWith(":cs2.exe", StringComparison.OrdinalIgnoreCase) == true);
                        if (actual != null) await Call("SetInputSettings", new { inputName = Camera, inputSettings = new { window = actual, priority = 2 }, overlay = true });
                    }
                    catch (ObsFailure) {} // Window detection is best effort. OBS can match by executable.
                    await EnsureAudioOutput(Camera);
                    await Input(Live, Hud, "browser_source", new { url = input["url"]!.GetValue<string>(), width = video["baseWidth"]!.GetValue<int>(), height = video["baseHeight"]!.GetValue<int>(), reroute_audio = false });
                    await Input(Replay, Media, "ffmpeg_source", new { is_local_file = true, looping = false, restart_on_activate = true, close_when_inactive = false });
                    await Fit(Live, Camera, video);
                    await Fit(Replay, Media, video);
                    var playerUrl = input["playerUrl"]?.GetValue<string>();
                    if (playerUrl != null)
                    {
                        await Input(Replay, Transport, "browser_source", new { url = playerUrl,
                            width = ReplayWidth, height = ReplayHeight, fps = 30, fps_custom = true,
                            reroute_audio = true, shutdown = false, restart_when_active = false });
                        await Fit(Replay, Transport, video);
                        await EnsureAudioOutput(Transport);
                    }
                    replayNdiName = input["ndiName"]!.GetValue<string>();
                    transportConfigured = playerUrl != null;
                    await RouteReplayOutput(transportConfigured ? Transport : Media);
                    break;
                }
                case "arm":
                {
                    var buffer = await BufferActive();
                    var advanced = string.Equals(await ProfileValue("Output", "Mode"), "Advanced", StringComparison.OrdinalIgnoreCase);
                    var category = advanced ? "AdvOut" : "SimpleOutput";
                    var format = await ProfileValue(category, advanced ? "RecType" : "RecQuality");
                    if (buffer == null)
                    {
                        if (advanced && string.Equals(format, "FFmpeg", StringComparison.OrdinalIgnoreCase))
                            throw new InvalidOperationException("当前 OBS 配置使用自定义 FFmpeg 录像。请在「设置 → 输出 → 录像」将类型改为「标准」，再重试。");
                        if (!advanced && string.Equals(format, "Lossless", StringComparison.OrdinalIgnoreCase))
                            throw new InvalidOperationException("当前 OBS 配置使用无损录像。请在「设置 → 输出 → 录像」选择其他录像质量，再重试。");

                        var enabled = string.Equals(await ProfileValue(category, "RecRB"), "true", StringComparison.OrdinalIgnoreCase);
                        if (!enabled)
                        {
                            var duration = await ProfileValue(category, "RecRBTime");
                            if (!int.TryParse(duration, out var seconds) || seconds < 20)
                                await Call("SetProfileParameter", new { parameterCategory = category, parameterName = "RecRBTime", parameterValue = "20" });
                            await Call("SetProfileParameter", new { parameterCategory = category, parameterName = "RecRB", parameterValue = "true" });
                        }
                        buffer = await BufferActive();
                        if (buffer == null)
                        {
                            output = new { restartRequired = true };
                            break;
                        }
                    }
                    await RouteGameAudioToRecording(advanced, category, format);
                    await Call("SetCurrentProgramScene", new { sceneName = Live });
                    if (buffer != true) await StartBuffer();
                    output = new { restartRequired = false };
                    break;
                }
                case "capture-status":
                {
                    var scene = await Call("GetCurrentProgramScene");
                    output = new { ready = SceneName(scene) == Live && await BufferActive() == true };
                    break;
                }
                case "pause-capture":
                    if (await BufferActive() == true)
                        await Call("StopReplayBuffer");
                    break;
                case "save":
                {
                    var scene = await Call("GetCurrentProgramScene");
                    if (SceneName(scene) != Live)
                        throw new InvalidOperationException("副机 OBS 当前不在专用录制场景");
                    // 先登记保存事件，再向 OBS 发出保存请求，以免漏掉快速完成的回执。
                    var saved = client.NextEvent("ReplayBufferSaved", token);
                    await Call("SaveReplayBuffer");
                    var item = await saved;
                    var file = item["savedReplayPath"]?.GetValue<string>() ?? throw new InvalidOperationException("OBS 未返回已保存文件");
                    if (!Path.IsPathFullyQualified(file) || !File.Exists(file)) throw new InvalidOperationException("找不到 OBS 保存的片段");
                    var clip = Guid.NewGuid().ToString();
                    if (input["folder"]?.GetValue<string>() is { } folder && Path.IsPathFullyQualified(folder))
                    {
                        Directory.CreateDirectory(folder);
                        var managed = Path.Combine(folder, clip + Path.GetExtension(file));
                        File.Move(file, managed);
                        file = managed;
                    }
                    if (clips.Count >= 100) clips.Remove(clips.Keys.First());
                    clips.Add(clip, file);
                    output = new { clip, fileName = Path.GetFileName(file), file };
                    break;
                }
                case "prepare-transport":
                    if (!transportConfigured) throw new InvalidOperationException("尚未配置 OBS 回放播放器");
                    if (ndiOutputSource != Transport) await RouteReplayOutput(Transport);
                    if (await BufferActive() == true) await Call("StopReplayBuffer");
                    await Call("SetCurrentProgramScene", new { sceneName = Replay });
                    break;
                case "prepare":
                {
                    var clip = input["clip"]!.GetValue<string>();
                    if (!clips.TryGetValue(clip, out var file) || !File.Exists(file))
                        throw new InvalidOperationException("片段不在副机本次录制列表，或已被移除");
                    if (ndiOutputSource != Media) await RouteReplayOutput(Media);
                    if (await BufferActive() == true) await Call("StopReplayBuffer");
                    await Call("SetInputSettings", new { inputName = Media, inputSettings = new { local_file = file }, overlay = true });
                    await Call("SetCurrentProgramScene", new { sceneName = Replay });
                    var length = 0L;
                    for (int attempt = 0; attempt < 20 && length <= 0; attempt++)
                    {
                        var info = await Call("GetMediaInputStatus", new { inputName = Media });
                        length = info["mediaDuration"]?.GetValue<long>() ?? 0L;
                        if (length <= 0) await Task.Delay(80, token);
                    }
                    if (length <= 0) throw new InvalidOperationException("OBS 尚未加载回放视频");
                    await Call("TriggerMediaInputAction", new { inputName = Media, mediaAction = "OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PAUSE" });
                    var tail = Math.Clamp(input["tailMs"]?.GetValue<long>() ?? 5000, 2000, 18000);
                    var cursor = Math.Max(0, length - tail);
                    await Call("SetMediaInputCursor", new { inputName = Media, mediaCursor = cursor });
                    playing = clip;
                    output = new { durationMs = length - cursor };
                    break;
                }
                case "play":
                {
                    if (playing == null) throw new InvalidOperationException("尚未准备回放");
                    await Call("TriggerMediaInputAction", new { inputName = Media, mediaAction = "OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PLAY" });
                    // File seeks land on a keyframe. Measure the actual remaining play time
                    // so the caller's fallback timer cannot cut off a clip that starts earlier.
                    await Task.Delay(180, token);
                    var status = await Call("GetMediaInputStatus", new { inputName = Media });
                    if (status["mediaDuration"]?.GetValue<long>() is > 0 and var duration &&
                        status["mediaCursor"]?.GetValue<long>() is >= 0 and var position)
                        output = new { durationMs = Math.Max(0, duration - position) };
                    break;
                }
                case "restore":
                    playing = null;
                    await Call("SetCurrentProgramScene", new { sceneName = Live });
                    if (await BufferActive() != true) await StartBuffer();
                    break;
                case "switch":
                    var wanted = input["ndiName"]?.GetValue<string>() ?? "";
                    string? discovered = null;
                    for (int attempt = 0; attempt < 8 && discovered == null; attempt++)
                    {
                        var known = (await Call("GetInputPropertiesListPropertyItems", new { inputName = Ndi, propertyName = "ndi_source_name" }))["propertyItems"]!.AsArray();
                        discovered = known.Where(item => item?["itemEnabled"]?.GetValue<bool>() != false)
                            .Select(item => item?["itemValue"] is JsonValue value && value.TryGetValue<string>(out string? name) ? name : null)
                            .FirstOrDefault(name => string.Equals(name, wanted, StringComparison.OrdinalIgnoreCase));
                        if (discovered == null) await Task.Delay(250, token);
                    }
                    if (discovered == null) throw new InvalidOperationException("主机 OBS 未发现副机 NDI 视频源，已保持直播场景");
                    await Call("SetInputSettings", new { inputName = Ndi, inputSettings = new { ndi_source_name = discovered, ndi_bw_mode = 1, latency = 2, ndi_framesync = false }, overlay = true });
                    var current = await Call("GetCurrentProgramScene");
                    var previous = SceneName(current);
                    if (previous != Receive)
                    {
                        if (string.IsNullOrEmpty(previous)) throw new InvalidOperationException("OBS 当前节目场景未知");
                        returnScene = previous;
                        var transition = await SwitchWithTransition(Receive, ReplayTransitions.EnterName, ReplayTransitions.EnterMs,
                            input["transitions"]?.GetValue<bool>() == true);
                        output = new { transition, returnScene };
                    }
                    break;
                case "return":
                    var programScene = SceneName(await Call("GetCurrentProgramScene"));
                    var sceneToRestore = returnScene ?? input["returnScene"]?.GetValue<string>();
                    if (programScene == Receive)
                    {
                        if (string.IsNullOrEmpty(sceneToRestore) || sceneToRestore == Receive)
                            throw new InvalidOperationException("原直播场景未知，请手动恢复直播后确认");
                        await SwitchWithTransition(sceneToRestore, ReplayTransitions.ReturnName, ReplayTransitions.ReturnMs,
                            input["transitions"]?.GetValue<bool>() == true);
                    }
                    else if (string.IsNullOrEmpty(programScene))
                        throw new InvalidOperationException("OBS 当前节目场景未知");
                    // A manual scene selection is already live and must be preserved.
                    returnScene = null;
                    break;
                case "inspect-main":
                    var inspectedScene = SceneName(await Call("GetCurrentProgramScene"));
                    if (string.IsNullOrEmpty(inspectedScene)) throw new InvalidOperationException("OBS 当前节目场景未知");
                    output = new { scene = inspectedScene, replay = inspectedScene == Receive, returnScene };
                    break;
                default: throw new InvalidOperationException("未知回放指令");
            }
        }
        Write(new { id, ok = true, data = output });
    }
    catch (Exception issue)
    {
        var message = issue switch
        {
            FileNotFoundException or DirectoryNotFoundException => "找不到本机 OBS WebSocket 设置。请先打开 OBS 并启用 WebSocket 服务器。",
            OperationCanceledException => "OBS 操作超时",
            WebSocketException => "无法连接本机 OBS WebSocket，请检查 OBS 是否已打开并启用 WebSocket。",
            _ => issue.Message,
        };
        Write(new { id, ok = false, error = message });
    }
}
if (obs != null) await obs.DisposeAsync();
static string? SceneName(JsonNode data) => (data["sceneName"] ?? data["currentProgramSceneName"])?.GetValue<string>();

sealed class Obs : IAsyncDisposable
{
    readonly ClientWebSocket socket = new();
    readonly CancellationTokenSource lifetime = new();
    readonly Channel<JsonNode> responses = Channel.CreateUnbounded<JsonNode>();
    readonly object gate = new();
    readonly Dictionary<string, (TaskCompletionSource<JsonNode> Completion, Func<JsonNode, bool>? Match)> waiters = new();
    Action<string, JsonNode>? observer;
    bool disconnected;

    public static async Task<Obs> Connect(int port, string password, CancellationToken token)
    {
        var obs = new Obs();
        try
        {
            await obs.socket.ConnectAsync(new Uri($"ws://127.0.0.1:{port}"), token);
            var hello = await obs.Read(token);
            if (hello["op"]?.GetValue<int>() != 0) throw new InvalidOperationException("OBS WebSocket 协议版本不支持");
            string Hash(string value) => Convert.ToBase64String(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
            var data = new Dictionary<string, object> { ["rpcVersion"] = 1, ["eventSubscriptions"] = 336 };
            if (hello["d"]?["authentication"] is JsonNode auth)
                data["authentication"] = Hash(Hash(password + auth["salt"]!.GetValue<string>()) + auth["challenge"]!.GetValue<string>());
            await obs.Send(new { op = 1, d = data }, token);
            if ((await obs.Read(token))["op"]?.GetValue<int>() != 2) throw new InvalidOperationException("本机 OBS 拒绝连接");
            _ = obs.Run();
            return obs;
        }
        catch { await obs.DisposeAsync(); throw; }
    }
    async Task Run()
    {
        try
        {
            while (!lifetime.IsCancellationRequested)
            {
                var next = await Read(lifetime.Token);
                if (next["d"] is not JsonNode data) continue;
                if (next["op"]?.GetValue<int>() == 7) await responses.Writer.WriteAsync(data, lifetime.Token);
                else if (next["op"]?.GetValue<int>() == 5 && data["eventType"]?.GetValue<string>() is { } name)
                {
                    var payload = data["eventData"] ?? new JsonObject();
                    lock (gate) if (waiters.TryGetValue(name, out var pending) && (pending.Match?.Invoke(payload) ?? true))
                    {
                        waiters.Remove(name);
                        pending.Completion.TrySetResult(payload);
                    }
                    observer?.Invoke(name, payload);
                }
            }
        }
        catch
        {
            lock (gate)
            {
                disconnected = true;
                if (!lifetime.IsCancellationRequested) observer?.Invoke("closed", new JsonObject());
            }
        }
        finally { responses.Writer.TryComplete(new ObsDisconnected()); }
    }
    public void Subscribe(Action<string, JsonNode> callback)
    {
        lock (gate)
        {
            if (disconnected) throw new ObsDisconnected();
            observer = callback;
        }
    }
    Task Send(object value, CancellationToken token) => socket.SendAsync(new ArraySegment<byte>(JsonSerializer.SerializeToUtf8Bytes(value)), WebSocketMessageType.Text, true, token);
    async Task<JsonNode> Read(CancellationToken token)
    {
        var buffer = new byte[16384];
        using var stream = new MemoryStream();
        while (true)
        {
            var result = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), token);
            if (result.MessageType == WebSocketMessageType.Close)
            {
                // obs-websocket v5 WebSocketCloseCode.AuthenticationFailed.
                if ((int?)result.CloseStatus == 4009)
                    throw new InvalidOperationException("OBS WebSocket 认证失败。请确认 OBS 使用当前 Windows 用户的 WebSocket 设置。");
                throw new ObsDisconnected();
            }
            stream.Write(buffer, 0, result.Count);
            if (stream.Length > 4 * 1024 * 1024) throw new InvalidOperationException("OBS 返回过大");
            if (result.EndOfMessage) return JsonNode.Parse(stream.GetBuffer().AsSpan(0, (int)stream.Length))!;
        }
    }
    public async Task<JsonNode> NextEvent(string name, CancellationToken token, Func<JsonNode, bool>? match = null)
    {
        var pending = new TaskCompletionSource<JsonNode>(TaskCreationOptions.RunContinuationsAsynchronously);
        lock (gate) waiters[name] = (pending, match);
        try { return await pending.Task.WaitAsync(token); }
        finally { lock (gate) if (waiters.TryGetValue(name, out var last) && last.Completion == pending) waiters.Remove(name); }
    }
    // 调用方串行发送请求。超时后仍可能收到上一条响应，按请求 ID 丢弃迟到结果。
    public async Task<JsonNode> Call(string name, object? data, CancellationToken token)
    {
        var id = Guid.NewGuid().ToString();
        var request = new Dictionary<string, object> { ["requestType"] = name, ["requestId"] = id };
        if (data != null) request["requestData"] = data;
        await Send(new { op = 6, d = request }, token);
        while (true)
        {
            var result = await responses.Reader.ReadAsync(token);
            if (result["requestId"]?.GetValue<string>() != id) continue;
            var status = result["requestStatus"];
            if (status?["result"]?.GetValue<bool>() != true)
                throw new ObsFailure(name + ": " + (status?["comment"]?.GetValue<string>() ?? "OBS 未执行请求"), status?["code"]?.GetValue<int>());
            return result["responseData"] ?? new JsonObject();
        }
    }
    public async ValueTask DisposeAsync()
    {
        lock (gate) observer = null;
        if (socket.State is WebSocketState.Open or WebSocketState.CloseReceived)
        {
            using var close = new CancellationTokenSource(TimeSpan.FromMilliseconds(300));
            try { await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", close.Token); }
            catch (Exception issue) when (issue is WebSocketException or OperationCanceledException or InvalidOperationException) { }
        }
        lifetime.Cancel();
        socket.Dispose();
    }
}

sealed class ObsDisconnected() : Exception("OBS 已断开连接");

sealed class ObsFailure(string message, int? code) : Exception(message)
{
    public int? Code { get; } = code;
}

static class GameKeys
{
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int process);
    [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extraInfo);
    public static bool Select(int slot)
    {
        if (!OperatingSystem.IsWindows() || slot < 1 || slot > 10 || GetWindowThreadProcessId(GetForegroundWindow(), out var pid) == 0) return false;
        using var process = Process.GetProcessById(pid);
        if (!process.ProcessName.Equals("cs2", StringComparison.OrdinalIgnoreCase)) return false;
        var digit = (byte)(48 + slot % 10);
        keybd_event(digit, 0, 0, UIntPtr.Zero);
        keybd_event(digit, 0, 2, UIntPtr.Zero);
        return true;
    }
}
