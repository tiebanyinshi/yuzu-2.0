package com.yuzu.store;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 开机、外壳更新后自己打开（设置里「开机自动打开」；Android 10 以上要允许「显示在其他应用上层」才打得开） */
public final class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        boolean boot = Intent.ACTION_BOOT_COMPLETED.equals(action);
        boolean replaced = Intent.ACTION_MY_PACKAGE_REPLACED.equals(action);
        if (!boot && !replaced) return;
        StoreConfig config = new StoreConfig(context);
        if (boot && !config.autostart()) return;
        try {
            Intent open = new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(open);
        } catch (Throwable ignored) {
            // 系统不让后台打开：等人点图标
        }
    }
}
