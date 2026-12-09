// 扫码后柚子播报（店主 2026-11-10，docs/CANTEEN.md 第 18 节，K21）：负责人扫完一笔，柚子把结果念出来，不用低头看手机。
// 店主 2026-12-09 改了词、删了几句：只念下面这几句，用开源的真人感语音模型（Qwen3-TTS，Apache-2.0）配的萝莉音录音，
// 不再用手机自带的朗读（安卓 WebView 多半没有中文声音，有也是机器腔）。删掉的几种（手动登记成功、没网先记下、
// 别的原因没登记上、打开播报时那一句、刷脸暂时用不了、没收到结果）不出声，结果照旧写在屏幕上。
// 录音放在 src/client/canteen-kit/scan-voice/，按这一句的名字（ok.mp3、fail.mp3……，也认 .m4a、.ogg、.wav），重新打包就带上；
// 怎么重新生成见 docs/CANTEEN.md 第 18 节。开关在扫码页右上角，这台手机记住（默认开）。

export const SCAN_VOICE = {
  ok: '开饭！',
  fail: '陌生人，不准吃！',
  already: '打过卡啦！',
  closed: '现在不是开饭时间！',
  // 门口终端刷脸（8.3.87）：认出来、认不出（请扫码）
  faceOk: '刷脸成功，可以开饭！',
  faceMiss: '没认出来，请扫饭卡码！',
  // 门口终端自动刷脸分情况播报（店主 2026-12-07 FV25：不念员工名字）：没看清、画面晃、不止一个人时提醒一句再认一次
  faceLook: '请正对镜头，摘下口罩。',
  faceSteady: '请站稳别动。',
  faceOne: '请一个一个来。',
} as const;
export type ScanVoiceKey = keyof typeof SCAN_VOICE;

export const SCAN_VOICE_KEYS = Object.keys(SCAN_VOICE) as ScanVoiceKey[];
/** 按 SCAN_VOICE_KEYS 的顺序排好的句子（交给 useYuzuVoice） */
export const SCAN_VOICE_LINES: readonly string[] = SCAN_VOICE_KEYS.map((k) => SCAN_VOICE[k]);
export const scanVoiceIndex = (key: ScanVoiceKey) => SCAN_VOICE_KEYS.indexOf(key);

/** 扫码播报的开关记在这台手机上（与开场动画的声音分开记） */
export const SCAN_VOICE_PREF = 'yuzu.canteen.scanVoice.v1';

/**
 * 认不出是汤崎的人：不是柚子饭堂的饭卡码、码对不上、码过期、这个人停用了、没有这位员工、照片里没找到二维码。
 * 不在开饭时间念「现在不是开饭时间」；手机时间不对、24 小时以前扫的、手机存不下记录这些不是认人的问题，不出声，看屏幕上写的原因。
 */
const NOT_RECOGNIZED = new Set(['CODE_INVALID', 'CODE_EXPIRED', 'EMPLOYEE_INACTIVE', 'NOT_FOUND', 'NO_QR']);

export type ScanShown = { status: 'ok' | 'already' | 'queued' } | { status: 'error'; code: string };

/** 这一笔该念哪一句（null 不出声）：manual 是负责人手动登记的（不是扫码），登记成功不念（店主 2026-12-09） */
export function scanVoiceKey(shown: ScanShown, manual = false): ScanVoiceKey | null {
  switch (shown.status) {
    case 'ok':
      return manual ? null : 'ok';
    case 'already':
      return 'already';
    case 'queued':
      return null;
    default:
      if (NOT_RECOGNIZED.has(shown.code)) return 'fail';
      return shown.code === 'NOT_MEAL_TIME' ? 'closed' : null;
  }
}

// 录好的音频：文件名就是这一句的名字（打包时 Vite 按目录里有的文件生成地址；没有这个目录就是空的）
const RECORDED = import.meta.glob('./scan-voice/*.{mp3,m4a,ogg,wav}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
export const SCAN_VOICE_RECORDED: readonly (string | undefined)[] = SCAN_VOICE_KEYS.map(
  (k) => Object.entries(RECORDED).find(([path]) => path.endsWith(`/${k}.mp3`) || new RegExp(`/${k}\\.(m4a|ogg|wav)$`).test(path))?.[1],
);

/** 刷脸没认出来的原因（与 @shared/canteen-terminal 的 CanteenFaceMiss 同一组） */
type FaceMissReason = 'no_face' | 'many_faces' | 'unsteady' | 'unreadable' | 'no_match' | 'ambiguous';
/** 能照着改的几种：提醒一句，再认一次 */
const FACE_GUIDE: Partial<Record<FaceMissReason, ScanVoiceKey>> = { no_face: 'faceLook', unsteady: 'faceSteady', many_faces: 'faceOne' };

/**
 * 刷脸没认出来念哪一句（店主 2026-12-07 FV22 改、FV25）：
 * retry 自动刷脸还要再认一次——能照着改的提醒一句（请正对镜头……），别的不出声，免得没认完就叫人去扫码；
 * final 自动刷脸认完了还是认不出——「没认出来，请扫饭卡码」；
 * manual 手动点的——能照着改的提醒一句（再点一次），别的请扫码
 */
export function faceMissVoice(reason: FaceMissReason, phase: 'retry' | 'final' | 'manual'): ScanVoiceKey | null {
  if (phase === 'final') return 'faceMiss';
  return FACE_GUIDE[reason] ?? (phase === 'manual' ? 'faceMiss' : null);
}

/** 刷脸被门店系统拒绝（不是认不出）念哪一句：不在开饭时间；这个人刚停用或撤回了同意（当认不出）；别的（刷脸暂时用不了）不出声 */
export function faceErrorVoice(code: string): ScanVoiceKey | null {
  if (code === 'NOT_MEAL_TIME') return 'closed';
  return code === 'FACE_CHANGED' ? 'faceMiss' : null;
}
