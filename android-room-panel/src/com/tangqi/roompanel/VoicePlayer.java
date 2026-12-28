package com.tangqi.roompanel;

import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * 汤崎双引擎语音播报器（v2.0.0）：
 * 1. 默认优先播放 APK 内置未压缩的 7 条汤崎定制女声（assets/audio/*.m4a），彻底规避国产精简面板缺失中文 TTS 引擎的风险；
 * 2. 同时内置 Android 原生中文 TextToSpeech，当云端热配置开启 voiceUseTts 或下发动态话术模板时，自动走 TTS 播报，失败时无缝回退定制女声；
 * 3. 播报时短时申请 AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK 轻压背景音并在结束后立即释放，绝不冲突小为底层语音助手。
 */
public final class VoicePlayer {

    public interface Callback {
        void onEnded(String clipKey);
    }

    private static final Set<String> ALLOWED_CLIPS = new HashSet<String>(Arrays.asList(
            "rem_5",
            "start_16",
            "start_generic",
            "extend_single",
            "extend_double",
            "finish_normal",
            "finish_early"
    ));

    private final Context appContext;
    private final AudioManager audioManager;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Callback callback;

    private MediaPlayer player;
    private AudioFocusRequest focusRequest;
    private TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private String currentKey;

    public VoicePlayer(Context ctx, Callback callback) {
        this.appContext = ctx.getApplicationContext();
        this.audioManager = (AudioManager) appContext.getSystemService(Context.AUDIO_SERVICE);
        this.callback = callback;
        initTts();
    }

