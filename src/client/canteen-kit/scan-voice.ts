// 扫码后柚子播报（店主 2026-11-10，docs/CANTEEN.md 第 18 节，K21）：负责人扫完一笔，柚子把结果念出来，不用低头看手机。
// 店主定的两句：扫码成功「扫码成功，可以开饭！」，认不出是汤崎的人「未识别到汤崎身份，不可开饭！」；其余几种情况（已经打过卡、
// 不在开饭时间、没网先记下、手动登记、别的原因没登记上）按下面的默认念（店主 2026-11-10：照默认）。
// 有录好的音频就放录音：放在 src/client/canteen-kit/scan-voice/，按这一句的名字（ok.mp3、fail.mp3……，也认 .m4a、.ogg、.wav），
// 重新打包就带上；没有录音的用手机自带的朗读（与开场动画同一个声音，voice.ts）。开关在扫码页右上角，这台手机记住（默认开）。

export const SCAN_VOICE = {
  ok: '扫码成功，可以开饭！',
  manual: '登记成功，可以开饭！',
  fail: '未识别到汤崎身份，不可开饭！',
  already: '这一餐已经打过卡啦！',
  closed: '现在不是开饭时间！',
  queued: '已记下，联网后自动补登。',
  error: '没登记上，请看一下手机。',
  // 打开播报时念一句（不念「可以开饭」，免得旁边的人误会）
  hello: '柚子来播报扫码结果啦！',
  // 门口终端刷脸（8.3.87）：认出来、认不出（请扫码）
  faceOk: '刷脸成功，可以开饭！',
  faceMiss: '没认出来，请扫饭卡码！',
  // 门口终端自动刷脸分情况播报（店主 2026-12-07 FV25：不念员工名字）：没看清、画面晃、不止一个人时提醒一句再认一次；
  // 刷脸用不了（连不上、忙不过来）、发出去没收到结果时请先扫码
  faceLook: '请正对镜头，摘下口罩。',
  faceSteady: '请站稳别动。',
  faceOne: '请一个一个来。',
  faceDown: '刷脸暂时用不了，请扫饭卡码！',
  faceUncertain: '没收到结果，请先扫饭卡码！',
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
 * 不在开饭时间、手机时间不对、24 小时以前扫的、手机存不下记录这些不是认人的问题，念「没登记上」，看手机上写的原因。
 */
const NOT_RECOGNIZED = new Set(['CODE_INVALID', 'CODE_EXPIRED', 'EMPLOYEE_INACTIVE', 'NOT_FOUND', 'NO_QR']);

export type ScanShown = { status: 'ok' | 'already' | 'queued' } | { status: 'error'; code: string };

/** 这一笔该念哪一句：manual 是负责人手动登记的（不是扫码） */
export function scanVoiceKey(shown: ScanShown, manual = false): ScanVoiceKey {
  switch (shown.status) {
    case 'ok':
      return manual ? 'manual' : 'ok';
    case 'already':
      return 'already';
    case 'queued':
      return 'queued';
    default:
      if (NOT_RECOGNIZED.has(shown.code)) return 'fail';
      return shown.code === 'NOT_MEAL_TIME' ? 'closed' : 'error';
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

/** 刷脸被门店系统拒绝（不是认不出）念哪一句：不在开饭时间；这个人刚停用或撤回了同意（当认不出）；别的都是刷脸暂时用不了 */
export function faceErrorVoice(code: string): ScanVoiceKey {
  if (code === 'NOT_MEAL_TIME') return 'closed';
  return code === 'FACE_CHANGED' ? 'faceMiss' : 'faceDown';
}
