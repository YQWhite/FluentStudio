<p align="center">
  <a href="README.md">English</a>　·　<strong>简体中文</strong>
</p>

<p align="center">
  <a href="https://fluent.shamirocloud.cn/portal-api/film"><img src="https://fluentapi.shamirocloud.cn/v1/readme/studio.webp" width="100%" alt="Fluent Studio · CS2 赛事导播工作台，点击观看 48 秒宣传片"></a>
</p>

<p align="center">
  <a href="https://fluent.shamirocloud.cn/portal-api/download"><img src="https://fluentapi.shamirocloud.cn/v1/readme/studio-download.svg" width="216" alt="下载 Studio 主端"></a>
  &nbsp;
  <a href="https://fluent.shamirocloud.cn/portal-api/download?channel=replay"><img src="https://fluentapi.shamirocloud.cn/v1/readme/replay-download.svg" width="216" alt="下载 Replay 副端"></a>
</p>

<p align="center">
  <a href="https://github.com/YQWhite/FluentStudio/releases/latest"><img src="https://fluentapi.shamirocloud.cn/v1/readme/version.svg" height="26" alt="查看最新版本"></a>
</p>

<p align="center">
  <a href="https://fluent.shamirocloud.cn/#experience">官网预览</a>　·
  <a href="#quick-start">怎么接入 OBS</a>　·
  <a href="https://ifdian.net/a/fluentstudio">爱发电</a>
</p>

**Fluent Studio 是一款免费开源的 CS2 导播软件。** 平时自己播比赛，装主端就够了。要是你还有一台电脑，想拿它做击杀回放，再给那台装个 Replay。

主副端都支持 Windows x64，版本号不用一样。本地功能不用登录，也没有时长限制。

## 下一场怎么换队伍？

假设今天要播四场比赛。你可以提前把赛程排好，轮到哪场，点一下「加载到导播」。两边的队标、选手、地图 BP 和大比分就都换好了。HUD 布局和暂停音乐都不用重新设置。

有赛事网站的话，赛程和队伍资料也可以直接拉下来。单淘、双淘、循环赛、瑞士轮都有对应的赛制图，哪两支队打、赢了下一场打谁，在图上就能看。

至于画面怎么摆，打开「画布编辑」，想把比分条放哪儿就拖到哪儿。队标和赞助商的图也一样。还没开赛的话，用模拟数据就能看效果。

<p>
  <a href="https://fluent.shamirocloud.cn/portal-api/film#t=4"><img width="49%" src="https://fluentapi.shamirocloud.cn/v1/readme/tournament.webp" alt="锦标赛管理，点击从第 4 秒观看"></a>
  <a href="https://fluent.shamirocloud.cn/portal-api/film#t=8"><img width="49%" src="https://fluentapi.shamirocloud.cn/v1/readme/canvas.webp" alt="画布编辑，点击从第 8 秒观看"></a>
</p>

<p align="center"><sub>点图可以直接跳到宣传片里对应的片段。</sub></p>

## 一个人又要切人又要解说？

可以把切人交给 **AI 自动导播**。哪边快打起来了，就优先切到哪边。还没交火的时候，可以让它自动跑一段你选好的运镜。想自己切，随时接手就行。

如果你有自己在用的 UI，把「HUD 输出」关掉，自动导播照样能用。

Studio 自带的比赛 HUD 除了比分、经济、道具和小地图，还可以单独开 **1vN 和 1v1 布局**。比如左边这队只剩一个人，左侧栏就换成他的选手卡。打到 1v1，两边的侧栏收起来，两个人的血条并排放在画面中间。你正在看谁，谁的血条就会亮一圈。

<p>
  <a href="https://fluent.shamirocloud.cn/portal-api/film#t=12"><img width="49%" src="https://fluentapi.shamirocloud.cn/v1/readme/duel.webp" alt="1v1 残局 HUD，点击从第 12 秒观看"></a>
  <a href="https://fluent.shamirocloud.cn/portal-api/film#t=17"><img width="49%" src="https://fluentapi.shamirocloud.cn/v1/readme/director.jpg" alt="自动运镜和 AI 切人示意，点击从第 17 秒观看"></a>
</p>

## 刚才那波没切到，能回放吗？

你在看 A 点，B 点有人拿了个三杀。开了**双机击杀回放**以后，主端一收到击杀信息，就会通知副机切到击杀者的视角。只要二路观战的延迟留得够，副机那边这波还没打起来，正好能把前后这段录下来。回合结束，你可以挑一段放，也可以把上回合的击杀连着放。播完会自动切回比赛。

那这波队里是怎么指挥的？接入 OOPZ 后，**Listen-in** 会给每名选手和教练单独录一条音轨。想听谁就选谁，在时间轴上框一下，几个人当时说的话就能一起听。

