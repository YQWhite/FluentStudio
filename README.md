<div align="center">
  <h1>
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="site/public/assets/brand-light.svg">
      <img src="site/public/assets/brand-dark.svg" alt="Fluent Studio" width="320">
    </picture>
  </h1>
  <p>面向 Counter-Strike 2 的赛事转播工作台</p>
  <p><a href="https://fluent.shamirocloud.cn/">官网</a> · <a href="https://github.com/YQWhite/FluentStudio/actions/workflows/build-windows.yml">Windows 构建</a></p>
</div>

![Fluent Studio 实时比赛 HUD 演示](site/public/assets/product-film-poster-v3.jpg)

Fluent Studio 读取 CS2 比赛数据，把实时比分、战术小地图和选手状态放进 OBS 转播画面。导播可以在同一个工作台准备赛事、编辑包装和控制播出。

## 主要功能

- **赛事包装**：实时 HUD、地图 BP、赛后战报。
- **锦标赛管理**：赛程、队伍与选手、四种赛制图、网站同步和一键加载比赛；[接口与缺省数据说明](docs/TOURNAMENT-API.md)。
- **画布与播出**：可编辑图层、场景切换和转场，支持 OBS 浏览器源与手机导播台。
- **导播与回放**：AI 辅助切镜，副机录制击杀片段并回放上屏。
- **配置管理**：个人云同步、团队空间和完整配置包。
- **网站数据推送**：主动推送实时 GSI、游戏击杀事件和完赛统计，支持比赛 ID 联动与独立 API 配置。

## 本地开发与构建

使用 Windows x64、Node.js 24 和 .NET 8 SDK。

```powershell
npm ci
npm run dev
```

本地功能免费开源，无账户版本或使用时长限制。登录仅用于云同步、团队协作和跨设备身份配对。

```powershell
npm run package         # 主机
npm run package:replay  # 副机
```

普通构建不执行混淆、字节码编译或界面加密。安装包输出到 `build-open-source/studio/releases/` 与 `build-open-source/replay/releases/`，构建命令不上传或发布客户端。

详见 [开源构建说明](docs/OPEN_SOURCE_BUILD.md)、[后端无中断更新](docs/ROLLING_DEPLOYMENT.md) 和 [第三方声明](THIRD_PARTY_NOTICES.md)。
