# ISRC LLMAPI 每日签到（Chrome 扩展）

针对 [https://llmapi.isrc.ac.cn/profile](https://llmapi.isrc.ac.cn/profile) 的 Chrome Manifest V3 扩展：支持**后台自动每日签到**、**实时余额展示**，以及**签到失败 / 登录过期时的桌面通知与一键补登录引导**。

## 功能特性

- **每日自动签到（北京时间 UTC+8）**：Chrome 启动、扩展安装/更新、以及跨日后自动在后台执行签到，当天已签到自动跳过，不会重复提交。
- **实时余额查询**：弹窗打开时自动读取最新剩余余额与已消耗额度（按站点 `/api/status` 货币配置自动换算），签到成功后也会立即同步刷新余额；支持手动点击“刷新余额”。
- **签到失败与补登录提醒**：
  - 登录过期（HTTP 401 / 403 / `AUTH_UNAUTHORIZED`）或触发安全验证时，立即停止无效重试，扩展图标显示红色 `!`，并弹出持久桌面通知提醒补登录。
  - **点击桌面通知**或弹窗内的**「前往网站补登录」**按钮，即可直接跳转至 `https://llmapi.isrc.ac.cn/profile` 完成登录。
  - 网络波动、限流或 5xx 故障最多自动重试 3 次（1 分钟、5 分钟、30 分钟）。
- **低权限与隐私保护**：仅请求 `https://llmapi.isrc.ac.cn/*` 主机权限与 `alarms`、`storage`、`notifications` 权限；复用浏览器已有登录态，不读取密码，不持久化保存访问令牌，不向第三方发送数据。

## 安装步骤

1. 克隆或下载本仓库到本地固定目录（加载后请勿移动或删除该目录）：
   ```bash
   git clone https://github.com/Xlawy/isrc-llmapi-auto-checkin.git
   ```
2. 在 Chrome 地址栏打开 `chrome://extensions`。
3. 开启右上角的 **「开发者模式」**。
4. 点击左上角 **「加载已解压的扩展程序」**，选择包含 `manifest.json` 的项目目录。
5. 确保当前 Chrome 配置文件已登录 `https://llmapi.isrc.ac.cn/profile`（未登录时插件会自动提示前往补登录）。
6. 建议将扩展固定到浏览器工具栏，随时查看实时余额与签到状态。

## 接口说明

基于 `llmapi.isrc.ac.cn`（New API `v1.0.0-rc.52`）实际接口核对：

- `POST /api/user/auth/refresh`：使用登录 Cookie 换取短期 `access_token`。
- `GET /api/user/checkin?month=YYYY-MM`：查询当日是否已签到（`stats.checked_in_today`）及奖励记录。
- `POST /api/user/checkin`：执行当日签到，返回 `quota_awarded`。
- `GET /api/user/self`：查询当前账号信息、实时剩余额度（`quota`）与已消耗额度（`used_quota`）。
- `GET /api/status`：读取站点额度换算单位配置（`quota_per_unit`、`quota_display_type` 等）。

## 运行测试

需要 Node.js 22+（无任何第三方依赖）：

```bash
npm test
```
