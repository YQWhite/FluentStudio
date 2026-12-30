<p align="center">
  <strong>English</strong>　·　<a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://fluent.shamirocloud.cn/portal-api/film"><img src="https://fluentapi.shamirocloud.cn/v1/readme/studio.webp" width="100%" alt="Fluent Studio for Counter-Strike 2 · Watch the 48-second tour"></a>
</p>

<p align="center">
  <a href="https://fluent.shamirocloud.cn/portal-api/download"><img src="https://fluentapi.shamirocloud.cn/v1/readme/en-studio-download.svg" width="216" alt="Download Studio"></a>
  &nbsp;
  <a href="https://fluent.shamirocloud.cn/portal-api/download?channel=replay"><img src="https://fluentapi.shamirocloud.cn/v1/readme/en-replay-download.svg" width="216" alt="Download Replay"></a>
</p>

<p align="center">
  <a href="https://github.com/YQWhite/FluentStudio/releases/latest"><img src="https://fluentapi.shamirocloud.cn/v1/readme/version.svg" height="26" alt="Latest Studio release"></a>
</p>

<p align="center">
  <a href="https://fluent.shamirocloud.cn/#experience">Try the preview</a>　·
  <a href="#quick-start">Set up OBS</a>　·
  <a href="https://ifdian.net/a/fluentstudio">Support the project</a>
</p>

**Fluent Studio is a free, open-source broadcast desk for Counter-Strike 2.** Run Studio on your observer PC to manage matches, direct the camera and send your HUD to OBS. Have a second PC and a delayed spectator feed? Add Replay to catch kills that happened off camera.

Both apps run on Windows x64. They can use different versions. Local tools work without an account or a time limit.

## Four matches today. How fast can I switch teams?

Set up the schedule before the first map. When the next match is due, load it into Studio with one click. Team logos, rosters, vetoes and the series score change together. Your HUD layout and break music stay in place.

Import the schedule and teams from your tournament site, or enter them by hand. Follow the bracket through single or double elimination, round robin or Swiss. In the canvas editor, drag the scoreboard, team logos and sponsor graphics into place. Use simulated match data to check the result before anyone joins the server.

<p>
  <a href="https://fluent.shamirocloud.cn/portal-api/film#t=4"><img width="49%" src="https://fluentapi.shamirocloud.cn/v1/readme/tournament.webp" alt="Tournament manager · Watch from 4s"></a>
  <a href="https://fluent.shamirocloud.cn/portal-api/film#t=8"><img width="49%" src="https://fluentapi.shamirocloud.cn/v1/readme/canvas.webp" alt="Canvas editor · Watch from 8s"></a>
</p>

<p align="center"><sub>Click any screenshot to jump to that part of the tour.</sub></p>

## Can I cast and observe at the same time?

Let **Auto Director** follow likely fights while you talk through the round. Between engagements, it can play a cinematic camera path you picked. Take over whenever you want. Already have a custom overlay? Turn off HUD output and keep Auto Director running.

The built-in HUD tracks the score, economy, utility and radar. In a 1vN, the lone player gets a larger card in place of their team’s sidebar. In a 1v1, both sidebars fold away and the two players appear side by side. A highlight around the health bar tells viewers whose eyes they’re watching through.

<p>
  <a href="https://fluent.shamirocloud.cn/portal-api/film#t=12"><img width="49%" src="https://fluentapi.shamirocloud.cn/v1/readme/duel.webp" alt="1v1 HUD · Watch from 12s"></a>
  <a href="https://fluent.shamirocloud.cn/portal-api/film#t=17"><img width="49%" src="https://fluentapi.shamirocloud.cn/v1/readme/director.jpg" alt="Automatic camera cuts and cinematics · Watch from 17s"></a>
</p>

## I was watching A. Can I replay the triple kill on B?

With **Replay** on a second PC, Studio sends the killer’s point of view to the delayed observer. With enough delay, the second PC can switch to that player before the fight starts and record the whole play. Pick a clip or queue the round’s highlights. Studio returns to the match when playback ends.

Want the call that set up the play? Connect OOPZ and **Listen-in** records each player and coach on a separate track. Select the voices and a section of the timeline to hear them together. Preview on the main PC or from your phone. Viewers only hear the clip when you send it to the browser source. You can also preview selected chat messages before putting them on air.

