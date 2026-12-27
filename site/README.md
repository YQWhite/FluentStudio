# Fluent Studio 官网

官网域名为 https://fluent.shamirocloud.cn 。首页入口在 `public/index.html`，样式、交互、字体和图片在 `public/assets/studio-214/`。修改并提交这两处即可随项目打包。`scripts/delivery-core.mjs` 从 `site/public` 复制静态文件到宣传网站的 `public` 目录。使用旧交付包前请重新打包，避免恢复旧首页。

首页提供工作台与 HUD 联动预览、功能演示、主端和 Replay 副端下载、常见问题和[爱发电](https://ifdian.net/a/fluentstudio)。首页不显示账户入口。保留邀请页、桌面登录所需的资源和旧版备用视频。

## 部署

官网服务监听 `127.0.0.1:32102`。宝塔站点启用 HTTPS，按 `deploy/nginx-site.conf` 将请求反代至该服务。不要将账号 API、管理员后台或数据目录设为网站根目录。

主端从 `/portal-api/release` 查询版本，经 `/portal-api/download` 获取安装包。Replay 副端在这两个地址后附加 `?channel=replay`。版本、大小和下载地址由现有网站服务提供。

## 宣传片

点击播放才请求 `/portal-api/film`。服务读取数据目录的 `public-media/promo.json`，签发临时地址，浏览器直接从私有 S3 读取视频。清单缺失时沿用 `/assets/product-film.mp4` 备用文件。不要将临时链接写入页面。

更新宣传片时，在已有 S3 配置的服务环境中运行以下命令，时长和分辨率按实际视频填写。

```sh
node cli.mjs publish-promo-video 文件.mp4 --duration 48 --width 1280 --height 720
```

保留 `deploy/nginx-site.conf` 中针对 `/portal-api/film` 的精确匹配规则，关闭该路由的代理缓存和 HEAD 到 GET 的转换。上线后检查播放、拖动进度条以及 Range 请求的 206 响应。

备案仅在页尾展示，保留原有号码、链接和图标地址。
