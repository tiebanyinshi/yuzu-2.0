// 人脸录入（员工小程序 1.6.0，店主 2026-11-30「员工个人功能都放进小程序」，docs/STAFF_MP.md 第 11.2 节）：
// 照网页「办公 → 人脸录入」——现在的状态（还没录、待审核、被退回写原因、已通过），用前置摄像头拍 3 张（正面、稍向左、稍向右；不能从相册选），
// 交人事审核；有一份在等审核时不能再交。人脸照片是敏感个人信息：拍之前员工自己勾选同意（默认不勾），写明用来干什么、谁看得到。
// 3 张一张一张传（门店系统一个人同时只能传一个），再带操作编号提交；没收到结果的只能原样重提，被拒时先作废原编号（oa_face_enroll）。
// 接口：GET /api/oa/face/me、POST /api/oa/attachments、POST /api/oa/face/enroll（网页同一套）。

import type { StaffMpMe } from '../../../../src/shared/staffmp';
import type { FaceEnrollSaved, MyFace } from '../../../../src/shared/oa';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import { FACE_CONSENT, FACE_PHOTO_LABELS, faceSummary } from '../../utils/face';
import type { FaceSummary } from '../../utils/face';
import { shortTime } from '../../utils/format';
import { requireMe, toLogin } from '../../utils/guard';
import type { PendingOp } from '../../utils/pending';
import { loadPending, SAVE_FAILED, sendPending } from '../../utils/pending';
import { choosePhotos, uploadPhoto } from '../../utils/photo';
import { largeTextOn } from '../../utils/prefs';
import { uuid } from '../../utils/uuid';

let me: StaffMpMe | null = null;
let gen = 0;

Page({
  data: {
    large: false,
    state: 'loading',
    error: '',
    summary: null as FaceSummary | null,
    consentText: FACE_CONSENT,
    consent: false,
    shots: FACE_PHOTO_LABELS.map((label) => ({ label, path: '' })),
    ready: false,
    busy: false,
    progress: '',
    actionError: '',
    pending: '',
  },

  onLoad() {
    this.setData({ large: largeTextOn() });
  },

  async onShow() {
    me = await requireMe();
    if (!me) return;
    this.showPending();
    this.load();
  },

  onHide() {
    gen += 1;
  },

  onUnload() {
    gen += 1;
  },

  showPending() {
    const p = me ? loadPending(me.staff.id, 'face_enroll') : null;
    this.setData({ pending: p ? `${shortTime(new Date(p.at).toISOString())} 提交的人脸录入没收到门店系统的回复，可能已经交上了。` : '' });
  },

  async load() {
    const my = ++gen;
    try {
      const f = await call<MyFace>('GET', '/oa/face/me');
      if (my !== gen) return;
      this.setData({ state: 'ready', error: '', summary: faceSummary(f) });
    } catch (e) {
      if (my !== gen) return;
      if (isApiError(e) && e.status === 401) return toLogin();
      this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
    }
  },

  onConsent() {
    this.setData({ consent: !this.data.consent, actionError: '' });
  },

  /** 拍一张（第几张）：只能用前置摄像头现场拍 */
  async onShot(e: WechatMiniprogram.TouchEvent) {
    if (!this.data.consent) return this.setData({ actionError: '先读一下上面那段话，勾选同意以后才能拍' });
    const i = Number(e.currentTarget.dataset.index);
    try {
      const [path] = await choosePhotos(1, true, true);
      if (!path) return;
      const shots = this.data.shots.map((s, k) => (k === i ? { ...s, path } : s));
      this.setData({ shots, ready: shots.every((s) => !!s.path), actionError: '' });
    } catch (err) {
      this.setData({ actionError: messageOf(err) });
    }
  },

  async onSubmit() {
    if (!me || this.data.busy || !this.data.ready) return;
    if (!this.data.consent) return this.setData({ actionError: '先勾选同意以后才能提交' });
    if (loadPending(me.staff.id, 'face_enroll')) {
      this.showPending();
      return this.setData({ actionError: '上一次提交还没确定：先点「再提交一次」，拿到结果再说' });
    }
    this.setData({ busy: true, actionError: '' });
    try {
      // 一张一张传（门店系统一个人同时只能传一个）
      const photoIds: number[] = [];
      for (let i = 0; i < this.data.shots.length; i += 1) {
        const shot = this.data.shots[i]!;
        this.setData({ progress: `正在传第 ${i + 1} 张（${shot.label}）…` });
        try {
          photoIds.push((await uploadPhoto(shot.path, `人脸-${shot.label}`)).id);
        } catch (err) {
          this.setData({ actionError: `第 ${i + 1} 张（${shot.label}）没传上：${messageOf(err)}` });
          return;
        }
      }
      const clientKey = uuid();
      const op: PendingOp = { staffId: me.staff.id, kind: 'face_enroll', key: clientKey, path: '/oa/face/enroll', body: { clientKey, photoIds }, at: Date.now(), label: '人脸录入' };
      await this.send(op);
    } finally {
      this.setData({ busy: false, progress: '' });
    }
  },

  async send(op: PendingOp) {
    const r = await sendPending<FaceEnrollSaved>(op);
    if (r.status === 'ok' || r.status === 'confirmed') {
      wx.showToast({ title: '已提交，等人事审核', icon: 'success' });
      this.setData({ shots: FACE_PHOTO_LABELS.map((label) => ({ label, path: '' })), ready: false, pending: '' });
      await this.load();
      return;
    }
    if (r.status === 'not_sent') this.setData({ actionError: SAVE_FAILED });
    else if (r.status === 'signed_out') toLogin();
    else if (r.status === 'blocked') this.setData({ actionError: '上一次提交还没确定：先点「再提交一次」，拿到结果再说' });
    else if (r.status === 'rejected') {
      this.setData({ actionError: messageOf(r.error) });
      // 照片传上了但没用上（例如已经有一份在等审核）：重拍再交
      if (isApiError(r.error) && r.error.code === 'FACE_PENDING') await this.load();
    } else this.setData({ actionError: '没收到门店系统的回复，可能已经交上了：点上面的「再提交一次」（不会重复）' });
    this.showPending();
  },

  async onResend() {
    const p = me ? loadPending(me.staff.id, 'face_enroll') : null;
    if (!p || this.data.busy) return;
    this.setData({ busy: true, actionError: '' });
    try {
      await this.send(p);
    } finally {
      this.setData({ busy: false });
    }
  },

  onRetry() {
    this.setData({ state: 'loading' });
    this.load();
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },
});
