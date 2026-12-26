# 客户端发布（内部）

1. 运行 `npm run package`、`npm run package:replay`，在 build-open-source 对应目录保留完整 ZIP 与 Setup.exe，执行 verify-open-package.mjs。正式旧安装包仍保留在 build-online/releases 或 build-replay/releases，用于差量基线。
2. 运行 scripts/publish-client-release.ps1。普通客户端已包含完整本地界面，通过 `--bundled-ui` 发布，不生成或上传加密界面。主机与 Replay 默认均尝试为各自当前线上版本生成差量，发布策略为可选更新。
3. 可用 -DeltaFrom 指定多个仍在使用的旧版本；没有适用基线时明确传 -FullOnly。网页首页及旧客户端始终使用完整 Setup.exe；差量缺失或校验失败时，新客户端也会下载完整包。

发布脚本的 -Policy 选项：

- optional：提示安装，允许稍后更新。
- silent：不弹出安装提示，等待导播停止输出、系统空闲至少两分钟，再下载并重启安装；下载期间恢复操作会推迟安装。
- required：停止直播输出后显示不可跳过的更新提示。用户确认后开始安装。

版本、签名和已发布文件不可覆盖。不把发布策略或差量实现写入面向用户的更新日志。

发布器从滚动部署记录选择当前 API 目录；先校验 S3 完整回读，再写入签名版本。SSH 回复丢失时读取公开版本与本地摘要核对，不盲目重复发布命令。旧云端界面接口和历史资源保留给尚未升级的客户端。
