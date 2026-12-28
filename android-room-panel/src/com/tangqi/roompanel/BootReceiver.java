package com.tangqi.roompanel;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * 开机或 OTA 覆盖更新完成后静默拉起后台守护服务（ClockMonitorService）：
 * - 绝不拉起 MainActivity 界面，绝不抢占小为原厂灯控与语音主屏；
 * - 升级完成后清理旧 OTA 下载缓存，并立即恢复后台到钟语音提醒与会话保活。
 */
public final class BootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            PanelUpdater.cleanupOtaDir(context);
            ClockMonitorService.ensureStarted(context);
        } else if (Intent.ACTION_BOOT_COMPLETED.equals(action)) {
            ClockMonitorService.ensureStarted(context);
        }
    }
}
