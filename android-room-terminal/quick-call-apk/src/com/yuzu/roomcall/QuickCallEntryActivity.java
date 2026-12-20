package com.yuzu.roomcall;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * 「一键呼叫服务」独立包名轻外壳（方案 B2 · com.yuzu.roomcall v1.0.0）
 *
 * 专用于爱尼（ainetv）等限制「每个底栏按钮必须绑定不同包名 APK」的电视桌面：
 * - 独立包名 com.yuzu.roomcall、应用名「一键呼叫服务」，与「按摩安排」（com.yuzu.roomterminal）互不冲突；
 * - 点击底栏后透明无动画瞬时唤起同签名主包 com.yuzu.roomterminal 的后台透明呼叫浮层（QuickCallOverlayActivity），
 *   绝不进入包房终端页面、不占大屏空间、无需二次登录或重复绑房（换房后自动同步新房号）；
 * - 仅当主包尚未安装或未升级到 v2.1.0 时，在屏幕底部弹出简短提示并在 3.5 秒后自动消失。
 */
public class QuickCallEntryActivity extends Activity {

    private static final String TARGET_PACKAGE = "com.yuzu.roomterminal";
    private static final String TARGET_ACTIVITY = "com.yuzu.roomterminal.QuickCallOverlayActivity";
    private static final String TARGET_ACTION = "com.yuzu.roomterminal.action.QUICK_CALL";
    private static final long ERROR_DISMISS_MS = 3500L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private float screenDensity = 1.0f;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        overridePendingTransition(0, 0);

        DisplayMetrics dm = getResources().getDisplayMetrics();
        screenDensity = dm.density > 0f ? dm.density : 1.0f;
        dispatchToTerminalOverlay();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        dispatchToTerminalOverlay();
    }

    private void dispatchToTerminalOverlay() {
        Intent intent = new Intent(TARGET_ACTION);
        intent.setComponent(new ComponentName(TARGET_PACKAGE, TARGET_ACTIVITY));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
        try {
            startActivity(intent);
            finishSilently();
        } catch (ActivityNotFoundException e) {
            showBottomErrorPill("请先安装或升级「柚子包房终端」至 v2.1.0");
        } catch (SecurityException e) {
            showBottomErrorPill("请先升级「柚子包房终端」v2.1.0 后重装本应用");
        } catch (Throwable e) {
            showBottomErrorPill("呼叫服务暂不可用，请稍后重试");
        }
    }

    private void showBottomErrorPill(String text) {
        Window win = getWindow();
        if (win != null) {
            win.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
            win.addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                    | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH);
            WindowManager.LayoutParams lp = win.getAttributes();
            lp.width = WindowManager.LayoutParams.MATCH_PARENT;
            lp.height = WindowManager.LayoutParams.WRAP_CONTENT;
            lp.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
            lp.dimAmount = 0f;
            win.setAttributes(lp);
        }

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.TRANSPARENT);
        root.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout pill = new LinearLayout(this);
        pill.setOrientation(LinearLayout.HORIZONTAL);
        pill.setGravity(Gravity.CENTER_VERTICAL);
        pill.setPadding(dp(22), dp(11), dp(24), dp(11));
        pill.setElevation(dp(8));

        GradientDrawable bg = new GradientDrawable();
        bg.setCornerRadius(dp(999));
        bg.setColor(Color.parseColor("#F28E2C24"));
        bg.setStroke(dp(1), Color.parseColor("#66FFFDF8"));
        pill.setBackground(bg);

        TextView badge = new TextView(this);
        badge.setGravity(Gravity.CENTER);
        badge.setTextSize(13f);
        badge.setTypeface(Typeface.DEFAULT_BOLD);
        badge.setTextColor(Color.parseColor("#8E2C24"));
        badge.setText("!");
        GradientDrawable badgeBg = new GradientDrawable();
        badgeBg.setShape(GradientDrawable.OVAL);
        badgeBg.setColor(Color.parseColor("#FFFDF8"));
        badge.setBackground(badgeBg);
        LinearLayout.LayoutParams badgeLp = new LinearLayout.LayoutParams(dp(22), dp(22));
        badgeLp.rightMargin = dp(10);
        pill.addView(badge, badgeLp);

        TextView msg = new TextView(this);
        msg.setTextSize(16f);
        msg.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        msg.setTextColor(Color.parseColor("#FFFDF8"));
        msg.setSingleLine(true);
        msg.setText(text);
        pill.addView(msg);

        pill.setOnClickListener(v -> finishSilently());

        FrameLayout.LayoutParams pillLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        pillLp.bottomMargin = dp(32);
        pillLp.topMargin = dp(8);
        pillLp.leftMargin = dp(24);
        pillLp.rightMargin = dp(24);
        root.addView(pill, pillLp);

        setContentView(root);
        mainHandler.removeCallbacksAndMessages(null);
        mainHandler.postDelayed(this::finishSilently, ERROR_DISMISS_MS);
    }

    private void finishSilently() {
        if (!isFinishing()) {
            finish();
            overridePendingTransition(0, 0);
        }
    }

    @Override
    public boolean onTouchEvent(MotionEvent event) {
        if (event != null && event.getAction() == MotionEvent.ACTION_OUTSIDE) {
            finishSilently();
            return true;
        }
        return super.onTouchEvent(event);
    }

    @Override
    protected void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    private int dp(int value) {
        return Math.round(value * screenDensity);
    }
}
