// 人脸录入（员工小程序 1.6.0 起；1.13.0 改成人脸 2.0，主线 8.3.82，docs/FACE_V2.md 第 10 节、docs/STAFF_MP.md 第 11.2 节）：
//   · 同意书：门店系统给的《人脸信息处理说明》（GET oa/face/consent，带版本号），默认不勾、自己勾选才能录；
//     也可以「不同意，打卡用自拍」（POST oa/face/consent kind=decline）；同意以后能「撤回同意」（revoke：马上停用录入、删特征与照片，先二次确认）。
//   · 动态录入（店主 2026-12-05「做成市面上比较成熟的转头那个，中间有语音提示」）：前置摄像头实时画面 + 字幕 + 语音（微信同声传译插件），
//     按提示正对、慢慢向左、向右转头（顺序随机，服务端给），约 8 秒；交帧给门店系统判（活体、质量），没录好说原因、重来；
//     录好了点「提交审核」（带拍摄编号 captureId 与同意书版本，10 分钟内、只能交一次）。
//   · 提交带操作编号，没收到结果的只能原样重提，被拒时先作废原编号（oa_face_enroll，同 1.6.0）。

import type { StaffMpMe } from '../../../../src/shared/staffmp';
import type { FaceEnrollSaved, MyFace } from '../../../../src/shared/oa';
import type { FaceChallenge, FaceChallengeResult, FaceConsentState } from '../../../../src/shared/oa-face';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import { consentView, faceSummary } from '../../utils/face';
import type { ConsentView, FaceSummary } from '../../utils/face';
import { captureScript, FACE_RETAKE_CODES, runScript, scriptPhrases } from '../../utils/face-capture';
import { shortTime } from '../../utils/format';
import { requireMe, toLogin } from '../../utils/guard';
import type { PendingOp } from '../../utils/pending';
import { loadPending, SAVE_FAILED, sendPending } from '../../utils/pending';
import { largeTextOn } from '../../utils/prefs';
import { prepareSpeech, speak, stopSpeech } from '../../utils/speech';
import { uuid } from '../../utils/uuid';

let me: StaffMpMe | null = null;
let gen = 0;
/** 正在拍的那一次（离开页面就作废） */
let shooting = 0;

