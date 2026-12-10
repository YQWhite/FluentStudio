# 完整配置包

`.fluentconfig` 在本机携带 Fluent Studio 完整的持久化用户配置和所有 `data/uploads` 可迁移媒体。它不是布局快照；多个布局、独立布局库、赛事/队伍/选手数据、Studio 控件 schema 和画布配置均保存在唯一 `settings.json` 中。被配置引用及 `uploads` 内的图片、字体、音频素材保留原相对路径，并以 SHA-256 校验。

主机配置包同时保存 GOTV 2 流延迟与击杀前后录制时长。旧版配置包没有回放时长时，导入保留目标主机原有的时长。暂停音乐的输出开关、按类型或阵营分轨、播放条件和文件都随保存的配置迁移。通过 `/assets/` 引用的内置素材由目标客户端提供。

账号登录与授权、服务凭据、GSI 密钥、显示器、NDI 来源、工作空间成员关系和窗口位置由本机或账号管理。带访问凭据及指向本机的摄像头链接需要在目标机器重新配置。

本地服务 API：

- `GET /api/config/export` 下载完整配置包。
- `POST /api/config/import` 上传 `application/octet-stream`，成功返回 `backupName`。

归档上限 256 MiB，解压及还原上限 512 MiB，最多 5000 个素材。配置 JSON 上限 16 MiB，单个素材上限 64 MiB，音频上限 32 MiB。导入会校验归档路径、素材格式及 SHA-256。导入失败会回滚当前配置与素材。成功导入会在 `data/config-package-backups/<时间戳>/` 留下原配置与素材，导入了回放时长时也备份原有的时长。

保护客户端把 `public/config-package.ico` 复制到可执行文件旁，并在每次 per-user 安装注册 `.fluentconfig`、`FluentStudio.Configuration`。关联只在无其他默认程序且没有 Windows `UserChoice` 时设为默认，同时加入 Open With 项；卸载只删除属于本安装路径的注册，并尊重用户后来选择的其他程序。
