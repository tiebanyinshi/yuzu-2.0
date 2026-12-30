# 包房钟控 APK（小为智能面板专用 · 云端联动与在线自更新）

包名 `com.tangqi.roompanel`，面向小为（品为道 povodo）7 寸墙面智能面板（`1024 × 600` · 显示区 `155 × 88 mm` · 典型 1GB 内存 / 8GB 存储）。

与客房电视上的对客按摩双 APK（[`../android-room-terminal/README.md`](../android-room-terminal/README.md)）部署在不同硬件上，互不冲突；也与通用收银外壳「柚子门店」（[`../docs/STORE_APPS.md`](../docs/STORE_APPS.md) 第 3 节）分工独立。

## 1. 为什么用方案 A（纯原生轻量引擎）

- **体积极小、内存极低**：零 GeckoView、零第三方 `.so`（32 位 / 64 位通用），安装包约 `500 KB`，前台 + 后台语音守护总运行内存约 `30 MB`，在 1GB 内存的小为面板上不闪退、不抢占小为原厂语音和灯控。
- **不抢占桌面**：`AndroidManifest.xml` 不注册 `HOME` 桌面，小为桌面只需嵌入一个「包房钟控」入口图标（可跳过小为自带刷卡弹窗直达）。点击右上角「返回小为」或返回键退至后台，小为原厂灯控与语音照常使用。
- **后台语音守护**：退回小为灯光/空调页或进入睡眠屏保后，`ClockMonitorService` 前台守护服务照常每 20 秒同步 `/api/room-terminal`（凭 1 年期设备钥匙 `yuzu_panel_device` 自动顺延心跳，免账号登录且断网/改密不掉绑），并准时播报 4 个语音节点：
  1. **上钟**：技师刷卡或输工号 + 当面填客人手牌核对后播报；
  2. **加钟**：单钟 / 双钟 5 秒可撤销确认后播报；
  3. **距离下钟 5 分钟（严格只提醒一次）**：按 `(sessionId, plannedEndMs)` 持久化去重，加钟顺延后自动重新计一次；
  4. **到点下钟**：倒计时归零自动播报，支持下钟 5 秒撤销。
- **平滑覆盖上一版**：沿用与 `v1.0.0` 相同的包名 `com.tangqi.roompanel` 与发布签名密钥（`yuzu-terminal-release.jks`），可直接覆盖安装，自动从旧版离线演示模式切换为正式服原生云端联动。

## 2. 一次预装、终身云端在线更新（不再找厂商装机）

把 `v2.0.0` 交给面板厂商批量装机一次并开启一次更新权限后，之后所有日常改动和 APK 迭代都在云端完成，分三层生效：

| 层级 | 云端入口 | 生效方式 | 适用场景 |
| --- | --- | --- | --- |
| 第 1 层：业务实时接口 | `/api/room-terminal/*` | 5 秒前台 / 20 秒后台自动同步 | 康美养生与钟房派钟、加钟算价、一键呼叫服务、房间与技师资料变更（零发版） |
| 第 2 层：云端热配置与热页 | `/apps/room-panel/config.json` | 每 60 秒自动静默拉取生效，零点击 | 调整提醒提前分钟数、语音总开关、4 节点话术模板、呼叫按钮文案、OTA 巡检频率、必要时切兼容云端热页（带白屏自动回退原生） |
| 第 3 层：云端 APK 在线自更新 | `/apps/room-panel/latest.json` | 启动/回到前台及默认每 15 分钟自动巡检；后台校验 SHA-256 与同发布签名证书 | 改动原生界面、音频或新硬件能力：Android 12+ 首次自更新确认成为自身安装来源后，后续版本房间空闲时免点击静默自升；Android 7–11 装机配置 Device Owner（`dpm set-device-owner com.tangqi.roompanel/.PanelDeviceAdminReceiver`）亦可免点击静默自升，未配置时顶栏弹出金色「立即升级」并在前台连续空闲 2 分钟后一键确认 |

安全与防误装机制：
- 仅在 `https://` 正式源启用云端 OTA 下载，禁止跨源重定向；
- 安装前逐项校验包名 `com.tangqi.roompanel`、更高 `versionCode`、安装包 SHA-256 与同发布签名证书；
- 撤回保护（`PanelLogic.keepStagedOta`）：若云端回退或撤下 `latest.json`，面板下次巡检立即丢弃已下载缓存包、绝不误装；
- 升级过程绝不打断正在上钟的服务（仅房间无进行中钟单时自动触发），升级完成后 `BootReceiver` 自动重启后台守护服务，不掉房号绑定与会话。

## 3. 本地单元测试、打包与云端发布

### 3.1 只跑纯 JVM 单元测试（不需 Android SDK）

```bash
bash android-room-panel/build-apk.sh --check
```

