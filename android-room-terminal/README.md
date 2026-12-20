# 柚子 · 包房技师终端 Android 11 独立内核外壳（Shell v2.1.0）与「一键呼叫服务」独立包（v1.0.0）

- **主包（按摩安排）**：`com.yuzu.roomterminal` · `v2.1.0`（`versionCode: 900210`，同发布密钥直接覆盖升级历史 `v1.x` / `v2.0.0`）
- **独立呼叫包（方案 B2）**：`com.yuzu.roomcall` · `v1.0.0`（`versionCode: 100000`，应用名 **「一键呼叫服务」**，约 30 KB，与主包同发布密钥签名）
- **内置渲染内核**：**Mozilla GeckoView 128 ESR (`arm64-v8a`)**（独立 Firefox 128 现代引擎，彻底摆脱国产无 GMS Android 11 商显板老旧系统 WebView 83 白屏问题）
- **目标设备**：Android 11（API 30，`minSdk=24`，`arm64-v8a`）· `1920×1080` 横屏智能面板（如 `rockchip TS-2288`）+ 外接 USB HID 读卡器
- **默认直连地址**：
  - 正式服构建（`prod`，默认）：`https://sys.yuzusystem.xyz/room-terminal`（关闭远程调试）
  - 演示服构建（`demo`）：`https://demo.yuzusystem.xyz/room-terminal`（开启远程调试）

## 核心能力
1. **独立现代内核，彻底告别老旧系统 WebView 白屏**：
   - 完整支持 ES2021+、Tailwind CSS v4（`@layer`、`oklch()`、`color-mix()`、`@property`、`dvh`）与 React 19；
   - 不依赖设备内置 `com.android.webview`、不依赖 Google GMS、无需厂家重刷 ROM 固件，单包安装即开即用。
2. **云端版本 60 秒空闲自动热同步 + 持久登录与房号绑定**：
   - 启动、切回前台及每 60 秒轮询同源 `/api/ping`（`Cache-Control: no-store`），比对 `version`、`commit` 与前端入口脚本 `client`；
   - 发现云端发版后通过内置 WebExtension 通道先检测当前是否有操作弹窗或 5 秒撤销倒计时（操作中自动延后 15 秒重试，绝不打断技师）；空闲时仅清理 HTTP 缓存（`ALL_CACHES`），**完整保留登录 Cookie 与房间绑定**并热刷新到最新版。
3. **USB HID 读卡器无侵入桥接（兼容带回车与无回车）**：
   - 原生 `dispatchKeyEvent` 拦截外接 USB HID 读卡器毫秒级刷卡流（已验证适配 `Sycreader SYC ID&IC USB Reader [FFFF:0035]`），同时支持「回车提交」与「无回车 180ms 自动提交」；
   - 经 GeckoView 内置 WebExtension（`assets/yuzu-bridge/`）无内联脚本驱动云端 `#rt-badge` / `#rt-tag`，100% 遵循服务端 CSP。
4. **1920×1080 横屏适配、原生断网诊断与开机直进**：
   - 强制横屏、沉浸式全屏、常亮、渲染进程崩溃自动重建自愈；
   - 断网/证书异常时展示纯原生诊断覆盖层并每 5 秒自动重连；
   - 支持 Android 11 官方 `HOME` 默认主屏幕开机直进与 `SYSTEM_ALERT_WINDOW` 豁免拉起。
