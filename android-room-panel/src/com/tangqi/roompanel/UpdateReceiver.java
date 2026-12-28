package com.tangqi.roompanel;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

/**
 * OTA 云端自更新结果接收器：
 * - 需要用户确认安装时缓存确认 Intent，并尝试拉起确认窗（失败时等回到前台弹出）；
 * - 成功时清理 OTA 缓存并刷新状态；
 * - 失败时记录次数并保留旧版正常运行。
 */
public final class UpdateReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) {
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                PanelUpdater.pendingConfirmIntent = confirm;
                try {
                    context.startActivity(confirm);
                    PanelUpdater.pendingConfirmIntent = null;
                } catch (Throwable ignored) {
                }
            }
            return;
        }
        if (status == PackageInstaller.STATUS_SUCCESS) {
            PanelUpdater.pendingConfirmIntent = null;
            PanelUpdater.get(context).recordInstallSuccess();
            return;
        }
        String msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        PanelUpdater.get(context).recordInstallFailure(msg != null ? msg : ("status=" + status));
    }
}