你可以先在电脑上试听，或者打开随身控制台，用手机选片段、听录音。点了「播放至浏览器源」，观众才听得到。公屏里有意思的那几句话，也可以在「局内互动」里勾出来，预览一下再上屏。

<p>
  <a href="https://fluent.shamirocloud.cn/portal-api/film#t=34"><img width="49%" src="https://fluentapi.shamirocloud.cn/v1/readme/clips.webp" alt="双机击杀回放，点击从第 34 秒观看"></a>
  <a href="https://fluent.shamirocloud.cn/portal-api/film#t=26"><img width="49%" src="https://fluentapi.shamirocloud.cn/v1/readme/listenin.webp" alt="队内语音与局内聊天，点击从第 26 秒观看"></a>
</p>

## 打完直接切赛后战报

谁杀得最多，哪一回合开始翻的盘，两边经济差了多少，战报里都能看。接入你们的赛事网站后，比赛时 Studio 会主动推送实时赛况和击杀，打完再按队伍推送选手统计。导播机不用有公网 IP。

<details>
<summary>看一眼赛后战报</summary>

[![赛后战报，点击从第 40 秒观看](https://fluentapi.shamirocloud.cn/v1/readme/result.webp)](https://fluent.shamirocloud.cn/portal-api/film#t=40)

</details>

<a name="quick-start"></a>

## 第一次用，怎么接入 OBS？

1. 安装 [Studio 主端](https://fluent.shamirocloud.cn/portal-api/download)，在「软件设置」里连接 CS2。想先看看 UI 的话，直接用模拟数据就行。
2. 在导播工作台开启「HUD 输出」，到「输出设置」复制浏览器源地址。
3. 在 OBS 里添加浏览器源，粘贴地址，把这个源放在游戏画面上方。
4. 正式开播前记得切回真实数据，做一次[开播检查](docs/PREFLIGHT.md)，确认当前比赛和播出场景都对。

<details>
<summary>我还有一台电脑，怎么做击杀回放？</summary>

给副机安装 [Fluent Studio Replay](https://fluent.shamirocloud.cn/portal-api/download?channel=replay)。两台电脑连到同一个局域网，登录同一个账号。主机看第一路观战，副机看有延迟的第二路。配对、延迟和 OBS 的设置见[副机击杀回放](docs/副机击杀回放.md)。

</details>

<details>
<summary>换电脑、接队内语音或对接赛事网站</summary>

- **换电脑**　把[配置包](docs/CONFIG-PACKAGE.md)导出来，到新电脑上导入就行。需要自动同步或多人协作时，可以登录后开启个人云同步或使用团队空间。
- **队内语音和局内聊天**　先[连接 OOPZ 并绑定选手](docs/OOPZ语音捕获.md)，再看[怎么剪选语音和展示公屏聊天](docs/Listen-in语音回放.md)。从工作台启动 CS2 即可启用游戏日志采集。手动启动时记得加上 `-condebug`。
- **赛事网站**　[拉取锦标赛](docs/TOURNAMENT-API.md) · [推送实时比赛与击杀](docs/LIVE-DATA-API.md) · [推送完赛统计](docs/完赛数据推送API搭建说明.md)

</details>

<details>
<summary>从源码运行和打包</summary>

开发环境使用 Windows x64、Node.js 24、.NET 8 SDK 和 Visual Studio C++ x64 生成工具。

```powershell
npm ci
npm run dev
```

```powershell
npm run package         # Studio 主端
npm run package:replay  # Replay 副端
```

安装包分别输出到 `build-open-source/studio/releases/` 和 `build-open-source/replay/releases/`。普通构建不做混淆、字节码编译或界面加密，打包命令不会自动上传或发布。

[开源构建说明](docs/OPEN_SOURCE_BUILD.md) · [Windows 构建记录](https://github.com/YQWhite/FluentStudio/actions/workflows/build-windows.yml) · [后端无中断更新](docs/ROLLING_DEPLOYMENT.md)

</details>

---

<p align="center">
  <a href="https://github.com/YQWhite/FluentStudio/stargazers"><img src="https://fluentapi.shamirocloud.cn/v1/readme/stars.svg" width="360" alt="Star 走势快照，点击查看当前 Star"></a>
</p>

<p align="center">
  <a href="https://fluent.shamirocloud.cn/"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://fluentapi.shamirocloud.cn/v1/readme/brand-light.svg">
    <img src="https://fluentapi.shamirocloud.cn/v1/readme/brand-dark.svg" alt="Fluent Studio 官网" width="174">
  </picture></a><br>
  <a href="LICENSE">MIT 许可</a>　·　<a href="THIRD_PARTY_NOTICES.md">第三方声明</a>　·　<a href="https://github.com/YQWhite/FluentStudio/issues">反馈问题</a>
</p>