5. **「一键呼叫服务」独立包名底栏按钮（方案 B2，v2.1.0 + `com.yuzu.roomcall` v1.0.0 新增）**：
   - 配套独立包名轻外壳 `android-room-terminal/quick-call-apk/`（`com.yuzu.roomcall`，应用名 **「一键呼叫服务」**），专门适配爱尼（ainetv）等限制「每个底栏功能按钮只能绑定独立包名 APK」的电视桌面：底栏「按摩安排」继续绑定 `com.yuzu.roomterminal`，底栏 **「一键呼叫服务」** 绑定 `com.yuzu.roomcall`；
   - 点击底栏「一键呼叫服务」后，通过同发布密钥 `signature` 权限（`com.yuzu.roomterminal.permission.QUICK_CALL`）无动画唤起主包内部隐藏的透明底部浮层 `QuickCallOverlayActivity`（无桌面图标、独立任务栈），发送前通过 `PendingQuickCallStore` 同步落盘并读回操作编号与原请求（存不了就不发；超时、断网、5xx 或回包异常时保留原编号，下次点击原样重提核对不重复建单），直接复用本机已登录与已绑房间的 Cookie 发起呼叫，**绝不进入包房终端页面、不占用大屏空间**，仅在屏幕底部弹出紧凑轻提示 **「已呼叫服务」**（2.2 秒自动消失）；房间在「按摩安排」换房后自动同步新房号，零串房风险。
6. **隐蔽管理员外壳设置与诊断**：
   - 在屏幕**左上角区域 2.5 秒内连续轻点 5 下**（或按菜单键）呼出设置弹窗，查看外壳版本、内置内核、云端同步版本、物理分辨率与 USB 设备清单，支持一键热同步、切服、调字号缩放与中文试音。

## 重新编译打包

```bash
bash android-room-terminal/build-apk.sh prod                   # 主包：柚子包房终端 v2.1.0 (com.yuzu.roomterminal)
bash android-room-terminal/build-call-apk.sh                   # 配套独立包：一键呼叫服务 v1.0.0 (com.yuzu.roomcall)
bash android-room-terminal/build-guest-massage-apks.sh prod    # 对客双 APK：包房按摩 (com.yuzu.roommassage) + 休息按摩 (com.yuzu.loungemassage)
```

### 对客按摩双 APK（`com.yuzu.roommassage` / `com.yuzu.loungemassage` · Shell v1.0.0）

- **包房按摩 APK**：`com.yuzu.roommassage` · 应用名 **「包房按摩」** · 默认正式服地址 `https://sys.yuzusystem.xyz/guest-massage/room`（演示服 `https://demo.yuzusystem.xyz/guest-massage/room`）；
- **休息按摩 APK**：`com.yuzu.loungemassage` · 应用名 **「休息按摩」** · 默认正式服地址 `https://sys.yuzusystem.xyz/guest-massage/lounge`（演示服 `https://demo.yuzusystem.xyz/guest-massage/lounge`）；
- 两只 APK 均内置 GeckoView 128 ESR（`arm64-v8a`）与 USB HID 读卡器桥接，**不抢占系统 HOME 默认桌面、不内置呼叫服务员功能、各自独立 `androidx-startup` authorities**，可与「柚子包房终端」及「一键呼叫服务」同机并存，共享同一把发布签名密钥；
- 下单流程严格执行二次确认：下单按钮默认置灰锁定（下方提示先呼叫服务员确认）→ 员工刷固定权限卡解锁 → 客人刷手牌下单（方式 C：休息按摩直连挂账派钟并 0.5 秒推康美；包房按摩 0.5 秒实时推康美「项目安排」一键排房）。

> - 现场安装顺序：先覆盖安装主包 `yuzu-room-terminal-prod-v2.1.0-android11-1080p-arm64.apk`（保留原有登录与房间绑定），再安装 `yuzu-room-call-v1.0.0-android11.apk`，最后在爱尼桌面后台将底栏功能按钮绑定到「一键呼叫服务」（`com.yuzu.roomcall`）。

> - GeckoView 128 ESR（`arm64-v8a`）与传递依赖缓存于本机 `~/.android-dev-tools/cache/geckoview-128/`（不进入 Git）。
> - 发布签名密钥固定保存于本机 `~/.android-dev-tools/keys/yuzu-terminal-release.jks`（不进入 Git，符合 `AGENTS.md` 安全红线），后续每次升级使用同一把密钥即可平滑覆盖安装。
