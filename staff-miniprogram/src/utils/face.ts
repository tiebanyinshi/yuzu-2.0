// 人脸录入（员工小程序 1.6.0，店主 2026-11-30「员工个人功能都放进小程序」，docs/STAFF_MP.md 第 11.2 节）：照网页「办公 → 人脸录入」
// （src/client/features/oa/FacePage.tsx）——拍 3 张不同角度的正脸照（正面、稍向左、稍向右），交人事审核；通过以后要人脸的考勤组才能打卡。
// 人脸照片是敏感个人信息：录入前员工自己勾选同意（默认不勾），写明用来干什么、谁看得到、存在哪。纯函数，tests/face.test.ts 核对。

import type { MyFace } from '../../../src/shared/oa';

/** 3 张、按这个先后拍（与门店系统 FACE_PHOTO_LABELS 一样） */
export const FACE_PHOTO_LABELS = ['正面', '稍向左', '稍向右'];
export const FACE_STATUS_LABELS: Record<string, string> = { pending: '待审核', approved: '已通过', rejected: '被退回', revoked: '已停用', replaced: '已换新' };

/** 录入前要员工自己勾的那一句（默认不勾） */
export const FACE_CONSENT =
  '我同意门店系统收集并保存我的人脸照片（录入的 3 张和每次刷脸打卡的自拍），只用来考勤打卡时核对是不是我本人；照片存在门店系统里，只有我自己和管考勤的人事能看。';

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
  const intro = `光线充足、不戴帽子口罩，各拍一张：${FACE_PHOTO_LABELS.join('、')}。${f.status === 'approved' ? '再交一份新的，通过以后替换现在的。' : ''}`;
  return { statusText, status: f.status, note, canSubmit: !waiting, intro };
}
