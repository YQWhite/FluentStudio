# 账户资料与团队头像修复

日期：2026-12-26。

## 修复内容

- 侧栏与账户浮窗显示官网提供的个人头像。打开浮窗会刷新账户资料；头像加载失败时回退为昵称首字。
- 加入团队空间后，侧栏与浮窗顶部显示团队头像、名称和同步状态，保留当前个人账号信息。退出后恢复个人头像；未设置团队头像时显示团队图标。Replay 保持个人账户与设备身份。
- 管理账户与退出登录使用等宽两列、相同高度及图标位置。长语言文案在按钮中截断，完整文字保留在标题提示中。
- 旧配置恢复改为默认折叠的“旧配置备份”，与当前同步状态分开显示。备份独立保留，恢复仍需用户操作，并且只能写入当前个人配置；团队内恢复按钮禁用。
- 恢复反馈为“已恢复本地配置”，不声称该操作已经完成云同步。

问题定位时，本机当前配置归属与登录账号一致，云同步元数据已有成功记录；账号接口也已返回头像。头像缺失来自界面未渲染图片，旧提示则来自保留的历史备份。没有将历史备份自动导入或上传，也没有修改生产账号资料。

## 验证

- 客户端完整回归 658/658 通过，无失败或跳过，见 test-results/account-fix-client-final.log。
- 后续团队头像补充检查 10/10 通过，覆盖头像加载与失败回退、资料刷新、按钮几何对齐、团队加入/退出后的头像与名称切换、历史备份默认折叠及团队内恢复禁用，见 test-results/account-fix-team-profile.log。
- 类型、两套前端构建与六语言目录检查通过；5636 条固定文案，全部目录缺失为 0，见 account-fix-build.log 与 account-fix-i18n.log。
- 修正两个既有测试的清理顺序，先关闭浏览器和服务，再移除临时目录，避免录音维护任务读到已删除的测试目录。没有跳过业务断言。
- 本次没有启动桌面测试窗口，桌面人工检查由用户进行。云端不需要更新，客户端安装包没有发布，仓库没有推送。

## 安装包

主机：`C:\Users\WWC\Desktop\FluentStudio\源码\build-open-source\studio\releases\Fluent-Studio-2.13.5-open-source-win32-x64-Setup.exe`

SHA256：`092af2d2ddc23532521a8d9281ce3bd7bda9ea7f72984ba585bf1f381737c7d4`；250030277 字节。

Replay：`C:\Users\WWC\Desktop\FluentStudio\源码\build-open-source\replay\releases\Fluent-Studio-Replay-2.12.5-open-source-win32-x64-Setup.exe`

SHA256：`9e8509a86432d53e47d3dd68fabd2831edb23a5dfad85af6fce61b80623cab73`；331428026 字节。

两种安装包的标准 ASAR、资源与安装器摘要均校验通过，见各自 build-open-source 目录的 verification.json。