覆盖：ISO-8601 时间解析、金额与倒计时、同源地址校验、Set-Cookie 解析、4 节点语音触发与去重、话术模板替换、OTA 安全校验与撤回丢弃策略。

### 3.2 打包与签名（需本地发布签名密钥）

发新版前，先在 `AndroidManifest.xml`、`PanelConfig.java`、`build-apk.sh` 三处同步递增 `VERSION_NAME` 与 `VERSION_CODE`（例如 `2.0.1` / `200100`），然后运行：

```bash
YUZU_APK_KEY_PASS="<发布密钥口令>" \
  RELEASE_NOTES="优化加钟提示与语音节奏" \
  COPY_TO_DOWNLOADS=1 \
  bash android-room-panel/build-apk.sh
```

说明：
- **签名私钥只留在本机授权目录**（默认 `~/.android-dev-tools/keys/yuzu-terminal-release.jks`，可用 `YUZU_APK_KEYSTORE` 覆盖），口令只走环境变量 `YUZU_APK_KEY_PASS`，绝不提交进 Git。
- 7 条品牌女声音频复用仓库中已跟踪的 `demos/tangqi-room-panel/audio/*.m4a`，构建时自动以 `ZIP_STORED`（未压缩）打进 APK。
- 构建自动输出 `android-room-panel/dist/tangqi-room-panel-v<版本>-native-universal.apk`、`latest.json` 与 `config.json`（均在 `.gitignore` 中，不进 Git）。

### 3.3 一键云端原子发布（不再找厂商）

遵守 [`../docs/STORE_APPS.md`](../docs/STORE_APPS.md) 第 6.1 节「先放安装包、最后换清单」：

```bash
# 发布到本机目录（如本地挂载的 app-downloads）
bash android-room-panel/publish-ota.sh /path/to/app-downloads

# 或直接通过 SSH 原子发布到门店服务器
bash android-room-panel/publish-ota.sh root@your-server:/srv/yuzu/app-downloads
```

发布成功后：
1. 门店系统 `/apps/room-panel/latest.json` 与安装包自动对外提供（`no-store` / `no-cache`）；
2. 公共下载页 `/download` 自动展示「包房钟控（小为智能面板）」卡片与扫码下载；
3. 各包房小为面板 15 分钟内自动下载校验新版并在空闲时升级（或点顶栏金色「立即升级」按钮一键完成）。

## 4. 首次厂商装机与现场设置清单

1. **批量预装**：将 `包房钟控-v2.1.4-小为面板通用云端联动版.apk` 交给小为厂商批量覆盖安装，在小为桌面放置一个「包房钟控」入口图标并关闭小为自带刷卡拦截弹窗。
2. **一次性开启在线更新权限与免点击静默更新**：
   - Android 12+：在面板上开启一次「允许包房钟控安装未知应用」，完成第 1 次云端自更新建立自身安装来源后，后续版本即在房间空闲时全自动免点击静默自升（可在 5 连击诊断弹窗核对「静默更新：已就绪 ✓」）；
   - Android 7–11（如需免点击静默更新）：装机阶段通过 ADB 执行一次 `adb shell dpm set-device-owner com.tangqi.roompanel/.PanelDeviceAdminReceiver`；未设置 Device Owner 时仍可开启未知来源安装权限后一键确认升级，无需再找厂商装机。
3. **免账号 6 位设备码后台绑定**：打开「包房钟控」后屏幕自动大字显示 6 位设备码（每 15 分钟自动更新）。管理员在电脑或手机后台「包房终端 → 免登终端设备」输入该 6 位设备码并选择对应房号（如 `S301`）完成绑定，面板 4 秒内自动进入并永久免登（从 v2.0.0 升级且旧登录仍有效的设备会自动无缝转为 1 年期设备钥匙）。
4. **隐藏管理入口**：屏幕左上角 2.5 秒内连点 5 下（或按菜单键），可查看版本号/配对状态/内存/架构/更新状态、手动触发检查云端更新、重新领设备码或切换服务器地址。

## 5. 架构与接口对齐

- 免登设备配对接口：`GET /api/room-terminal/panel-device`、`POST /api/room-terminal/panel-device/enroll`、`POST /api/room-terminal/panel-device/adopt`（独立 Cookie `yuzu_panel_device`，365 天顺延，仅限 `/api/room-terminal/*`）。
- 业务接口：`GET /api/room-terminal`、`GET /api/room-terminal/technician`、`POST /api/room-terminal/sessions/:id/{start,extend,finish}`、`POST /api/room-terminal/calls`、`POST /api/room-terminal/calls/:id/cancel`。
- 联动规则与加锁口径见 [`../docs/ROOM_TERMINAL.md`](../docs/ROOM_TERMINAL.md) 与 [`../docs/STORE_APPS.md`](../docs/STORE_APPS.md)。
