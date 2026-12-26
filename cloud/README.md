# 当前版本：免费开源与无中断更新

本地客户端不再使用版本分级、使用时长、签到奖励或兑换码。账户用于登录、云同步与团队空间，云端继续验证会话和数据访问权限。旧客户端接口保留不限量兼容响应，不计时或扣费。

后端部署改用 `deploy/rolling-update.py`。先启动并检查新实例，再切换 Nginx 代理，等待旧请求结束；不要先停止线上服务。完整说明见源码仓库 `docs/ROLLING_DEPLOYMENT.md`。

下面保留原有服务部署和数据结构说明作为历史参考；涉及版本、配额、计时和身份奖励的段落不再适用于当前代码。

# Fluent Studio 云端 API / 独立管理员后台

三个独立 HTTP 进程，共用 SQLite WAL 数据库：

| 服务 | 内部监听 | 反代域名 |
| --- | --- | --- |
| 账户、CDK、计时、界面授权 API | `127.0.0.1:32100` | `https://fluentapi.shamirocloud.cn` |
| 管理员后台及后台专用接口 | `127.0.0.1:32101` | `https://fluentadmin.shamirocloud.cn` |
| 官方网站及账户门户 BFF | `127.0.0.1:32102` | `https://fluent.shamirocloud.cn` |

API 服务不挂载后台静态文件或管理员接口。后台不挂载客户端账户接口。数据库和秘密文件不得放入 Nginx 可下载目录。

## 安装与初始化

Node.js 24+。将本目录部署到 `/opt/fluentstudio/cloud`，在目录中运行 `npm ci --omit=dev`。复制 `.env.example` 到 `/etc/fluentstudio/service.env` 并补全 SMTP 密码，权限设为 `0600`，由 systemd `EnvironmentFile` 加载；环境文件不会被 Node 自动读取。SMTP 默认强制隐式 SSL 465、服务器证书校验，连接/问候/套接字超时为 30 秒。

创建非 root 用户 `fluentstudio`，创建其专用数据目录 `/var/lib/fluentstudio`（权限 `0700`），并确保此用户可写该目录。采用 `deploy` 内两个 systemd 单元启动，模板使用复制到 `/opt/fluentstudio/runtime/node` 的 Node 二进制；`ProtectHome=true` 会隐藏 `/root`，因此不能直接使用指向 `/root/.nvm` 的软链接。两个端口只监听 loopback，不需要公网放行防火墙。

在已加载环境变量且指定 `FLUENT_DATA_DIR=/var/lib/fluentstudio` 的服务器 shell 中运行：

```sh
node cli.mjs init
node cli.mjs public-key
node cli.mjs setup-token
node cli.mjs smtp-check
```

`public-key` 仅导出 Ed25519 公钥，可复制给客户端构建。`setup-token` 输出首次管理初始化所需的密钥，仅有服务器操作权限的管理员可读取。后台网页不会提供此密钥。

配置宝塔 HTTPS 反向代理后，首次打开管理域名，输入初始化密钥、管理员邮箱和至少 12 位密码。用 Google Authenticator 扫码，输入动态验证码以及邮箱收到的验证码。完成后保存页面只显示一次的 10 个恢复码；初始化令牌被删除，后续无法重复初始化。管理员登录需要密码和 TOTP 或一个未使用的恢复码。忘记密码需要邮箱验证码和第二因素，重置后所有管理会话撤销。

开发调试可设置 `FLUENT_COOKIE_SECURE=false`，同时把 `FLUENT_ADMIN_ORIGIN` 设置为访问后台时的完整 HTTP origin；生产必须使用 HTTPS 与 Secure Cookie。

## 权益与计时规则

