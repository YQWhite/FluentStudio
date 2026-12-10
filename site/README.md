# FluentStudio 宣传页与账号中心

独立 Node.js 服务，目标域名 `https://fluent.shamirocloud.cn`，服务器仅监听 `127.0.0.1:32102`。网页静态文件位于 `public`；账号由 `cloud/site.mjs` 转接 API，不在浏览器保存登录令牌。

宝塔建立对应站点、启用 SSL 与强制 HTTPS，将 `deploy/nginx-site.conf` 的 location 配置用于该站点。反代目标为 `http://127.0.0.1:32102`。不要把账号 API、管理员后台或数据目录设置成网页根目录。

网页需要账号中间服务，不能只把静态文件直接当完整站点使用。页面仍可在无 API 时展示，账号及最新版下载需要服务正常运行。

宣传片入口为 `/portal-api/film`：服务器读取私有S3宣传片清单并签发短期直连地址，视频和Range字节直接走S3。以服务端S3环境运行 `node cli.mjs publish-promo-video 文件.mp4 --duration 45 --width 1920 --height 1080`，完整上传与读回验证通过后才切换清单。清单为数据目录public-media/promo.json；未配置时回退本地assets/product-film.mp4。CSP只允许已配置S3端点。官网首屏和底部下载区明确提供爱发电按钮，链接固定为 https://ifdian.net/a/fluentstudio。

使用 `deploy/nginx-site.conf` 中 `/portal-api/film` 的精确 location，关闭该路由的代理缓存与 HEAD→GET 转换。宝塔若继承全局缓存，会把 HEAD 改为 GET 并签出错误方法的 S3 地址；生产已用站点 extension 修复并通过 GET/HEAD/Range 验证。

支持注册、邮箱验证、登录、密码重置、昵称、权益查询、兑换和个人版签到。签到按北京时间每日 00:00 切日，所有额度来自服务器。下载按钮经 API 获取最新版私有 S3 安装程序的临时链接。

备案仅在网页页尾展示，号码、链接和图标地址按提供内容原样保留。邮件不展示备案，不展示 JSON 或内部字段。

动画使用原生 CSS 与单一 requestAnimationFrame 滚动监听，支持窄屏及减少动态效果的系统偏好。产品短片按点击加载播放。登录弹窗使用原生 dialog。

本地测试：在源码目录运行 `node scripts/site-smoke.mjs`。站点后端及签到测试包含在 `npm test --prefix cloud` 中。
