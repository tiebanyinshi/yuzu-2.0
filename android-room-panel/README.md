# 包房钟控 APK（小为智能面板专用 · 云端联动与在线自更新）

包名 `com.tangqi.roompanel`，面向小为（品为道 povodo）7 寸墙面智能面板（`1024 × 600` · 显示区 `155 × 88 mm` · 典型 1GB 内存 / 8GB 存储）。

与客房电视上的对客按摩双 APK（[`../android-room-terminal/README.md`](../android-room-terminal/README.md)）部署在不同硬件上，互不冲突；也与通用收银外壳「柚子门店」（[`../docs/STORE_APPS.md`](../docs/STORE_APPS.md) 第 3 节）分工独立。

## 1. 架构定位（v2.2.0：轻量化云端热页外壳 + 60 秒空闲静默热刷 + 原生断网兜底）

- **体积极小、零 GeckoView 负担**：零 GeckoView、零第三方 `.so`（32 位 / 64 位通用），安装包约 `500 KB`。默认加载服务端随版本自动提供的轻量化高兼容云端热页（`/room-panel/index.html`，纯标准 Flexbox + ES5 脚本，无 `oklch`/`@layer`/`dvh`），兼容 Android 5.0–14 系统 WebView，在 1GB 内存的小为面板上不闪退、不白屏；若遇旧服尚未部署热页或网络异常，自动临时回退至内置纯原生界面兜底，云端恢复后自动切回。
- **与对客按摩双 APK 同口径的真静默更新**：后台每 60 秒静默巡检 `/api/ping`（服务端版本/提交/前端入口）与 `/apps/room-panel/config.json`（热配置版本）。检测到云端更新后，通过 `window.__tangqiPanelBusy()` 确认当前无弹窗、无 5 秒撤销倒计时、无待确认挂账、无正在输入，即自动清 HTTP 缓存并重载最新页面——**零点击、零系统“安装”确认弹窗、不中断后台计时与语音播报、不掉 `yuzu_panel_device` 房号绑定**。
- **不抢占桌面**：`AndroidManifest.xml` 不注册 `HOME` 桌面，小为桌面只需嵌入一个「包房钟控」入口图标（可跳过小为自带刷卡弹窗直达）。点击右上角「返回小为」或返回键退至后台，小为原厂灯控与语音照常使用。
- **后台语音守护**：退回小为灯光/空调页或进入睡眠屏保后，`ClockMonitorService` 前台守护服务照常每 20 秒同步 `/api/room-terminal`（凭 1 年期设备钥匙 `yuzu_panel_device` 自动顺延心跳，免账号登录且断网/改密不掉绑），并准时播报 4 个语音节点：
  1. **上钟**：技师刷卡或输工号 + 当面填客人手牌核对后播报；
  2. **加钟**：单钟 / 双钟 5 秒可撤销确认后播报；
  3. **距离下钟 5 分钟（严格只提醒一次）**：按 `(sessionId, plannedEndMs)` 持久化去重，加钟顺延后自动重新计一次；
  4. **到点下钟**：倒计时归零自动播报，支持下钟 5 秒撤销。
- **平滑覆盖上一版**：沿用与 `v1.0.0` / `v2.1.x` 相同的包名 `com.tangqi.roompanel` 与发布签名密钥（`yuzu-terminal-release.jks`），可直接覆盖安装，自动继承已有房号绑定并切入轻量化云端热页模式。

## 2. 一次预装、终身云端静默同步（不再找厂商装机）

把 `v2.2.0` 安装到小为面板后，日常界面、交互、文案与业务改动完全跟随门店服务端发版自动静默生效，分三层覆盖：

| 层级 | 云端入口 | 生效方式 | 适用场景 |
| --- | --- | --- | --- |
| 第 1 层：业务实时接口 | `/api/room-terminal/*` | 5 秒前台 / 20 秒后台自动同步 | 康美养生与钟房派钟、加钟算价、一键呼叫服务、房间与技师资料变更（零发版） |
| 第 2 层：云端热页与热配置（日常主力） | `/room-panel/index.html` + `/api/ping` + `/apps/room-panel/config.json` | 每 60 秒自动感知服务端或 `configVersion` 变更，页面空闲时清缓存静默重载（**零点击、零系统安装弹窗**） | 所有包房钟控界面样式、交互流程、提示文案、语音提醒参数与开关随系统发版同步更新 |
| 第 3 层：外壳 APK 在线更新（极少触发） | `/apps/room-panel/latest.json` | 启动/回到前台及默认每 15 分钟巡检；后台校验 SHA-256 与同发布签名证书 | 仅改动底层音频资产、USB 读卡驱动或原生桥接时使用：Android 12+ 自身安装来源或 Android 7–11 Device Owner 支持空闲静默装；其余机型一键确认升级 |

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

