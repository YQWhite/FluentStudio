# 开源构建与运行

Fluent Studio 自有代码使用 MIT 许可。第三方代码、模型、游戏素材和品牌标识保留各自许可，见根目录 THIRD_PARTY_NOTICES.md。

## 开发

Windows x64，Node.js 24，.NET 8 或兼容 SDK。

```powershell
npm ci
npm run dev
```

开发模式与正式客户端共用 Electron 主进程、本地服务和 preload，不注入网页示例账户。网页资源由 Vite 提供；游戏、录制、模型下载等操作仍由用户手动启动。

本地功能无需账户、版本授权或使用时长。登录用于个人云同步、团队空间和跨设备身份配对。云端会话、团队成员与数据访问校验继续保留。

## 本地打包

```powershell
npm run package
npm run package:replay
```

产物分别在 `build-open-source/studio/releases` 和 `build-open-source/replay/releases`。命令不会上传、发布客户端更新或推送 GitHub。原有 `scripts/protect.mjs` 和构建快捷方式只作为兼容入口，转入相同的普通构建；发布参数会被拒绝。

不执行 JavaScript 混淆、V8 字节码编译、界面加密、反调试或 Electron 熔断加固。ASAR 仅作标准资源归档；本地包含完整界面和普通 JavaScript 服务。打包保留原生回放工作进程、自动导播模型与 HLAE 脚本、EasyTier、诊断和 Replay 所需 FFmpeg 资源及第三方声明。

构建会校验并准备固定版本的第三方运行资源；网络代理由调用者的环境变量配置，项目不写入开发者个人代理。依赖采用 package-lock.json。

签名更新和公告是可选功能。需要接入现有更新源时，将相应 **公钥**放在 `.local/cloud-public-key.pem`；缺少公钥不影响构建、本地功能或账户登录。不要将服务器私钥放入客户端或源码仓库。

`FLUENT_INSTANCE_DIR` 可指定独立配置目录，`FLUENT_PORT` 可指定本地端口，便于并行开发和隔离验证。默认目录和端口保持原有行为。

## 语言

简体中文为回退目录，另有英语、繁体中文、日语、韩语和俄语。固定文案在构建时提取；语言切换会保存设备偏好并重新加载界面，使模块级导航、选项与懒加载页面采用同一语言。手动输入的内容保留原文。

```powershell
npm run i18n:extract
npm run i18n:check
node scripts/audit-i18n.mjs --check
```

`scripts/translate-catalogs.py --models <已安装的 Argos 模型目录>` 仅供维护时离线补译。运行和打包客户端不需要 Python 或翻译模型。

## 验证

```powershell
npm test
npm --prefix cloud test
node scripts/client-integration.mjs
node scripts/client-integration.mjs --exe "build-open-source/studio/package/win-unpacked/Fluent Studio.exe"
```

桌面集成检查使用临时配置、独立端口和真实 IPC；不启动真实游戏、不登录生产账户。它覆盖窗口栏、主页面和子导航、文本与数字保存、语言切换及账户入口。源代码中的旧计费、签到和身份奖励测试已由免费使用、兼容接口不计费和必要身份验证的测试替代。