- 个人版、专业版：使用数据库中的预付秒数。新注册默认零赠送；后台可调整赠送政策和每个账号的余额。
- 开发者版：按服务器周期重置额度，初始每 86400 秒重置至 3600 秒。两个数都可在管理后台实时修改。周期以首次启用此身份的服务器时间为锚点；未用完的周期额度不累计。额外预付余额保留，在当期额度耗尽后消费。
- 个人版每日签到：以 UTC+8 自然日为准，在每日 00:00 重置领取资格。每次默认增加 1800 秒预付余额，未使用的余额保留；`personalCheckinSeconds` 可在管理后台修改，设为 0 关闭签到。只有当前有效身份为个人版且未停用的账号可领取；同一账号每天只有一条数据库记录，重复或并发请求只增加一次余额。签到先结算已有授权，不创建、不延长、不抢占授权租约。
- 画布编辑权益：专业版、开发者版、旗舰版开放；个人版不开放。API 返回 `capabilities.canvas`，角色到期按服务器当前身份重新判定。
- 旗舰版：服务器返回 `unlimited=true`，不扣时。身份可设到期时间，到期后自动降为个人版，保留预付余额。
- 账号登录、注册、兑换、恢复登录与读取权益不会开启计时。只有用户主动打开客户端的「启用工作空间」总开关后，客户端才调用 `/v1/usage/start` 创建授权会话并开始计时。
- 同一账号同时只有一个授权会话。开启总开关后，以服务器时间结算至关闭总开关或租期到期，包括已启用期间的闲置、最小化和关闭至托盘。关闭总开关会调用 `/v1/usage/stop`，结算并停止租约；此后的权益轮询与过期心跳不会继续扣费。客户端重新启动默认保持总开关关闭，需要用户再次主动开启。
- 原生客户端每次心跳续租，新部署默认租期 15 秒、心跳间隔 5 秒。现有数据库中管理员保存过的租期和心跳设置保留，不会被升级覆盖。掉线最多结算至此前签发租期，之后拒绝授权。客户端停止操作不会让服务器无限扣费。
- 用户只剩少量时间时，租期被裁剪至剩余额度，不会签发超过余额的授权时长。
- 时长计算以数据库的整数毫秒为准，API 秒数字段保留毫秒精度的小数。`hh:mm:ss` 仅是客户端显示格式，不能把显示时取整后的值重新用于授权截止时间，避免尾部不足一秒的额度被提前截断。
- 修改策略前先按旧策略结算现有会话，后续授权读取新策略。所有限额和时间来自服务器，不由客户端常量决定。
- 相同开发者身份码只延长身份有效期，不补满当期额度；防止通过重复兑换刷新周期。跨身份切换会开始新身份周期。
- 修改昵称不会修改登录 ID 或邮箱。登录只接受登录 ID / 邮箱，昵称不能用于登录。

CDK 支持自定义秒数、身份组、身份有效天数、兑换截止时间，单次使用。后台一次最多生成 500 个，完整代码只在创建时返回一次，数据库只保存 HMAC 摘要和掩码，不提供明文回读。兑换与权益变更在同一事务中完成，成功后加入邮件收据队列。可以撤销未兑换 CDK。

## 发布受保护界面

构建端上传 gzip JSON 包 `{version,files:[{path,data(base64)}]}` 后，在服务器运行：

```sh
node cli.mjs publish /opt/fluentstudio/incoming/ui.bundle.gz --remove-source
```

服务器对包进行 AES-256-GCM 加密，使用 Ed25519 签署包含密文哈希、IV、认证标签和版本号的清单。界面私钥、AES 密钥和主密钥留在服务器；包密钥使用服务器主密钥加密保存。原生客户端固定签名公钥并校验密文哈希，运行时解密在内存中进行。

客户端可以在登录前后台预取 `GET /v1/client/ui/manifest?version=版本号` 的签名清单与 `GET /v1/client/ui/bundle?version=版本号` 的加密包，减少首次开启工作空间的等待。两个公开接口共用每 IP 每分钟 30 次限流，只返回签名清单和 AES 密文，不提供密钥或解密后的 HTML/JS。`POST /v1/ui/key` 仍需有效账户与当前在线授权租约；登录但未主动开启工作空间时也不能取得密钥。原有 `/v1/ui/manifest` 和 `/v1/ui/bundle` 继续要求有效授权，兼容原客户端。

服务端文件包括 `master.key`、`ui-signing-private.pem`、`ui-signing-public.pem`、首次设置令牌、`fluent.db` 及 WAL 文件、`ui/<version>/bundle.enc` 和受保护元数据。必须备份整套数据与 `/etc/fluentstudio/service.env`；只备份数据库但丢失主密钥，会无法解密管理员验证器密钥和 UI 密钥。建议用 SQLite `.backup` 或停止服务后一致性备份，不要仅复制正在使用的主数据库文件而漏掉 WAL。

## 邮件、审计与恢复

注册验证码、管理员邮箱验证、密码重置、账户登录提醒、CDK 兑换收据及管理员权益调整通知使用持久化发送队列。失败自动指数退避重试，可在后台查看状态和立即重试；SMTP 错误仅记录错误代码，不输出密码。投递成功后清除邮件正文，保留投递元信息。首次使用后应确认邮箱实际收件，`smtp-check` 只验证 TLS/SMTP 认证。