Page({
  data: {
    large: false,
    state: 'loading',
    error: '',
    summary: null as FaceSummary | null,
    consent: null as ConsentView | null,
    checked: false,
    /** idle 没在拍；camera 开着摄像头在拍；checking 交给门店系统判 */
    phase: 'idle' as 'idle' | 'camera' | 'checking',
    prompt: '',
    cameraError: false,
    /** 录好了、能提交的那一次拍摄 */
    captureId: '',
    captureNote: '',
    busy: false,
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
    this.stopShooting();
  },

  onUnload() {
    gen += 1;
    this.stopShooting();
  },

  stopShooting() {
    shooting += 1;
    stopSpeech();
    if (this.data.phase === 'camera') this.setData({ phase: 'idle', prompt: '' });
  },

  showPending() {
    const p = me ? loadPending(me.staff.id, 'face_enroll') : null;
    this.setData({ pending: p ? `${shortTime(new Date(p.at).toISOString())} 提交的人脸录入没收到门店系统的回复，可能已经交上了。` : '' });
  },

  async load() {
    const my = ++gen;
    try {
      const [f, c] = await Promise.all([call<MyFace>('GET', '/oa/face/me'), call<FaceConsentState>('GET', '/oa/face/consent')]);
      if (my !== gen) return;
      this.setData({ state: 'ready', error: '', summary: faceSummary(f), consent: consentView(c) });
    } catch (e) {
      if (my !== gen) return;
      if (isApiError(e) && e.status === 401) return toLogin();
      this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
    }
  },

  onCheck() {
    this.setData({ checked: !this.data.checked, actionError: '' });
  },

  async consent(kind: 'agree' | 'decline' | 'revoke') {
    if (!this.data.consent || this.data.busy) return;
    this.setData({ busy: true, actionError: '' });
    try {
      const c = await call<FaceConsentState>('POST', '/oa/face/consent', { kind, version: this.data.consent.version });
      this.setData({ consent: consentView(c), checked: false, captureId: '', captureNote: '' });
      if (kind !== 'agree') await this.load();
      wx.showToast({ title: kind === 'agree' ? '已同意' : kind === 'decline' ? '已记下：打卡用自拍' : '已撤回同意', icon: 'success' });
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      this.setData({ actionError: messageOf(e) });
      if (isApiError(e) && e.code === 'FACE_CONSENT_STALE') await this.load();
    } finally {
      this.setData({ busy: false });
    }
  },

  onAgree() {
    if (!this.data.checked) return this.setData({ actionError: '先读一下上面的说明，勾选同意以后才能录' });
    this.consent('agree');
  },

  onDecline() {
    wx.showModal({
      title: '不用人脸？',
      content: '不同意的，要人脸的考勤组打卡改成定位 + 自拍一张，由人事核对，不影响考勤与工资。以后想用可以回来同意。',
      confirmText: '不同意',
      cancelText: '再想想',
      success: (r) => {
        if (r.confirm) this.consent('decline');
      },
    });
  },

  onRevoke() {
    wx.showModal({
      title: '撤回同意？',
      content: '撤回以后马上停用你的人脸录入，删掉人脸特征与录入照片；要人脸的考勤组打卡改成定位 + 自拍。以后想用要重新同意、重新录。',
      confirmText: '撤回',
      cancelText: '不撤回',
      success: (r) => {
        if (r.confirm) this.consent('revoke');
      },
    });
  },

  /** 开始录入：开摄像头 → 领拍摄 → 按提示抓帧 → 交给门店系统判 */
  async onStart() {
    if (this.data.phase !== 'idle' || this.data.busy) return;
    const mine = ++shooting;
    const alive = () => mine === shooting;
    this.setData({ phase: 'camera', prompt: '正在准备…', cameraError: false, captureId: '', captureNote: '', actionError: '' });
    try {
      const challenge = await call<FaceChallenge>('POST', '/oa/face/challenge', { purpose: 'enroll' });
      await prepareSpeech(scriptPhrases('enroll', challenge.actions));
      if (!alive()) return;
      const camera = wx.createCameraContext();
      const frames = await runScript(
        camera,
        captureScript('enroll', challenge.actions),
        (text) => {
          this.setData({ prompt: text });
          speak(text);
        },
        alive,
      );
      if (!alive()) return;
      this.setData({ phase: 'checking', prompt: '' });
      const result = await call<FaceChallengeResult>('POST', `/oa/face/challenge/${challenge.id}/frames`, { frames });
      if (!alive()) return;
      speak(result.blocked ? '没录好，请再来一次' : '录好了');
      if (result.blocked) this.setData({ actionError: result.message || '没录好，请再来一次' });
      else this.setData({ captureId: challenge.id, captureNote: result.message || '录好了：点「提交审核」交给人事（10 分钟内）' });
    } catch (e) {
      if (!alive()) return;
      if (isApiError(e) && e.status === 401) return toLogin();
      this.setData({ actionError: `没拍完：${messageOf(e)}；请重来` });
    } finally {
      if (alive()) this.setData({ phase: 'idle', prompt: '' });
    }
  },

  onCameraError() {
    shooting += 1;
    this.setData({ cameraError: true, phase: 'idle', prompt: '', actionError: '打不开摄像头：请在设置里允许用摄像头' });
  },

  onOpenSetting() {
    wx.openSetting({ success: (r) => r.authSetting['scope.camera'] && this.setData({ cameraError: false, actionError: '' }) });
  },

  async onSubmit() {
    if (!me || this.data.busy || !this.data.captureId || !this.data.consent) return;
    if (loadPending(me.staff.id, 'face_enroll')) {
      this.showPending();
      return this.setData({ actionError: '上一次提交还没确定：先点「再提交一次」，拿到结果再说' });
    }
    const clientKey = uuid();
    const op: PendingOp = {
      staffId: me.staff.id,
      kind: 'face_enroll',
      key: clientKey,
      path: '/oa/face/enroll',
      body: { clientKey, captureId: this.data.captureId, consentVersion: this.data.consent.version },
      at: Date.now(),
      label: '人脸录入',
    };
    this.setData({ busy: true, actionError: '' });
    try {
      await this.send(op);
    } finally {
      this.setData({ busy: false });
    }
  },

  async send(op: PendingOp) {
    const r = await sendPending<FaceEnrollSaved>(op);
    if (r.status === 'ok' || r.status === 'confirmed') {
      wx.showToast({ title: '已提交，等人事审核', icon: 'success' });
      this.setData({ captureId: '', captureNote: '', pending: '' });
      await this.load();
      return;
    }
    if (r.status === 'not_sent') this.setData({ actionError: SAVE_FAILED });
    else if (r.status === 'signed_out') toLogin();
    else if (r.status === 'blocked') this.setData({ actionError: '上一次提交还没确定：先点「再提交一次」，拿到结果再说' });
    else if (r.status === 'rejected') {
      this.setData({ actionError: messageOf(r.error) });
      const code = isApiError(r.error) ? r.error.code : '';
      // 没录好、拍摄过期或用过：清掉这次拍摄，重录；同意书没同意或改了版本、已经有一份在等审核：刷新
      if (FACE_RETAKE_CODES.indexOf(code) >= 0) this.setData({ captureId: '', captureNote: '' });
      if (code === 'FACE_PENDING' || code === 'FACE_CONSENT_REQUIRED' || code === 'FACE_CONSENT_STALE') await this.load();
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
    if (this.data.phase === 'idle') await this.load();
    wx.stopPullDownRefresh();
  },
});