<p>
  <a href="https://fluent.shamirocloud.cn/portal-api/film#t=34"><img width="49%" src="https://fluentapi.shamirocloud.cn/v1/readme/clips.webp" alt="Kill replay · Watch from 34s"></a>
  <a href="https://fluent.shamirocloud.cn/portal-api/film#t=26"><img width="49%" src="https://fluentapi.shamirocloud.cn/v1/readme/listenin.webp" alt="Team communications and chat · Watch from 26s"></a>
</p>

## Go straight to the match report

See who led in kills, when the comeback started and how the teams’ economies changed. Studio can send live match updates and kills to your tournament site, then post final player stats grouped by team. The observer PC only needs an outbound connection.

<details>
<summary>See the post-match report</summary>

[![Post-match report · Watch from 40s](https://fluentapi.shamirocloud.cn/v1/readme/result.webp)](https://fluent.shamirocloud.cn/portal-api/film#t=40)

</details>

<a name="quick-start"></a>

## Set up OBS

1. Install [Studio](https://fluent.shamirocloud.cn/portal-api/download) and connect CS2 in Settings. Use simulated data for a dry run.
2. Enable HUD output on the dashboard. Copy the browser source URL from Output Settings.
3. Add a Browser source in OBS, paste the URL and place it above your game capture.
4. Switch back to live data. Run the [preflight check](docs/PREFLIGHT.md) and confirm the match and the scene before going live.

<details>
<summary>Set up a second PC for replays</summary>

Install [Replay](https://fluent.shamirocloud.cn/portal-api/download?channel=replay) on the second PC. Connect both PCs to the same LAN and sign in with the same account. Keep the live feed on Studio and open a delayed spectator feed on Replay. Follow the [Replay guide](docs/副机击杀回放.md) for pairing, delay and OBS settings.

</details>

<details>
<summary>Move your setup, capture team voice or connect a tournament site</summary>

The detailed guides below are in Chinese.

- **Move to another PC.** Export a [configuration package](docs/CONFIG-PACKAGE.md) and import it on the new machine. Sign in to use cloud sync or a shared workspace.
- **Team voice and chat.** [Connect OOPZ and assign players](docs/OOPZ语音捕获.md), then [select clips and chat messages](docs/Listen-in语音回放.md). Launch CS2 from Studio to enable log capture, or add `-condebug` if you launch it yourself.
- **Tournament sites.** [Import tournaments](docs/TOURNAMENT-API.md) · [Send live data and kills](docs/LIVE-DATA-API.md) · [Send final results](docs/完赛数据推送API搭建说明.md)

</details>

<details>
<summary>Run and build from source</summary>

Use Windows x64, Node.js 24, the .NET 8 SDK and Visual Studio C++ x64 build tools.

```powershell
npm ci
npm run dev
```

```powershell
npm run package         # Studio
npm run package:replay  # Replay
```

Installers go to `build-open-source/studio/releases/` and `build-open-source/replay/releases/`. Local builds keep the UI source readable and do not publish anything.

[Build guide](docs/OPEN_SOURCE_BUILD.md) · [Windows builds](https://github.com/YQWhite/FluentStudio/actions/workflows/build-windows.yml) · [Rolling deployment](docs/ROLLING_DEPLOYMENT.md)

</details>

---

<p align="center">
  <a href="https://github.com/YQWhite/FluentStudio/stargazers"><img src="https://fluentapi.shamirocloud.cn/v1/readme/stars.svg" width="360" alt="Star history snapshot · View current stargazers"></a>
</p>

<p align="center">
  <a href="https://fluent.shamirocloud.cn/"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://fluentapi.shamirocloud.cn/v1/readme/brand-light.svg">
    <img src="https://fluentapi.shamirocloud.cn/v1/readme/brand-dark.svg" alt="Fluent Studio website" width="174">
  </picture></a><br>
  <a href="LICENSE">MIT license</a>　·　<a href="THIRD_PARTY_NOTICES.md">Third-party notices</a>　·　<a href="https://github.com/YQWhite/FluentStudio/issues">Report an issue</a>
</p>
