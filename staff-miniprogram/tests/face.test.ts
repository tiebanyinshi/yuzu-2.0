// 人脸录入（src/utils/face.ts，员工小程序 1.6.0）：几组文字与门店系统一样、页面上写什么、什么时候能再交一份。

import { describe, expect, it } from 'vitest';
import type { FaceEnrollment, MyFace } from '../../src/shared/oa';
import { FACE_PHOTO_COUNT, FACE_PHOTO_LABELS as STORE_LABELS, FACE_STATUS_LABELS as STORE_STATUS } from '../../src/shared/oa';
import { FACE_CONSENT, FACE_PHOTO_LABELS, FACE_STATUS_LABELS, faceSummary } from '../src/utils/face';

const enrollment = (over: Partial<FaceEnrollment>): FaceEnrollment => ({ id: 1, staffId: 1, staffName: '小脸', status: 'pending', submittedAt: '', reviewedAt: null, reviewerName: null, reviewNote: null, photos: [], ...over }) as FaceEnrollment;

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
    expect(ok.intro).toContain('再交一份新的');
    const renewing = faceSummary({ status: 'approved', approved: enrollment({ id: 1, status: 'approved' }), latest: enrollment({ id: 2 }) } as MyFace);
    expect(renewing).toMatchObject({ canSubmit: false, note: '新交的一份在等审核；通过以前打卡照旧用已经通过的那一份。' });
  });

  it('同意的那句话写清楚用来干什么、存在哪、谁能看', () => {
    expect(FACE_CONSENT).toContain('只用来考勤打卡');
    expect(FACE_CONSENT).toContain('存在门店系统里');
    expect(FACE_CONSENT).toContain('管考勤的人事');
  });
});
