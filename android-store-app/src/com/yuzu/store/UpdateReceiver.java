package com.yuzu.store;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

/** 安装新版的结果：要人点「安装」时弹系统确认（Android 11 及以下、第一次自更新）；失败记下原因给设置页看 */
public final class UpdateReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, Integer.MIN_VALUE);
        StoreConfig config = new StoreConfig(context);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) {
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try {
                    context.startActivity(confirm);
                } catch (Throwable e) {
                    config.edit().putString("update_error", "弹不出安装确认：" + e.getMessage()).apply();
                }
            }
        } else if (status != PackageInstaller.STATUS_SUCCESS) {
            String msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
            config.edit().putString("update_error", "没装上（" + status + (msg == null ? "" : "：" + msg) + "）").apply();
        }
    }
}
