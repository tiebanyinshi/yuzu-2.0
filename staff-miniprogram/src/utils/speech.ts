// 语音提示（人脸录入本地内置标准普通话语音包，不联网、不依赖微信同声传译插件）：
// 6 句固定提示打包在 /assets/voice/*.m4a（44100Hz 单声道 AAC，iOS/安卓 InnerAudioContext 原生支持），
// 零等待播放，同时配短震（静音或无声环境也能察觉换步）；播放出错静默退回字幕与震动。

export type VoiceKey = 'front' | 'left' | 'right' | 'back' | 'ok' | 'fail';

export const VOICE_ASSETS: Record<VoiceKey, string> = {
  front: '/assets/voice/front.m4a',
  left: '/assets/voice/left.m4a',
  right: '/assets/voice/right.m4a',
  back: '/assets/voice/back.m4a',
  ok: '/assets/voice/ok.m4a',
  fail: '/assets/voice/fail.m4a',
};

export const PHRASE_VOICE: Record<string, VoiceKey> = {
  请正对镜头: 'front',
  请慢慢向左转头: 'left',
  请慢慢向右转头: 'right',
  请再正对镜头: 'back',
  录好了: 'ok',
  '人脸录入成功，已提交人事审核': 'ok',
  '没录好，请再来一次': 'fail',
  '人脸录入失败，请重新尝试': 'fail',
};

let audio: WechatMiniprogram.InnerAudioContext | null = null;

/** 文本或语音键对应的本地音频路径（找不到的返回 null，只出字幕与震动） */
export function voiceAssetFor(textOrKey: string): string | null {
  if (textOrKey in VOICE_ASSETS) return VOICE_ASSETS[textOrKey as VoiceKey];
  const key = PHRASE_VOICE[textOrKey];
  return key ? VOICE_ASSETS[key] : null;
}

function ensureAudio(): WechatMiniprogram.InnerAudioContext | null {
  if (audio) return audio;
  try {
    audio = wx.createInnerAudioContext({ useWebAudioImplement: false });
    audio.obeyMuteSwitch = false;
    audio.onError(() => {
      // 播放异常静默退回字幕与震动，不打断拍摄
    });
    return audio;
  } catch {
    return null;
  }
}

/** 提前备好播放器实例（本地语音包零网络等待） */
export async function prepareSpeech(_texts?: readonly string[]): Promise<void> {
  ensureAudio();
}

/** 播报一句：短震一下 + 播放对应的本地语音包 */
export function speak(textOrKey: string, opts?: { vibrate?: boolean }): void {
  if (!opts || opts.vibrate !== false) {
    try {
      wx.vibrateShort({ type: 'medium' });
    } catch {
      // 不支持震动的不管
    }
  }
  const src = voiceAssetFor(textOrKey);
  if (!src) return;
  try {
    const player = ensureAudio();
    if (!player) return;
    player.stop();
    player.src = src;
    player.play();
  } catch {
    // 播不了只剩字幕
  }
}

export function stopSpeech(): void {
  try {
    if (audio) audio.stop();
  } catch {
    // 不管
  }
}

/** 页面销毁时释放音频句柄，避免句柄泄漏 */
export function disposeSpeech(): void {
  try {
    if (audio) {
      audio.stop();
      audio.destroy();
    }
  } catch {
    // 不管
  }
  audio = null;
}
