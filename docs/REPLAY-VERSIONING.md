# 主端与 Replay 独立发布

主端程序版本来自 `package.json`，Replay 程序版本来自 `replay-version.json`。两者不需要保持相同。GitHub Actions 仍验证两个安装包，构建 Replay 并不等于发布或要求用户升级 Replay。

主端继续使用 `lts` 下载与更新通道；Replay 使用 `replay` 通道。Replay 的云端界面固定为 `<Replay版本>-replay`，例如 `2.12.2-replay`；主端仍使用自身版本。独立界面标识可以避免两个程序恰好使用同一版本号时互相覆盖资源。既有 Replay 的旧界面与更新记录继续保留。

## 服务器判断兼容

- `GET /v1/client/replay-compatibility`：读取当前服务器支持的回放控制协议与配置格式。
- `POST /v1/client/replay-compatibility`：提交两个客户端的描述，得到兼容结论。
- 已有 `/v1/desktop/replay-network` 配对请求携带自身描述；服务器在设备发现、配对和续报时重新判断，只有兼容组合才发放配对方案。运行中检测到不兼容时，新客户端会断开配对并提示更新不兼容的一端。

公开比较请求示例：

```json
{
  "main": { "version": "2.12.6", "protocol": 1, "settingsSchema": 2 },
  "replay": { "version": "2.12.2", "protocol": 1, "settingsSchema": 2 }
}
```

该组合返回 `compatible: true`。同版本号也可能因为协议不同而不兼容；不同版本号只要控制协议和配置格式兼容即可配对。目前支持控制协议 1、配置格式 2。旧客户端没有上报描述时，按现有协议 1 / 配置格式 2 兼容处理，因此已发布的 Replay 2.12.1 不需要仅因主端升级而更新。以后破坏协议兼容性时必须更新服务器策略和客户端描述，不能只提高程序版本号。

原有账户、设备身份、配对码和传输校验继续生效。兼容检查只判断功能格式，公开比较接口不会建立配对、签发身份或开启计时。

## 发布流程

仅主端功能变化时，只更新 `package.json`、锁文件和主端更新说明，构建并发布主端。保持 `replay-version.json` 不变，不发布 Replay。

Replay 自身需要更新时，单独提高 `replay-version.json`，写入 `docs/UPDATE-REPLAY-<版本>.txt`，然后执行：

```powershell
node scripts/protect.mjs --replay --release-only
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/protect-publish.ps1 -Channel replay
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/publish-client-release.ps1 -Channel replay
```

必须先发布对应通道的云端界面，再发布安装包。现有主端发布命令不带 `-Channel`，默认保持 `lts`。
