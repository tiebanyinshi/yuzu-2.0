// 语音提示（员工小程序 1.13.0，人脸录入的「请正对镜头」「请慢慢向左转头」……，店主 2026-12-05 选「用微信同声传译插件」）：
// 用微信官方插件「微信同声传译」（WechatSI，app.json 的 plugins）的 textToSpeech 转成语音再播。
// 插件没加上（小程序后台「设置 → 第三方设置 → 插件管理」要店主先添加）、没网、转不出来时不报错，只剩字幕与震动。
// 开拍前先 prepare 把要说的几句都转好，说的时候直接播，不等网络。

interface SpeechPlugin {
  textToSpeech(opts: { lang: string; tts: boolean; content: string; success: (r: { retcode: number; filename: string }) => void; fail: (e: unknown) => void }): void;
}

let plugin: SpeechPlugin | null | undefined;
const cache: Record<string, string> = {};
let audio: WechatMiniprogram.InnerAudioContext | null = null;

function pluginOf(): SpeechPlugin | null {
  if (plugin !== undefined) return plugin;
  try {
    plugin = requirePlugin('WechatSI') as SpeechPlugin;
  } catch {
    plugin = null;
  }
  return plugin;
}

function convert(p: SpeechPlugin, text: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      p.textToSpeech({
        lang: 'zh_CN',
        tts: true,
        content: text,
        success: (r) => resolve(r.retcode === 0 && r.filename ? r.filename : null),
        fail: () => resolve(null),
      });
    } catch {
      resolve(null);
    }
  });
}

/** 把要说的几句先转好（最多等 4 秒；没转好的到时候只出字幕） */
export async function prepareSpeech(texts: readonly string[]): Promise<void> {
  const p = pluginOf();
  if (!p) return;
  const todo = texts.filter((t) => !cache[t]);
  const all = Promise.all(
    todo.map(async (t) => {
      const url = await convert(p, t);
      if (url) cache[t] = url;
    }),
  );
  await Promise.race([all, new Promise((r) => setTimeout(r, 4000))]);
}

/** 说一句：有转好的语音就播，另外短震一下（静音的手机也知道该换动作了） */
export function speak(text: string): void {
  try {
    wx.vibrateShort({ type: 'medium' });
  } catch {
    // 不支持震动的不管
  }
  const url = cache[text];
  if (!url) return;
  try {
    if (!audio) {
      audio = wx.createInnerAudioContext({ useWebAudioImplement: false });
      audio.obeyMuteSwitch = false;
    }
    audio.stop();
    audio.src = url;
    audio.play();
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
