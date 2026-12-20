// 人脸录入（src/utils/face.ts，员工小程序 1.6.0）：几组文字与门店系统一样、页面上写什么、什么时候能再交一份。

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FaceEnrollment, MyFace } from '../../src/shared/oa';
import { FACE_PHOTO_COUNT, FACE_PHOTO_LABELS as STORE_LABELS, FACE_STATUS_LABELS as STORE_STATUS } from '../../src/shared/oa';
import { FACE_CONSENT_TEXT, FACE_CONSENT_VERSION } from '../../src/shared/oa-face';
import { canAutoSubmitFace, consentView, FACE_PHOTO_LABELS, FACE_STATUS_LABELS, faceSummary } from '../src/utils/face';

const enrollment = (over: Partial<FaceEnrollment>): FaceEnrollment =>
  ({ id: 1, staffId: 1, staffName: '小脸', status: 'pending', submittedAt: '', reviewedAt: null, reviewerName: null, reviewNote: null, photos: [], ...over }) as FaceEnrollment;

describe('人脸录入', () => {
  it('3 张的先后、状态文字与门店系统一样', () => {
    expect(FACE_PHOTO_LABELS).toEqual([...STORE_LABELS]);
    expect(FACE_PHOTO_LABELS).toHaveLength(FACE_PHOTO_COUNT);
    expect(FACE_STATUS_LABELS).toEqual(STORE_STATUS);
  });

  it('还没录、待审核、被退回、已通过', () => {
    expect(faceSummary({ status: 'none', approved: null, latest: null } as MyFace)).toMatchObject({ statusText: '还没录', canSubmit: true, note: '' });
    expect(faceSummary({ status: 'pending', approved: null, latest: enrollment({}) } as MyFace)).toMatchObject({ statusText: '待审核', canSubmit: false });
    expect(faceSummary({ status: 'rejected', approved: null, latest: enrollment({ status: 'rejected', reviewNote: '照片太暗' }) } as MyFace)).toMatchObject({
      statusText: '被退回',
      note: '退回原因：照片太暗',
      canSubmit: true,
    });
    const ok = faceSummary({ status: 'approved', approved: enrollment({ status: 'approved' }), latest: enrollment({ status: 'approved' }) } as MyFace);
    expect(ok).toMatchObject({ statusText: '已通过', canSubmit: true });
    expect(ok.intro).toContain('再录一份新的');
    expect(ok.intro).toContain('转头');
    const renewing = faceSummary({ status: 'approved', approved: enrollment({ id: 1, status: 'approved' }), latest: enrollment({ id: 2 }) } as MyFace);
    expect(renewing).toMatchObject({ canSubmit: false, note: '新交的一份在等审核；通过以前打卡照旧用已经通过的那一份。' });
  });

  it('同意书（1.13.0）：用门店系统给的文字，分段显示；同意了、不同意 / 撤回、还没表态、版本改了要重看', () => {
    const base = { version: FACE_CONSENT_VERSION, text: FACE_CONSENT_TEXT, latest: null, agreed: false, optedOut: false };
    const ask = consentView(base);
    expect(ask).toMatchObject({ mode: 'ask', stale: false, version: FACE_CONSENT_VERSION });
    expect(ask.paragraphs).toEqual(FACE_CONSENT_TEXT.split('\n'));
    expect(consentView({ ...base, agreed: true, latest: { kind: 'agree', version: FACE_CONSENT_VERSION, at: '' } }).mode).toBe('agreed');
    expect(consentView({ ...base, optedOut: true, latest: { kind: 'decline', version: FACE_CONSENT_VERSION, at: '' } }).mode).toBe('optedOut');
    expect(consentView({ ...base, optedOut: true, latest: { kind: 'revoke', version: FACE_CONSENT_VERSION, at: '' } }).mode).toBe('optedOut');
    expect(consentView({ ...base, latest: { kind: 'agree', version: '2026-01-01', at: '' } })).toMatchObject({ mode: 'ask', stale: true });
  });

  it('撤回或中止采集时拦截自动提交（防误重新同意）', () => {
    const base = { version: FACE_CONSENT_VERSION, text: FACE_CONSENT_TEXT, latest: null, agreed: false, optedOut: false };
    const agreed = consentView({ ...base, agreed: true, latest: { kind: 'agree', version: FACE_CONSENT_VERSION, at: '' } });
    const optedOut = consentView({ ...base, optedOut: true, latest: { kind: 'revoke', version: FACE_CONSENT_VERSION, at: '' } });
    const ask = consentView(base);

    expect(canAutoSubmitFace(agreed, true)).toBe(true);
    expect(canAutoSubmitFace(agreed, false)).toBe(false);
    expect(canAutoSubmitFace(optedOut, true)).toBe(false);
    expect(canAutoSubmitFace(ask, true)).toBe(false);
    expect(canAutoSubmitFace(null, true)).toBe(false);

    const pageSrc = readFileSync(resolve(__dirname, '../src/pages/face/index.ts'), 'utf8');
    expect(pageSrc).toContain("if (kind !== 'agree') this.stopShooting();");
    expect(pageSrc).toContain("if (this.data.phase !== 'idle') this.stopShooting();");
    expect(pageSrc).toContain('canAutoSubmitFace(this.data.consent, alive())');
  });
});
