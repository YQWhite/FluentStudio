# Fluent Studio online contract

Production API: https://fluentapi.shamirocloud.cn
Production admin: https://fluentadmin.shamirocloud.cn
Separate processes: cloud API 127.0.0.1:32100; cloud admin 127.0.0.1:32101.

## Entitlements
Four tiers: personal, professional, developer, flagship (个人版、专业版、开发者版、旗舰版).
All limits and periods are controlled by server policy, never hardcoded authoritative limits in the client.
Initial developer policy: 21600 seconds per 86400 seconds. Flagship is unlimited.
Personal/professional use prepaid seconds. A new registration receives no automatic credit.
Developer prepaid top-ups are extra credit after the current recurring quota. Unused recurring quota does not roll over.
Only explicit UI master ON starts a metered session; login, redeem, restoration and entitlement sync never start billing. One active lease per account. Offline operation fails closed after the server-issued short lease.

## Public API (JSON)
- POST /v1/auth/register {loginId,email,nickname,password}: send email challenge.
- POST /v1/auth/verify {email,code}: verify registration, return {token,user}.
- POST /v1/auth/login {loginId,password}: return {token,user} (login ID or email, not nickname).
- POST /v1/auth/resend {email}: registration challenge resend.
- POST /v1/auth/forgot {email}: send password reset challenge; neutral response.
- POST /v1/auth/reset {email,code,password}: reset password and revoke sessions.
- POST /v1/auth/logout: bearer token.
- GET /v1/me: {user,usage,policy}.
- PATCH /v1/me {nickname}: update display name independently.
- POST /v1/redeem {code}: atomic single-use redeem; send email receipt; return {user,usage,policy}.
- POST /v1/usage/start {deviceId}: return {user,usage,policy}.
- POST /v1/usage/heartbeat {leaseId}: same shape.
- POST /v1/usage/stop {leaseId}: stop and settle.

user: {id,loginId,email,nickname,tier}; usage: {allowed,unlimited,remainingSeconds,totalSeconds,sessionUsedSeconds,resetAt,leaseId,leaseExpiresAt,serverNow,reason?}; timestamps epoch milliseconds, durations seconds.
policy includes developer quota/period and lease settings. All usage fields are server-derived.
No credit / competing lease returns structured response with usage.allowed=false (402/409 permitted); local bridge preserves error code and state.

## Protected UI publication
Build emits cloud-ui/ui.bundle.gz: gzip JSON {version,files:[{path,data(base64)}]}.
Server publish CLI encrypts AES-256-GCM and signs manifest with Ed25519. Private keys stay server-side.
- GET /v1/ui/manifest?version=2.2.0 => {payload:{version,sha256,iv,tag,size},signature(base64)}.
- POST /v1/ui/key {version,leaseId} => {key(base64)}.
- GET /v1/ui/bundle?version=2.2.0 with bearer and X-Fluent-Lease header => encrypted bytes.
The legacy private endpoints require a valid active authorized lease; manifest can use X-Fluent-Lease as well.
2.2.1 adds public `/v1/client/ui/manifest` and `/v1/client/ui/bundle` for signed ciphertext prefetch, without any decryption keys. Only unique HUD chunks live in the cloud bundle. The resident management graph is separately encrypted in the client and decrypts using a key compiled into native bytecode. It cannot decrypt the cloud HUD.
Local native bridge pins signing public key, verifies signature and ciphertext hash, decrypts only in memory.

## Local bridge UI contract
GET /api/account => {user:null|user,usage:null|usage,policy,cloudConfigured,usageEnabled,error?}.
POST /api/account/register|verify|login|resend|forgot|reset|redeem|logout; PATCH /api/account/profile.
Tokens never enter renderer/localStorage; native bridge persists encrypted using Electron safeStorage.
POST /api/account/start and /stop for explicit session start/stop. Login/verify/redeem/restore never auto-start.
All control states use the same mounted React Studio with account portal dialogs; no page navigation or separate login shell in 2.2.1. GET /, /account, /overlay and /preview share its entry; capture routes render transparent until authorized.
GET /api/account, readonly /api/settings and /api/health remain available. Control sockets receive settings/status; game data, output sockets, settings mutations and GSI remain gated by a valid enabled lease.
On authorization loss native main closes desktop overlay layers and stops game data. React capture renderer unmounts all HUD and workers; control Studio remains mounted.
Account React state polls local bridge every second. Native bridge refreshes server entitlements every 2 seconds even with master OFF and renews active leases using server heartbeat policy. Sync never creates a usage session.
Encrypted HUD ciphertext is cached on disk; its key is never persisted. Resident management graph is decrypted once in native memory and never downloaded at login.

## Ownership during implementation
- Cloud agent: cloud/** only (API/admin/core/tests/deploy examples).
- UI agent: src/** and client/bootstrap/** only.
- Build agent: scripts/protect*, scripts/compile*, scripts/verify-protection*, client/config*, build-online* and one-click .cmd/.ps1 only. Do not change root package.json; report required dependencies.
- Main agent: server/**, electron/**, root package.json, docs, deployment and integration.
