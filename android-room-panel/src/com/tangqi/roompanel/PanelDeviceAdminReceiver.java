package com.tangqi.roompanel;

import android.app.admin.DeviceAdminReceiver;

/**
 * 极轻 Device Owner 接收器（仅用于 Android 7–11 墙面面板在装机阶段按需启用免点击静默自更新）：
 * - 默认不激活、不声明额外危险权限，完全不影响 Android 12+ 的原生免点击自更新；
 * - 若现场小为面板为 Android 7–11 且需免点击静默升级，装机时通过 ADB 执行一次：
 *   adb shell dpm set-device-owner com.tangqi.roompanel/.PanelDeviceAdminReceiver
 *   即可使 PackageInstaller 在后台免确认完成同签名覆盖升级。
 */
public final class PanelDeviceAdminReceiver extends DeviceAdminReceiver {
}
