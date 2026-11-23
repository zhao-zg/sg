package com.hymn.offline;

import android.app.Activity;
import android.view.WindowManager;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * KeepScreenOnPlugin
 * 备份/恢复等长任务期间保持屏幕常亮（FLAG_KEEP_SCREEN_ON，无需任何权限）。
 *
 * 解决的问题：
 * 1. 熄屏后 WebView 暂停，备份/恢复停滞；
 * 2. 熄屏后 App 进后台，进程可能被系统回收，恢复点亮后任务丢失；
 * 3. 熄屏唤醒瞬间触摸屏可能上报幻影触摸，落在全屏遮罩上误触关闭弹框。
 *
 * JS 侧通过 Capacitor.Plugins.KeepScreenOn.enable() / disable() 调用，
 * 由长任务进度弹框（_openLockedProgressDlg）在任务开始/结束时自动申请与释放。
 */
@CapacitorPlugin(name = "KeepScreenOn")
public class KeepScreenOnPlugin extends Plugin {

    @PluginMethod
    public void enable(PluginCall call) {
        setFlag(true, call);
    }

    @PluginMethod
    public void disable(PluginCall call) {
        setFlag(false, call);
    }

    private void setFlag(final boolean keepOn, final PluginCall call) {
        final Activity activity = getActivity();
        if (activity == null || activity.isFinishing()) {
            call.reject("Activity 不可用");
            return;
        }
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (keepOn) {
                        activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    } else {
                        activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    }
                    call.resolve();
                } catch (Exception e) {
                    call.reject("设置屏幕常亮失败: " + e.getMessage());
                }
            }
        });
    }
}
