// 人脸录入（员工小程序 1.6.0，店主 2026-11-30「员工个人功能都放进小程序」，docs/STAFF_MP.md 第 11.2 节）：照网页「办公 → 人脸录入」
// （src/client/features/oa/FacePage.tsx）——拍 3 张不同角度的正脸照（正面、稍向左、稍向右），交人事审核；通过以后要人脸的考勤组才能打卡。
// 人脸照片是敏感个人信息：录入前员工自己勾选同意（默认不勾），写明用来干什么、谁看得到、存在哪。纯函数，tests/face.test.ts 核对。
// 1.13.0（人脸 2.0，主线 8.3.85）：同意书用门店系统给的《人脸信息处理说明》（GET oa/face/consent，带版本号），可以不同意（打卡用自拍）、
// 可以撤回；录入改成按提示转头（face-capture.ts），不再拍 3 张。

import type { FaceConsentState } from '../../../src/shared/oa-face';
import type { MyFace } from '../../../src/shared/oa';

/** 3 张、按这个先后拍（与门店系统 FACE_PHOTO_LABELS 一样） */
export const FACE_PHOTO_LABELS = ['正面', '稍向左', '稍向右'];
export const FACE_STATUS_LABELS: Record<string, string> = { pending: '待审核', approved: '已通过', rejected: '被退回', revoked: '已停用', replaced: '已换新' };

/** 同意的几种情况：ask 还没表态（或同意书改了版本，要重新看）；agreed 同意了当前版本；optedOut 不同意或撤回（打卡用自拍） */
export type ConsentMode = 'ask' | 'agreed' | 'optedOut';

export interface ConsentView {
  mode: ConsentMode;
  /** 同意书的每一段（门店系统给的文字按行分开） */
  paragraphs: string[];
  version: string;
  /** 同意书改了版本、以前同意的是旧版：提示重新看 */
  stale: boolean;
}

export function consentView(c: FaceConsentState): ConsentView {
  const mode: ConsentMode = c.agreed ? 'agreed' : c.optedOut ? 'optedOut' : 'ask';
  const stale = !c.agreed && !!c.latest && c.latest.kind === 'agree' && c.latest.version !== c.version;
  return { mode, paragraphs: c.text.split('\n').filter((l) => l.trim()), version: c.version, stale };
}

/** 仅当本次采集未被中止（如撤回同意、切后台）且当前仍处于已同意状态时，才允许自动提交人脸录入 */
export function canAutoSubmitFace(consent: ConsentView | null, alive: boolean): boolean {
  return alive && !!consent && consent.mode === 'agreed';
}

export interface FaceSummary {
  /** 现在：已通过 / 待审核 / 被退回 / 还没录 */
  statusText: string;
  status: 'none' | 'pending' | 'approved' | 'rejected';
  /** 被退回的原因、新交的一份还在等审核 */
  note: string;
  /** 能不能再交一份（有一份在等审核时不能） */
  canSubmit: boolean;
  /** 拍照前的那句话 */
  intro: string;
}

export function faceSummary(f: MyFace): FaceSummary {
  const latest = f.latest;
  const waiting = !!latest && latest.status === 'pending';
  let note = '';
  if (f.status === 'rejected' && latest && latest.reviewNote) note = `退回原因：${latest.reviewNote}`;
  else if (f.status === 'approved' && waiting) note = '新交的一份在等审核；通过以前打卡照旧用已经通过的那一份。';
  const statusText = f.status === 'none' ? '还没录' : (FACE_STATUS_LABELS[f.status] ?? f.status);
  const intro = `光线充足、不戴帽子口罩，按语音和画面提示正对镜头、慢慢向左、向右转头，核对通过后会自动提交人事审核。${f.status === 'approved' ? '再录一份新的，通过以后替换现在的。' : ''}`;
  return { statusText, status: f.status, note, canSubmit: !waiting, intro };
}
