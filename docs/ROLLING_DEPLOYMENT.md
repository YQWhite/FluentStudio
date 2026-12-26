# 后端无中断更新

部署脚本：`cloud/deploy/rolling-update.py`。采用不可变版本目录、新旧实例切换、Nginx 平滑重载和请求排空。API、官网及管理后台共用现有数据库、会话密钥和存储配置。

1. 准备带完整模块清单和摘要的三个后端组件；不包含服务器密钥、数据库或客户端发布包。
2. 将新版本展开到 `/opt/fluentstudio/releases/<buildId>`，安装生产依赖并校验入口。
3. 新实例在未接入流量的端口启动，全部 `/healthz` 必须返回相同 buildId。
4. 更新这三个服务的代理目标，先执行 `nginx -t`，再重载；任何失败恢复原代理。
5. 等待本机三个 HTTPS 入口全部返回候选 buildId；Nginx reload 是异步操作，允许旧 worker 在切换期间短暂返回旧版本。校验通过后才启用新实例的开机启动。
6. 等旧 Nginx worker 处理完请求再关闭旧应用。长请求未结束时保留旧实例，不强制断开。

API、官网及后台收到 SIGTERM 后停止接收连接，等当前响应完成再关闭数据库和后台任务。回放配对码、配对计划和失败计数使用 SQLite 事务及现有加密工具保存，滚动期间由两个实例共享。HTTP 会话、邮箱验证和同步上传状态继续使用原有数据库。

## 使用

脚本需要服务器 root 权限、现有 Node/npm、Nginx 和 fluentstudio 服务账户。保持 `/etc/fluentstudio/service.env` 与 `/var/lib/fluentstudio` 的现有权限。

```sh
python3 rolling-update.py backend.tar.gz --revision build-20261226-example --dry-run
python3 rolling-update.py backend.tar.gz --revision build-20261226-example
```

首次接入由原 32100/32101/32102 端口切换到 blue；以后在 32200–32202 与 32300–32302 两组 loopback 端口间交替，不对公网新增监听。

当前实例和回滚日志位于 `/var/lib/fluentstudio/deploy`，权限 0700。每个版本的清单保存原代理配置和原服务信息。回滚同样先启动并检查旧实例，再切换代理：

```sh
python3 rolling-update.py --rollback /var/lib/fluentstudio/deploy/journal-<buildId>.json
```

部署不调用客户端发布接口，不变更 LTS 或 Replay 的发布指针。服务健康检查与客户端版本更新彼此独立。

部署器完整继承现有实例的 EnvironmentFile 顺序，并转义内联环境值中的百分号。旧回滚日志不能覆盖其后完成的新部署。本机逻辑检查可运行 `python cloud/deploy/test_rolling_update.py`，服务器运行同一套检查。

## 兼容

新客户端不调用计时、启动授权或云端界面下载。已发布客户端需要的旧接口只返回不限量兼容结果，不记录或扣减用量；旧签名界面资源保留给这些版本。新接口和新界面不展示账户分级。数据库历史字段暂时保留，以支持已有会话、历史记录和部署回滚。