    private void initTts() {
        try {
            tts = new TextToSpeech(appContext, new TextToSpeech.OnInitListener() {
                @Override
                public void onInit(int status) {
                    if (status == TextToSpeech.SUCCESS && tts != null) {
                        try {
                            int res = tts.setLanguage(Locale.CHINA);
                            if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                                res = tts.setLanguage(Locale.SIMPLIFIED_CHINESE);
                            }
                            if (res != TextToSpeech.LANG_MISSING_DATA && res != TextToSpeech.LANG_NOT_SUPPORTED) {
                                tts.setSpeechRate(0.95f);
                                ttsReady = true;
                            }
                        } catch (Throwable ignored) {
                            ttsReady = false;
                        }
                    }
                }
            });
        } catch (Throwable ignored) {
            ttsReady = false;
        }
    }

    public boolean isTtsReady() {
        return ttsReady;
    }

    /** 节点 1：上钟播报 */
    public void announceStart(String techNo, String itemName, int minutes, PanelConfig cfg) {
        if (cfg != null && !cfg.isVoiceEnabled()) return;
        String tpl = cfg != null ? cfg.getVoiceStartTpl() : "";
        boolean preferTts = cfg != null && (cfg.isVoiceUseTts() || !tpl.isEmpty());
        if (preferTts && ttsReady) {
            String text = !tpl.isEmpty()
                    ? PanelLogic.renderVoiceTemplate(tpl, techNo, itemName, minutes, "", 5)
                    : ("您好，" + techNo + "号技师已为您上钟，" + itemName + "，" + minutes + "分钟，祝您放松愉悦。");
            if (speakTts(text)) return;
        }
        play("start_generic");
    }

    /** 节点 2：加钟播报 */
    public void announceExtend(String extendMode, String techNo, String itemName, int minutes, PanelConfig cfg) {
        if (cfg != null && !cfg.isVoiceEnabled()) return;
        String modeLabel = "double".equals(extendMode) ? "加双钟" : "加单钟";
        String tpl = cfg != null ? cfg.getVoiceExtendTpl() : "";
        boolean preferTts = cfg != null && (cfg.isVoiceUseTts() || !tpl.isEmpty());
        if (preferTts && ttsReady) {
            String text = !tpl.isEmpty()
                    ? PanelLogic.renderVoiceTemplate(tpl, techNo, itemName, minutes, modeLabel, 5)
                    : ("已为您办理" + modeLabel + "，服务时间已顺延" + minutes + "分钟，请继续安心放松。");
            if (speakTts(text)) return;
        }
        play("double".equals(extendMode) ? "extend_double" : "extend_single");
    }

    /** 节点 3：距离下钟 5 分钟播报（调用方严格去重，每张钟只播一次） */
    public void announceRem5(String techNo, String itemName, int remindMin, PanelConfig cfg) {
        if (cfg != null && !cfg.isVoiceEnabled()) return;
        String tpl = cfg != null ? cfg.getVoiceRem5Tpl() : "";
        boolean preferTts = cfg != null && (cfg.isVoiceUseTts() || !tpl.isEmpty());
        if (preferTts && ttsReady) {
            String text = !tpl.isEmpty()
                    ? PanelLogic.renderVoiceTemplate(tpl, techNo, itemName, 0, "", remindMin)
                    : ("您好，本次理疗服务距离结束还有" + remindMin + "分钟，如需延续可随时告知技师加钟。");
            if (speakTts(text)) return;
        }
        play("rem_5");
    }

    /** 节点 4：到点下钟 / 确认下钟播报 */
    public void announceTimeUp(String techNo, String itemName, PanelConfig cfg) {
        if (cfg != null && !cfg.isVoiceEnabled()) return;
        String tpl = cfg != null ? cfg.getVoiceFinishTpl() : "";
        boolean preferTts = cfg != null && (cfg.isVoiceUseTts() || !tpl.isEmpty());
        if (preferTts && ttsReady) {
            String text = !tpl.isEmpty()
                    ? PanelLogic.renderVoiceTemplate(tpl, techNo, itemName, 0, "", 0)
                    : ("本次理疗服务已到点结束，请您慢慢起身。感谢莅临汤崎，祝您身心愉悦。");
            if (speakTts(text)) return;
        }
        play("finish_normal");
    }

    public synchronized boolean speakTts(String text) {
        if (!ttsReady || tts == null || text == null || text.trim().isEmpty()) {
            return false;
        }
        try {
            stopInternal(false);
            requestDuckFocus();
            tts.speak(text.trim(), TextToSpeech.QUEUE_FLUSH, null, "tangqi_" + System.currentTimeMillis());
            mainHandler.postDelayed(new Runnable() {
                @Override
                public void run() {
                    abandonDuckFocus();
                }
            }, 6500L);
            return true;
        } catch (Throwable ignored) {
            abandonDuckFocus();
            return false;
        }
    }

    public synchronized void play(final String clipKey) {
        if (clipKey == null || !ALLOWED_CLIPS.contains(clipKey)) {
            notifyEnded(clipKey);
            return;
        }
        stopInternal(false);

        AssetFileDescriptor afd = null;
        try {
            afd = appContext.getAssets().openFd("audio/" + clipKey + ".m4a");
            requestDuckFocus();

            final MediaPlayer mp = new MediaPlayer();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build();
                mp.setAudioAttributes(attrs);
            } else {
                mp.setAudioStreamType(AudioManager.STREAM_MUSIC);
            }
            mp.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
            mp.setVolume(0.95f, 0.95f);
            mp.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                @Override
                public void onCompletion(MediaPlayer finished) {
                    synchronized (VoicePlayer.this) {
                        String ended = currentKey;
                        if (player == finished) {
                            stopInternal(false);
                        }
                        notifyEnded(ended);
                    }
                }
            });
            mp.setOnErrorListener(new MediaPlayer.OnErrorListener() {
                @Override
                public boolean onError(MediaPlayer failed, int what, int extra) {
                    synchronized (VoicePlayer.this) {
                        String ended = currentKey;
                        if (player == failed) {
                            stopInternal(false);
                        }
                        notifyEnded(ended);
                    }
                    return true;
                }
            });
            mp.prepare();
            player = mp;
            currentKey = clipKey;
            mp.start();
        } catch (Throwable ignored) {
            stopInternal(false);
            notifyEnded(clipKey);
        } finally {
            if (afd != null) {
                try {
                    afd.close();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    public synchronized void stop() {
        stopInternal(true);
    }

    public synchronized void release() {
        stopInternal(false);
        if (tts != null) {
            try {
                tts.stop();
                tts.shutdown();
            } catch (Throwable ignored) {
            }
            tts = null;
            ttsReady = false;
        }
    }

    private void stopInternal(boolean sendCallback) {
        String prev = currentKey;
        currentKey = null;
        if (player != null) {
            try {
                player.setOnCompletionListener(null);
                player.setOnErrorListener(null);
                if (player.isPlaying()) {
                    player.stop();
                }
            } catch (Throwable ignored) {
            }
            try {
                player.release();
            } catch (Throwable ignored) {
            }
            player = null;
        }
        abandonDuckFocus();
        if (sendCallback && prev != null) {
            notifyEnded(prev);
        }
    }

    private void requestDuckFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build();
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                        .setAudioAttributes(attrs)
                        .setWillPauseWhenDucked(false)
                        .build();
                audioManager.requestAudioFocus(focusRequest);
            } else {
                audioManager.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK);
            }
        } catch (Throwable ignored) {
        }
    }

    private void abandonDuckFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (focusRequest != null) {
                    audioManager.abandonAudioFocusRequest(focusRequest);
                    focusRequest = null;
                }
            } else {
                audioManager.abandonAudioFocus(null);
            }
        } catch (Throwable ignored) {
        }
    }

    private void notifyEnded(final String clipKey) {
        if (callback == null) return;
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                callback.onEnded(clipKey);
            }
        });
    }
}
