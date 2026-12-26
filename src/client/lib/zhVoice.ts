// 浏览器自带的朗读（Web Speech API）里挑一个念中文的声音：上钟播报（lib/speech.ts）与柚子的声音（canteen-kit/voice.ts）共用。
import { useEffect, useState } from 'react';

export type VoiceLike = Pick<SpeechSynthesisVoice, 'lang' | 'name' | 'localService'>;

/** 朗读接口；没有的浏览器返回 null */
export const synth = (): SpeechSynthesis | null => (typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null);

/**
 * 从系统的声音里挑一个念中文的：普通话优先（台湾国语其次，粤语最后），女声名字优先，本机的优先；没有中文的返回 null。
 * avoidMale：明写是男声的往后排（柚子的声音用）
 */
export function pickZhVoice<V extends VoiceLike>(voices: readonly V[], { avoidMale = false } = {}): V | null {
  let best: V | null = null;
  let bestScore = -Infinity;
  for (const v of voices) {
    const lang = v.lang.replace(/_/g, '-').toLowerCase();
    let score: number;
    if (lang === 'zh-cn' || lang === 'zh' || lang.startsWith('zh-hans') || lang.startsWith('cmn')) score = 100;
    else if (lang === 'zh-tw' || lang.startsWith('zh-hant')) score = 60;
    else if (lang.startsWith('zh') || lang.startsWith('yue')) score = 40;
    else continue;
    const name = v.name.toLowerCase();
    if (/xiaoxiao|xiaoyi|xiaohan|xiaomo|xiaoxuan|xiaorui|tingting|ting-ting|meijia|huihui|yaoyao|lili|female|女/.test(name)) score += 20;
    else if (avoidMale && /yunxi|yunjian|yunyang|yunfeng|kangkang|\bmale\b|男/.test(name)) score -= 30;
    if (v.localService) score += 5;
    if (score > bestScore) {
      best = v;
      bestScore = score;
    }
  }
  return best;
}

/** 系统的声音列表：常常要等一会儿才有（安卓 Chrome 要等 voiceschanged，iPhone 有时不发这个事件） */
export function useSystemVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => synth()?.getVoices() ?? []);
  useEffect(() => {
    const s = synth();
    if (!s) return;
    const update = () => setVoices(s.getVoices());
    s.addEventListener?.('voiceschanged', update);
    const timers = [300, 1200, 3000].map((ms) => setTimeout(update, ms));
    return () => {
      s.removeEventListener?.('voiceschanged', update);
      timers.forEach(clearTimeout);
    };
  }, []);
  return voices;
}
