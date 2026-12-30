# 客户端发布（内部）

每次推送 main 都会触发 Windows 构建和 GitHub Release。发布前同步主端版本号、锁文件与 `docs/UPDATE-版本号.txt`，Replay 使用独立版本和 `docs/UPDATE-REPLAY-版本号.txt`。两端均通过构建校验后才发布主端安装包，已发布的同名版本保持不变。GitHub Release 与客户端更新渠道分别验证。

更新说明仅写客户端用户能感知的功能、优化、修复和必要操作。仓库、README、构建和部署流程的改动只写在提交记录或内部文档中。

README 的图片由服务器读取 S3 并校验后返回。发布前更新 `docs/readme/stars.json` 的实际统计，运行 `node scripts/prepare-readme-assets.mjs` 生成版本标记、统计快照和图片清单。将 `build-open-source/readme/index.json` 中的文件上传并校验后再部署对应清单，两个语言版本共用同一组 API 地址。

1. 运行 `npm run package`、`npm run package:replay`，在 build-open-source 对应目录保留完整 ZIP 与 Setup.exe，执行 verify-open-package.mjs。生成增量包时优先查找对应版本的开源安装包，缺失时回退到 build-online/releases 或 build-replay/releases。请核对基线与已发布版本的 SHA-256 一致。
2. 运行 scripts/publish-client-release.ps1。普通客户端已包含完整本地界面，通过 `--bundled-ui` 发布，不生成或上传加密界面。主机与 Replay 默认均尝试为各自当前线上版本生成差量，发布策略为可选更新。
3. 可用 -DeltaFrom 指定多个仍在使用的旧版本；没有适用基线时明确传 -FullOnly。网页首页及旧客户端始终使用完整 Setup.exe；差量缺失或校验失败时，新客户端也会下载完整包。

发布脚本的 -Policy 选项：

- optional：提示安装，允许稍后更新。
- silent：不弹出安装提示，等待导播停止输出、系统空闲至少两分钟，再下载并重启安装；下载期间恢复操作会推迟安装。
- required：停止直播输出后显示不可跳过的更新提示。用户确认后开始安装。

版本、签名和已发布文件不可覆盖。不把发布策略或差量实现写入面向用户的更新日志。

发布器从滚动部署记录选择当前 API 目录；先校验 S3 完整回读，再写入签名版本。SSH 回复丢失时读取公开版本与本地摘要核对，不盲目重复发布命令。旧云端界面接口和历史资源保留给尚未升级的客户端。
