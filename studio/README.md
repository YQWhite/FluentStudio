# Fluent Studio 主端

主端位于 `studio/src`，React 工作台、HUD 和局域网控制台位于 `studio/frontend`。根目录 Electron 工程仍用于 Replay 副机和旧版兼容测试。

在仓库根目录安装依赖后运行 `npm run package`，生成主端目录 `build-open-source/studio/package/win-unpacked` 和 releases 里的安装包。构建需要 Windows x64、MSVC、稳定版 Rust、.NET 8、Node.js 24 和 Playwright Chromium。运行主端使用系统 WebView2。打包时从声网下载 4.7.0 SDK 并核对归档和 DLL 摘要。语音登录沿用仓库固定的 Oopz SDK 版本和 MIT 许可。

`npm start` 启动已构建的主端。默认使用 `%APPDATA%\Fluent Studio` 和端口 3199。测试请指定独立的 `FLUENT_INSTANCE_DIR`、`FLUENT_PORT`，并设置 `FLUENT_BACKGROUND_NETWORK=0` 与 `FLUENT_DISABLE_HOTKEYS=1`。在主端构建完成后运行 `node studio/tools/native-service.cjs` 做隔离回归。

旧版安装程序和更新器要求 resources/app.asar，现仅保留 package.json 元数据。2.14.x 就地更新还会在新主窗口就绪后校验事务目录、进程和版本回执。跨架构首发使用完整安装包，副机版本保持独立。

正式配置会继续使用原目录。Studio 身份和工作区隔离规则仍然有效，首次升级可能需要重新登录。
