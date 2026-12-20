package com.yuzu.store;

import org.mozilla.geckoview.GeckoResult;
import org.mozilla.geckoview.GeckoSession;
import org.mozilla.geckoview.GeckoSession.PermissionDelegate;

/**
 * 页面要的权限：门店系统自己的页面要摄像头（扫码、拍照、刷脸）直接给（第一次向系统要相机权限），定位、自动播放、持久存储也给；
 * 别的网站一律不给。麦克风外壳没申请，页面要声音时只给画面。
 */
final class Permissions implements PermissionDelegate {
    private final MainActivity activity;

    Permissions(MainActivity activity) {
        this.activity = activity;
    }

    private boolean ours(String uri) {
        return uri != null && StoreConfig.sameOrigin(uri, activity.serverOrigin());
    }

    @Override
    public void onAndroidPermissionsRequest(GeckoSession session, String[] permissions, Callback callback) {
        activity.requestAndroidPermissions(permissions, callback::grant, callback::reject);
    }

    @Override
    public GeckoResult<Integer> onContentPermissionRequest(GeckoSession session, ContentPermission perm) {
        if (!ours(perm.uri)) return GeckoResult.fromValue(ContentPermission.VALUE_DENY);
        switch (perm.permission) {
            case PERMISSION_AUTOPLAY_AUDIBLE:
            case PERMISSION_AUTOPLAY_INAUDIBLE:
            case PERMISSION_PERSISTENT_STORAGE:
            case PERMISSION_GEOLOCATION:
            case PERMISSION_DESKTOP_NOTIFICATION:
                return GeckoResult.fromValue(ContentPermission.VALUE_ALLOW);
            default:
                return GeckoResult.fromValue(ContentPermission.VALUE_DENY);
        }
    }

    @Override
    public void onMediaPermissionRequest(GeckoSession session, String uri, MediaSource[] video, MediaSource[] audio, MediaCallback callback) {
        if (!ours(uri) || video == null || video.length == 0) {
            callback.reject();
            return;
        }
        // 页面用 facingMode 选前后摄像头时 Gecko 已经排好顺序，取第一个
        MediaSource cam = null;
        for (MediaSource s : video) {
            if (s.source == MediaSource.SOURCE_CAMERA) {
                cam = s;
                break;
            }
        }
        if (cam == null) {
            callback.reject();
            return;
        }
        final MediaSource chosen = cam;
        activity.withCameraPermission(granted -> {
            if (granted) callback.grant(chosen, null);
            else callback.reject();
        });
    }
}