### 3.4 GitHub Actions 云端自动正式签名与零密钥同步（AP7，推荐）

已启用工作流 [`../.github/workflows/room-panel-apk-release.yml`](../.github/workflows/room-panel-apk-release.yml)，正式签名密钥与口令安全托管在 GitHub 仓库加密 Secrets（`ROOM_PANEL_KEYSTORE_B64`、`ROOM_PANEL_KEY_PASS`），**任意电脑改完代码合入 `main` 后均无需再到固定主机手工签名**：

1. **自动触发**：包含 `android-room-panel/` 递增版本的 PR 合入 `main`（无论直接合并还是合并列车到站）后自动运行，也可在 GitHub Actions 页面点击「包房钟控 APK 自动签名发布」手动运行；
2. **证书指纹强校验 + 发布 GitHub Release**：云端构建并正式签名后强校验签名证书 SHA-256（防误用密钥），自动发布 `room-panel-v<版本>` Release（含英文名/中文名正式签名 APK、`latest.json`、`config.json`）；
3. **服务端零密钥自动/一键同步**：
   - 若配置了可选 GitHub Secrets（`ROOM_PANEL_OTA_SSH_KEY`、`ROOM_PANEL_OTA_TARGET`，可选 `ROOM_PANEL_OTA_KNOWN_HOSTS`、`ROOM_PANEL_OTA_VERIFY_URL` 及 Tailscale `TS_OAUTH_CLIENT_ID` / `TS_OAUTH_SECRET`），工作流自动原子推送到服务器 `/apps/room-panel/`；
   - 未开放入站 SSH 时，可直接在服务端（或配 5 分钟 cron）或任意无密钥电脑运行零密钥同步脚本，自动从 GitHub Release 拉取并校验 SHA-256 后原子换盘：

```bash
# 在正式服或测试服直接拉取最新云端正式签名包（零密钥、零 JDK/SDK、幂等防降级）
bash android-room-panel/sync-from-release.sh /srv/yuzu/app-downloads
```

发布成功后：
1. 门店系统 `/apps/room-panel/latest.json` 与安装包自动对外提供（`no-store` / `no-cache`）；
2. 公共下载页 `/download` 自动展示「包房钟控（小为智能面板）」卡片与扫码下载；
3. 各包房小为面板 15 分钟内自动下载校验新版并在空闲时升级（或点顶栏金色「立即升级」按钮一键完成）。

## 4. 首次厂商装机与现场设置清单

1. **批量预装**：将 `包房钟控-v2.2.1-小为面板通用云端联动版.apk` 交给小为厂商批量覆盖安装，在小为桌面放置一个「包房钟控」入口图标并关闭小为自带刷卡拦截弹窗。
2. **默认免点击静默热同步**：打开后即默认加载云端轻量化热页 `/room-panel/index.html`，每 60 秒自动检测服务端与热配置更新并在界面空闲时无感重载（无需点击，无系统安装确认窗）；仅极少数涉及底层原生外壳的升级才使用 `latest.json` OTA。
3. **免账号 6 位设备码后台绑定**：打开「包房钟控」后屏幕自动大字显示 6 位设备码（每 15 分钟自动更新）。管理员在电脑或手机后台「包房终端 → 免登终端设备」输入该 6 位设备码并选择对应房号（如 `S301`）完成绑定，面板 4 秒内自动进入并永久免登（从 v2.0.0 升级且旧登录仍有效的设备会自动无缝转为 1 年期设备钥匙）。
4. **隐藏管理入口**：屏幕左上角 2.5 秒内连点 5 下（或按菜单键），可查看版本号/配对状态/内存/架构/更新状态、手动触发检查云端更新、重新领设备码或切换服务器地址。

## 5. 架构与接口对齐

- 免登设备配对接口：`GET /api/room-terminal/panel-device`、`POST /api/room-terminal/panel-device/enroll`、`POST /api/room-terminal/panel-device/adopt`（独立 Cookie `yuzu_panel_device`，365 天顺延，仅限 `/api/room-terminal/*`）。
- 业务接口：`GET /api/room-terminal`、`GET /api/room-terminal/technician`、`POST /api/room-terminal/sessions/:id/{start,extend,finish}`、`POST /api/room-terminal/calls`、`POST /api/room-terminal/calls/:id/cancel`。
- 联动规则与加锁口径见 [`../docs/ROOM_TERMINAL.md`](../docs/ROOM_TERMINAL.md) 与 [`../docs/STORE_APPS.md`](../docs/STORE_APPS.md)。
