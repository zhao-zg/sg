package com.hymn.offline;

import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.view.WindowManager;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /** 竖屏状态栏底色：亮度 243/255，与 PWA manifest theme_color #f6f7fb (247/255) 一致 */
    private static final int STATUS_BAR_COLOR = 0xFFF0F3F9;

    /** 系统导航栏原始底色（主题默认），从横屏切回竖屏时还原 */
    private int originalNavBarColor = 0xFF000000;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 最早安装崩溃日志收集器（在 super.onCreate 前），覆盖尽可能多的异常
        Thread.setDefaultUncaughtExceptionHandler(new CrashReporter(this));

        // 壳热更：冷启动守卫必须在 super.onCreate() 之前执行（此时 Bridge 尚未加载 WebView）
        ShellPlugin.prepareBoot(this);
        bridgeBuilder.setRouteProcessor(new ShellRouteProcessor(this));
        registerPlugin(ShellPlugin.class);

        // 重要：必须在 super.onCreate() 之前注册插件！
        registerPlugin(ApkInstallerPlugin.class);
        registerPlugin(ImageSaverPlugin.class);
        registerPlugin(NativeTTSPlugin.class);
        registerPlugin(CrashLogPlugin.class);
        registerPlugin(KeepScreenOnPlugin.class);
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS);
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        originalNavBarColor = window.getNavigationBarColor();

        applyOrientation();
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // AndroidManifest 声明了 orientation|screenSize，旋转不会重建 Activity，
        // 因此横竖屏切换必须在这里重新配置系统栏
        applyOrientation();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        // 下拉通知栏、弹系统对话框后系统栏会被系统临时唤回，重新收起
        if (hasFocus && isLandscape()) {
            hideSystemBars();
        }
    }

    private boolean isLandscape() {
        return getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE;
    }

    private WindowInsetsControllerCompat insetsController(Window window) {
        return WindowCompat.getInsetsController(window, window.getDecorView());
    }

    /**
     * 横屏：沉浸式满屏——隐藏状态栏与导航栏（任务栏），内容延伸到刘海区域；
     * 竖屏：恢复原状——状态栏独立占位、导航栏常显。
     */
    private void applyOrientation() {
        Window window = getWindow();
        WindowInsetsControllerCompat controller = insetsController(window);

        if (isLandscape()) {
            // 1. 内容铺满整个屏幕：WebView 延伸到系统栏与刘海区域
            WindowCompat.setDecorFitsSystemWindows(window, false);

            // 2. 刘海区域也铺满（不避让）
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                WindowManager.LayoutParams lp = window.getAttributes();
                lp.layoutInDisplayCutoutMode =
                        Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                                ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                                : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                window.setAttributes(lp);
            }

            // 3. 透明系统栏底色，避免收起动画期间露出白条
            window.setStatusBarColor(Color.TRANSPARENT);
            window.setNavigationBarColor(Color.TRANSPARENT);

            // 4. 隐藏系统栏；上滑可临时唤出，随后自动收回
            controller.setSystemBarsBehavior(
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            hideSystemBars();
        } else {
            // 1. 先让系统栏显示，再恢复"系统栏独立占位"的窗口模式
            controller.show(WindowInsetsCompat.Type.systemBars());
            WindowCompat.setDecorFitsSystemWindows(window, true);

            // 2. 刘海恢复默认裁切（内容不进刘海区）
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                WindowManager.LayoutParams lp = window.getAttributes();
                lp.layoutInDisplayCutoutMode =
                        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT;
                window.setAttributes(lp);
            }

            // 3. 恢复状态栏/导航栏底色
            window.setStatusBarColor(STATUS_BAR_COLOR);
            window.setNavigationBarColor(originalNavBarColor);

            // 4. 深色图标（时间/电池）：黑色图标 on 近白色背景 → 最高对比度
            controller.setAppearanceLightStatusBars(true);
        }
    }

    private void hideSystemBars() {
        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        WindowInsetsControllerCompat controller = insetsController(window);
        controller.setSystemBarsBehavior(
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        controller.hide(WindowInsetsCompat.Type.systemBars());
    }
}
