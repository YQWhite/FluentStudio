# Fluent Studio 在线版维护入口

该目录是独立维护副本，不修改原 `FluentUI`。完整说明位于上一级 `使用与部署说明.md`。

客户端源码：`src`、`electron`、`server`、`shared`、`client/bootstrap`。
云端源代码：`cloud/api.mjs` 与 `cloud/admin.mjs`，共享账户数据库但分别运行。
正式交付：上一级 `客户端`、`后端API`、`管理员后台`。

```powershell
npm test
npm test --prefix cloud
npm run protect
npm run protect:publish
npm run export:delivery
```

私有仓库的 `Build Windows installers` 在推送到 `main` 后构建主机和副机，也可从 Actions 手动运行。仓库变量 `FLUENT_SIGNING_PUBLIC_KEY` 使用服务器的 Ed25519 公钥 PEM。生成的安装包和校验清单在该次运行的 Artifacts 下保留 14 天。正式上线仍按 [客户端发布流程](docs/CLIENT-RELEASE-PROCEDURE.md) 执行。

`npm run package` 已指向受保护构建。2.2.1 的同一个管理 Studio 常驻，登录/兑换不计时，只有手动开启总开关才创建服务器租约。管理资源单独在本机加密，HUD 专用代码通过云端独立密钥授权；后台同步周期为 2 秒。`npm run dev` 是维护用本地开发环境，明确返回 development 标记；正式 EXE 始终使用服务器授权，禁用环境变量绕过。

不要分发本目录或 build-online 中间产物。只把上一级“客户端”整个目录发给使用者。原项目说明已归档至 [开发历史](docs/DEVELOPMENT-HISTORY.md)。