后台保留权益、策略、CDK、使用会话、管理员安全操作日志。需要紧急撤销后台会话，可通过服务器执行 `node cli.mjs revoke-admin-sessions`。CLI 不提供绕过 TOTP 的公共 HTTP 接口。

## 验证

```sh
npm test
```

测试覆盖 RFC 6238 官方向量、TOTP 重用拒绝、scrypt、邮箱验证、密码重置撤销会话、登录后不开启总开关不计费、主动停止后不再扣费、毫秒额度与截止时间稳定性、并发使用限制、掉线租期结算、开发者周期边界、策略动态变更、身份到期、CDK 单次事务、后台初始化/恢复码/CSRF、界面加密签名和邮件失败重试。

算法参考：[RFC 6238](https://www.rfc-editor.org/rfc/rfc6238.html)、[Node.js Crypto](https://nodejs.org/api/crypto.html)、[Nodemailer SMTP](https://nodemailer.com/smtp)。

## 普通客户端发布

主机 2.14.0、Replay 2.13.0 起，客户端自带完整本地界面。通过 `scripts/publish-client-release.ps1` 发布；CLI 使用 `publish-release ... --bundled-ui`，无需生成或上传加密界面。发布前验证普通安装包、基线摘要和差量重建，上传后完整回读 S3 数据，最后登记签名版本并切换通道。详见 `docs/CLIENT-RELEASE-PROCEDURE.md`。

## 2.5.1 起的旧客户端兼容

发布包保存在私有 S3 兼容桶，连接信息只从服务器 `/etc/fluentstudio/service.env` 读取：`FLUENT_S3_ENDPOINT`、`FLUENT_S3_BUCKET`、`FLUENT_S3_REGION`、`FLUENT_S3_ACCESS_KEY_ID`、`FLUENT_S3_SECRET_ACCESS_KEY`。示例端点为 `https://cn-nb2.rains3.com`，桶 `fluentstudio`。环境文件权限保持 `0600`，不要把此文件或 S3 凭据放入客户端、源码交付包、日志。

发布顺序为：先构建保护客户端及同版本云端 UI，再执行 UI 发布，最后上传 EXE 安装程序并选择 LTS 通道：

```sh
node cli.mjs publish /opt/fluentstudio/incoming/ui.bundle.gz --remove-source
node cli.mjs publish-release /opt/fluentstudio/incoming/FluentStudio-2.5.1-LTS-win-x64-Setup.exe --version 2.5.1 --notes-file /opt/fluentstudio/incoming/release-notes.txt
```

正式下载文件为 Windows 原生 EXE 安装程序，发布器兼容既有 ZIP 版本。EXE 必须以 MZ 开头，末尾包含固定 80 字节描述：32 字节零填充 ASCII `FLUENT_STUDIO_SETUP_V1`、uint64LE 内部 ZIP 偏移、uint64LE ZIP 长度、32 字节原始 ZIP SHA-256；偏移加长度必须等于文件总长度减 80。上传前流式校验内部 ZIP 的 SHA-256，同时计算完整 EXE 的 SHA-256。

发布器使用 AWS SDK v3 分片流式上传，并从 S3 读回校验完整文件 SHA-256；完成后才把签名版本记录写入数据库并切换 LTS 指向。安装包最大 1 GiB，与客户端更新器上限一致；追加 `--no-activate` 只登记就绪版本，随后可在管理员后台「LTS 版本发布」切换。相同版本不可覆盖；2.5.0 及以后的云端 UI 也不可覆盖，完全相同的 UI 包重复发布为幂等操作。更新内容时应增加版本号。

公开启动接口不要求账号登录：`GET /v1/client/releases/latest?platform=win32&arch=x64&channel=lts` 无版本时返回 204，有版本时返回 `{payload,signature}`。签名由固定的 UI Ed25519 私钥生成；payload 包含版本、平台、通道、API 代理下载 URL、完整下载文件的 SHA-256、大小、毫秒时间戳、更新说明和 `packageFormat:'installer'`（兼容旧值 `zip`）。`GET /v1/client/releases/download?version=版本` 从私有桶流式代理，支持 HEAD 与单区间 Range；安装程序以 `.exe` 文件名和 `application/vnd.microsoft.portable-executable` 类型返回，客户端不会取得 S3 访问密钥或私有对象 URL。管理员可停用或重新选择既有发布记录。已安装更高版本的客户端不会因为通道回退而自动降级。

「客户端公告」支持同时管理多条，默认隐藏。标题最多 120 字，正文原文最多 20000 字；正文可选择纯文本、Markdown 或 HTML，CSS 可选。纯文本保留换行，Markdown 在服务端转换为经过过滤的 HTML，原文保留供后台再次编辑。后台通过沙箱预览实际排版，不在空正文或未填写 CSS 时显示占位提示。登录后的客户端通过 `GET /v1/client/announcements` 按账号或身份组读取有效公告，可记录每账号每公告一次的阅读及身份领取。兼容启动接口 `GET /v1/client/announcement` 返回最新启用、未超期、面向所有人且不附带身份领取的签名公告，不再只读取固定的 main 记录；没有符合条件的公告时返回 204。每次保存增加修订号，通过 `expectedRevision` 防止管理会话互相覆盖；后台修改与预览均需要管理员登录、来源和 CSRF 校验，修改写入审计。

版本发布列表允许修改现有版本的更新说明。后台用旧说明作并发检查，保存后重新签署发布清单；版本号、安装包对象与 SHA-256 保持原值，已安装客户端在下一次更新检查时读取新说明。

后台「节日礼物」页的全体发放开关首次创建时为关闭。管理员也可搜索账号并单独发放；每次单独发放生成独立记录，即使账号处理过之前的礼物也会再次出现。客户端已登录后读取 `/v1/client/gifts/pending`，拆开或跳过时向 `/v1/client/gifts/ack` 确认本次记录。仅管理员 API 可以修改开关或发放账号，相关写入会进入审计日志。

`node cli.mjs s3-check` 仅在 `_fluentstudio_checks/` 随机对象上执行上传、读取校验及删除，不修改任何已有发布对象。升级服务器可使用 `deploy/upgrade-cloud.sh 源码.tar.gz`；脚本先保护备份 SQLite、一致性数据、环境与密钥，再更新依赖并重启两个独立服务，不重置管理员或账号。

S3 实现参考：[AWS SDK v3 S3 示例](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/javascript_s3_code_examples.html)、[分片上传库](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/Package/-aws-sdk-lib-storage/)。

## 2.5.2 官方网站与每日签到

网站由独立 `site.mjs` 进程提供，默认静态目录 `../site/public`，生产用 `FLUENT_SITE_DIR=/opt/fluentstudio/website/public`。`FLUENT_SITE_API_BASE` 默认 `http://127.0.0.1:32100`，所有账号请求仅代理到受控 API 地址。`FLUENT_SITE_ORIGIN` 默认 `https://fluent.shamirocloud.cn`。网站服务不提供管理员接口、GSI、使用开关或 UI 密钥接口。宝塔单独配置 HTTPS 反向代理到 `127.0.0.1:32102`，参考 `deploy/nginx-example.conf`。

浏览器先读取 `GET /portal-api/session`，获得 `csrf`、`authenticated`、当前用户、用量、策略、能力和签到状态。所有修改请求必须带本站 `Origin` 及 `X-CSRF-Token`；登录、注册验证和退出后会轮换 Cookie 与 CSRF。生产 Cookie 为 `__Host-fluent_portal`，使用 Secure、HttpOnly、SameSite=Lax、Path=/，不指定 Domain。Cookie 只含随机标识和服务器 HMAC；API Bearer Token 经 AES-GCM 加密后只保存在 `site_sessions`，不会返回给网页或存入浏览器本地存储。密码重置撤销底层会话后，网站会话自动失效。

网站账号接口为 `POST /portal-api/auth/register|login|verify|resend|forgot|reset|logout`，对应原 API 字段；修改昵称 `PATCH /portal-api/profile {nickname}`，兑换 `POST /portal-api/redeem {code}`，签到 `GET/POST /portal-api/checkin`。网站登录与退出只管理自己创建的会话，不撤销桌面 Token，也不启动、停止或延长桌面租约。查询余额仅结算实际已存在的桌面使用，不会创建使用记录。

团队空间分享链接为 `https://fluent.shamirocloud.cn/workspace/invite?code=邀请码`，旧版 `/?workspace=邀请码` 自动跳转到专用邀请页。公开只读接口 `GET /v1/workspace/invitations/:code`（网站 BFF 对应 `/portal-api/workspace/invitations/:code`）只返回 `{workspace:{id,name,avatar,passwordEnabled,syncReady,memberCount,memberLimit,full}}`，不公开成员列表、账号、密码摘要或配置数据。邀请页沿用官网登录 Cookie 与 CSRF，登录、注册和邮箱验证后保留邀请，必须由本人点击「同意并加入」才发送 `POST /portal-api/workspace/join {code,password?}`，加载页面或认证不会创建成员关系或计时租约。

公开接口：`GET /portal-api/plans` 从服务器读取版本权益；`GET /portal-api/status` 检查服务；`GET /portal-api/release` 返回版本摘要，无版本时 204；`GET /portal-api/download` 跳转到 API 生成的临时 S3 下载链接。`GET /v1/client/releases/download-link` 返回 `{version,url,expiresAt,size,sha256,filename}`，私有对象链接有效 300 秒，无当前安装版本时 204。这里不提供 S3 秘密密钥。

原生更新器可使用 `GET /v1/client/releases/download-link?version=已验证的版本号` 获取该安装包的 S3 直连地址，返回的版本、大小和 SHA-256 必须与已验证签名清单匹配。指定版本可读取仍启用的既有 EXE 或兼容 ZIP，不会因当前 LTS 已更新而换成别的文件；不存在或已停用版本返回 404，无效/重复版本参数返回 400。无 `version` 时仍只提供当前 LTS 的 EXE，供网站使用。旧 `/v1/client/releases/download?version=...` 保留 200/206 流式代理，兼容旧客户端，签名清单和旧发布记录不改写。

部署命令：`FLUENT_APPLY_252_POLICY=1 bash deploy/upgrade-cloud.sh cloud-source.tar.gz website-public.tar.gz`。网站压缩包直接包含 `index.html`、脚本、样式及 `assets/`。脚本先备份数据库、环境、密钥和三个程序，再使用旧代码结算全部活动租约，将开发者策略调整为 3600/86400，并更新三个独立服务；周期已用量、额外余额、管理员和会话保留。该策略迁移开关只应在明确要求这次策略变更时使用，日后普通升级省略即可。

## 2.5.4 按账号隔离的配置云同步

存量和新账号默认 `enabled=false,decidedAt=null`，仅在本人首次确认后开启。`GET/PATCH /v1/sync/state` 读取或保存账号偏好；网页使用同名 `/portal-api/sync/state` BFF，保持登录、Origin 和 CSRF 校验。关闭同步保留已有快照，但不再签发文件读取地址或允许上传提交。同步开关、读取和提交均不会创建或改变使用时长租约。

`POST /v1/sync/prepare` 接收 `{baseRevision,deviceId,clientVersion,files:[{path,sha256,size}]}`；仅允许 `settings.json` 以及安全相对路径 `uploads/...`，必须包含设置文件，最多 1000 个文件、总计 512 MiB。设置文件最大 16 MiB，单个素材最大 64 MiB。客户端负责排除账户凭据、GSI Token 和缓存，设置内容在 API 中保持不透明。只有这个准备接口将 JSON 请求上限放宽到 1 MiB；其他接口仍为 64 KiB。

返回 `{uploadId,baseRevision,expiresAt,uploads:[{path,url,headers}]}`。已在 S3 中通过大小和校验值验证的相同内容无需重复上传，因此 uploads 可以是子集或空数组。文件本体直接 PUT 到私有 S3 的 `users/<账号UUID>/config-sync/v1/assets/<sha256>/<filename>`；请求必须使用返回的 Content-Type、Content-Length、x-amz-meta-sha256 和 x-amz-checksum-sha256。上传地址有效 15 分钟，S3 拒绝内容与 SHA-256 不符的上传。

`POST /v1/sync/commit {uploadId}` 仅通过 HEAD 验证 S3 确认的实际 SHA-256 和长度，不下载或中转用户文件。提交要求登录仍有效、同步仍开启、偏好版本和基础 revision 未变化；并发更新返回 409。成功后 API 将小型元数据 manifest 写入独立 S3 快照目录，再原子更新 SQLite 指针；数据库仅保存偏好、指针、文件数量、大小和待提交清单。登录撤销、关闭后重开或并发提交不会覆盖已提交快照。

`GET /v1/sync/snapshot` 完整缓冲并校验 S3 上的小型 manifest 后返回 `{revision,updatedAt,deviceId,clientVersion,expiresAt,files:[{path,sha256,size,url,headers}]}`，文件 GET 签名有效 5 分钟。客户端从 S3 直连下载并核对完整文件 SHA-256 后再应用。API 没有文件二进制代理或回退通道。

后续普通升级运行 `FLUENT_APPLY_252_POLICY=0 bash deploy/upgrade-cloud.sh cloud-source.tar.gz website-public.tar.gz`，保留现有账号、余额、周期额度及同步偏好，不再执行旧版额度迁移。
