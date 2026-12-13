# OOPZ 语音捕获

在主机侧边栏打开「语音捕获」，最多使用两个不同的 OOPZ 账号。

1. 登录 BOT，选择它监听的队伍，再选择「域 → 语音频道」。账号需要已加入该域，并有进入频道的权限。
2. BOT 加入后自动列出频道成员。每行先选所属队伍，再从选手池或 GSI 选择玩家；选中后自动填入 SteamID64，也可直接手填并保存。频道成员不限于五名。
3. 在选手池给教练打开「设为教练」。教练同样按 OOPZ 成员绑定；在「比赛准备 → 暂停包装素材」选择教练档案，或跟随当前队伍阵容中的教练。
4. 暂停画面会按实际收到的人声点亮扬声器图标。开麦不等于正在说话，断线、离开频道或静音后会熄灭。

两个 BOT 使用各自的账号和频道。绑定按 OOPZ UID、频道和 SteamID 保存；不会按昵称、RTC 编号或名单顺序匹配。

首次连接会自动准备语音组件，之后直接复用。会话使用 Windows 本机加密保存，密码不写入磁盘。账号、频道和身份绑定保存在本机，不进入配置包、个人云同步或团队配置。

本次仅接入成员绑定和实时发言状态。语音回录、回放、识别字幕与聊天展示尚未开放。

开发使用固定的 `oopz-sdk 0.17.1+fluent.1`，源码与许可证位于 `vendor/oopz-sdk`。可运行 `node --test tests/voice.test.mjs` 和 `node scripts/voice-ui-smoke.mjs` 验证状态流和界面。Windows 语音组件的构建入口为 `node scripts/build-voice-runtime.mjs`，依赖版本见 `native/VoiceWorker/requirements-build.txt`。原生组件可显式运行 `Fluent.VoiceWorker.exe --check <临时目录> --rtc` 完成无需 OOPZ 登录的双路 WebRTC 自检。
