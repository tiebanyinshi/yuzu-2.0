# 柚子 · 包房技师终端 Android 11 独立内核外壳（Shell v2.1.0）

- **包名**：`com.yuzu.roomterminal`
- **外壳版本**：`2.1.0`（`versionCode: 900210`，同发布密钥直接覆盖升级历史 `v1.x` / `v2.0.0`）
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
5. **电视底栏一键「呼叫服务顾问」快捷入口（方案 B1，v2.1.0 新增）**：
   - 同包内置第二个独立桌面入口 `CallAdvisorActivity`（应用名 **「呼叫服务顾问」**，独立铃铛图标 `@mipmap/ic_call_advisor`，支持 `LAUNCHER` 及 Action `com.yuzu.roomterminal.action.CALL_ADVISOR`），可直接绑定到爱尼（ainetv）等电视桌面底栏功能键；
   - 与「按摩安排」（`MainActivity`）共享同一 `GeckoRuntime` 登录态与房间绑定 Cookie，无需二次登录或重复绑房；点击后直接向服务端发出呼叫，仅在屏幕底部弹出紧凑轻提示 **「已呼叫服务」**（2.2 秒自动消失），绝不切屏、不占用大屏空间；支持后台桥接热路径（约 200ms）与冷启动隐形兜底双通道。
6. **隐蔽管理员外壳设置与诊断**：
   - 在屏幕**左上角区域 2.5 秒内连续轻点 5 下**（或按菜单键）呼出设置弹窗，查看外壳版本、内置内核、云端同步版本、物理分辨率与 USB 设备清单，支持一键热同步、切服、调字号缩放与中文试音。

## 重新编译打包

```bash
bash android-room-terminal/build-apk.sh prod
```

> - GeckoView 128 ESR（`arm64-v8a`）与传递依赖缓存于本机 `~/.android-dev-tools/cache/geckoview-128/`（不进入 Git）。
> - 发布签名密钥固定保存于本机 `~/.android-dev-tools/keys/yuzu-terminal-release.jks`（不进入 Git，符合 `AGENTS.md` 安全红线），后续每次升级使用同一把密钥即可平滑覆盖安装。
