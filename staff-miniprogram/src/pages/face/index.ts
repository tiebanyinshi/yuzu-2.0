// 人脸录入（稳定增强版 · 「先拍后压」+ 本地语音 + 核验通过自动提交并明确提示成败）：
//   · 同意书：门店系统给的《人脸信息处理说明》（GET oa/face/consent，带版本号），默认不勾、自己勾选才能录；
//     也可以「不同意，打卡用自拍」（POST oa/face/consent kind=decline）；同意以后能「撤回同意」（revoke）。
//   · 动态录入：提前校验相机权限 → 等摄像头 bindinitdone 与曝光稳定 → 纯原生 <camera> + takePhoto「先拍后压」采集
//     （拍摄期绝不压缩读盘、单帧偶发失败自动补拍 1 次、拍完立即切核对阶段再逐帧压缩）→ 本地内置 6 句标准普通话语音 +
//     居中人脸圆框与左右箭头引导 → 30 秒超时与弱网幂等查回交帧；
//   · 自动直接提交：服务端核验通过后自动调用 POST /oa/face/enroll（走 sendPending 操作编号与作废保护），
//     成功播报成功语音并展示醒目成功卡片，失败播报失败语音并展示具体原因卡片与重试/排查指引。

import type { StaffMpMe } from '../../../../src/shared/staffmp';
import type { FaceEnrollSaved, MyFace } from '../../../../src/shared/oa';
import type { FaceChallenge, FaceConsentState } from '../../../../src/shared/oa-face';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import { canAutoSubmitFace, consentView, faceSummary } from '../../utils/face';
import type { ConsentView, FaceSummary } from '../../utils/face';
import type { EnrollGuideState } from '../../utils/face-capture';
import { deviceSummary, ensureCameraPermission, FACE_RETAKE_CODES, runEnrollCapture, submitChallengeFrames } from '../../utils/face-capture';
import { shortTime } from '../../utils/format';
import { requireMe, toLogin } from '../../utils/guard';
import type { PendingOp } from '../../utils/pending';
import { loadPending, SAVE_FAILED, sendPending } from '../../utils/pending';
import { buzz, largeTextOn } from '../../utils/prefs';
import { disposeSpeech, prepareSpeech, speak, stopSpeech } from '../../utils/speech';
import { uuid } from '../../utils/uuid';

let me: StaffMpMe | null = null;
let gen = 0;
/** 正在拍的那一次（离开页面就作废） */
let shooting = 0;
/** 防止申请相机权限弹窗期间连续双击重入 onStart */
let starting = false;
/** 等 <camera bindinitdone> 回调的解铃函数 */
let cameraReadyResolve: (() => void) | null = null;
let cameraReadyFlag = false;

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

Page({
  data: {
    large: false,
    state: 'loading',
    error: '',
    summary: null as FaceSummary | null,
    consent: null as ConsentView | null,
    checked: false,
    /** idle 没在拍；camera 开着摄像头在拍；checking 正在核对并自动提交 */
    phase: 'idle' as 'idle' | 'camera' | 'checking',
    checkingText: '正在核对并自动提交审核，请稍等…',
    /** 实时引导状态 */
    guideStep: 1,
    guideTotal: 4,
    guideDir: 'front' as 'front' | 'left' | 'right',
    guideTitle: '正在打开摄像头…',
    guideHint: '请正对手机，把脸移到圆框正中',
    guideAligned: false,
    guideProgress: 0,
    cameraError: false,
    /** 明确结果卡片：'' | 'success' | 'fail' */
    resultKind: '' as '' | 'success' | 'fail',
    resultTitle: '',
    resultDetail: '',
    /** 本次连续失败次数（>= 3 展示排查卡片与兜底建议） */
    failCount: 0,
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
    disposeSpeech();
  },

  stopShooting() {
    shooting += 1;
    cameraReadyFlag = false;
    if (cameraReadyResolve) {
      const fn = cameraReadyResolve;
      cameraReadyResolve = null;
      fn();
    }
    stopSpeech();
    if (this.data.phase !== 'idle') this.setData({ phase: 'idle' });
  },

  showPending() {
    const p = me ? loadPending(me.staff.id, 'face_enroll') : null;
    this.setData({ pending: p ? `${shortTime(new Date(p.at).toISOString())} 的人脸录入已拍好，提交时暂未收到门店系统回复，可能已经交上了。` : '' });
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
    if (kind !== 'agree') this.stopShooting();
    this.setData({ busy: true, actionError: '' });
    try {
      const c = await call<FaceConsentState>('POST', '/oa/face/consent', { kind, version: this.data.consent.version });
      this.setData({ consent: consentView(c), checked: false, resultKind: '', resultTitle: '', resultDetail: '', failCount: 0 });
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
    if (this.data.busy) return;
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
    if (this.data.busy) {
      wx.showToast({ title: '正在提交中，请稍后再试', icon: 'none' });
      return;
    }
    if (this.data.phase !== 'idle') this.stopShooting();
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

  onCameraReady() {
    cameraReadyFlag = true;
    if (cameraReadyResolve) {
      const fn = cameraReadyResolve;
      cameraReadyResolve = null;
      fn();
    }
  },

  /** 等 <camera bindinitdone> 就绪，并留 450ms 让自动曝光与对焦稳定（最多等 2 秒避免老机型卡死） */
  async waitForCameraReady(alive: () => boolean): Promise<void> {
    if (!cameraReadyFlag) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          cameraReadyResolve = null;
          resolve();
        }, 2000);
        cameraReadyResolve = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
    if (!alive()) return;
    await wait(450);
  },

  applyGuide(g: EnrollGuideState) {
    this.setData({
      guideStep: g.stepIndex + 1,
      guideTotal: g.totalSteps,
      guideDir: g.direction,
      guideTitle: g.title,
      guideHint: g.hint,
      guideAligned: g.aligned,
      guideProgress: g.progress,
    });
  },

  showFailResult(detail: string) {
    speak('fail');
    this.setData({
      resultKind: 'fail',
      resultTitle: '人脸录入失败',
      resultDetail: detail,
      failCount: this.data.failCount + 1,
      actionError: '',
    });
  },

  showSuccessResult(note?: string) {
    buzz();
    speak('ok', { vibrate: false });
    this.setData({
      resultKind: 'success',
      resultTitle: '人脸录入成功',
      resultDetail: note || '已自动提交人事审核，审核通过后打卡即可直接刷脸。',
      failCount: 0,
      actionError: '',
      pending: '',
    });
  },

  /** 开始录入：核对权限 → 挂载并等摄像头就绪 → 领挑战（服务端同步预热） → 「先拍后压」采集 → 交帧核验 → 自动提交审核 */
  async onStart() {
    if (starting || this.data.phase !== 'idle' || this.data.busy || !me || !canAutoSubmitFace(this.data.consent, true)) return;
    if (loadPending(me.staff.id, 'face_enroll')) {
      this.showPending();
      return this.setData({ actionError: '上一次提交还没确定：先点「再提交一次」，拿到结果再说' });
    }
    starting = true;
    let perm: 'ok' | 'denied';
    try {
      perm = await ensureCameraPermission();
    } finally {
      starting = false;
    }
    if (perm === 'denied') {
      this.setData({
        cameraError: true,
        resultKind: 'fail',
        resultTitle: '人脸录入失败',
        resultDetail: '还没有开启摄像头权限：请点下方「去设置」允许员工小程序使用摄像头后重试。',
      });
      return;
    }
    if (!me || this.data.phase !== 'idle' || this.data.busy || !canAutoSubmitFace(this.data.consent, true)) return;

    const mine = ++shooting;
    const alive = () => mine === shooting;
    cameraReadyFlag = false;
    this.setData({
      phase: 'camera',
      checkingText: '正在核对并自动提交审核，请稍等…',
      guideStep: 1,
      guideTotal: 4,
      guideDir: 'front',
      guideTitle: '正在打开摄像头…',
      guideHint: '请正对手机，把脸移到圆框正中',
      guideAligned: false,
      guideProgress: 4,
      cameraError: false,
      resultKind: '',
      resultTitle: '',
      resultDetail: '',
      actionError: '',
    });
    // 自动把摄像头取景框滚到视野中央，避免小屏或大字模式下取景框被挤出屏幕
    try {
      wx.pageScrollTo({ selector: '#face-camera-anchor', duration: 200 });
    } catch {
      // 忽略
    }

    try {
      await prepareSpeech();
      // 并行等待摄像头就绪与服务端创建挑战（服务端在创建挑战时会立刻预热人脸模型）
      const [challenge] = await Promise.all([call<FaceChallenge>('POST', '/oa/face/challenge', { purpose: 'enroll' }), this.waitForCameraReady(alive)]);
      if (!canAutoSubmitFace(this.data.consent, alive())) return;
      const camera = wx.createCameraContext();
      const captured = await runEnrollCapture(camera, challenge.actions, {
        alive,
        onGuide: (g) => {
          if (alive()) this.applyGuide(g);
        },
        onVoice: (key) => {
          if (alive()) speak(key);
        },
        onEncoding: (text) => {
          if (alive()) this.setData({ phase: 'checking', checkingText: text || '正在压缩照片，请稍等…' });
        },
      });
      if (!canAutoSubmitFace(this.data.consent, alive())) return;
      this.setData({ phase: 'checking', checkingText: '正在上传门店系统核对，请稍等…' });
      const result = await submitChallengeFrames(challenge.id, captured.frames, {
        captureMode: captured.mode,
        device: deviceSummary(),
      });
      if (!canAutoSubmitFace(this.data.consent, alive())) return;
      if (result.blocked) {
        this.showFailResult(result.message || '未通过活体或照片质量核验，请调整光线与角度后重新录入');
        return;
      }
      // 核验通过：自动直接提交人事审核（不让员工再手动点一次，防漏交）
      await this.autoSubmitEnroll(challenge.id, alive, result.faceResult === 'pending' ? '人脸核对服务暂时不可用，已自动提交照片由人事审核。' : undefined);
    } catch (e) {
      if (!canAutoSubmitFace(this.data.consent, alive())) return;
      if (isApiError(e) && e.status === 401) return toLogin();
      this.showFailResult(`没拍完：${messageOf(e)}`);
    } finally {
      if (alive()) this.setData({ phase: 'idle' });
    }
  },

  /** 核验通过后自动提交审核（走 sendPending 操作编号与防重作废机制） */
  async autoSubmitEnroll(captureId: string, alive: () => boolean, successNote?: string) {
    if (!me || !canAutoSubmitFace(this.data.consent, alive())) return;
    const consent = this.data.consent;
    if (!consent) return;
    const clientKey = uuid();
    const op: PendingOp = {
      staffId: me.staff.id,
      kind: 'face_enroll',
      key: clientKey,
      path: '/oa/face/enroll',
      body: { clientKey, captureId, consentVersion: consent.version },
      at: Date.now(),
      label: '人脸录入',
    };
    this.setData({ busy: true, checkingText: '核对通过，正在自动提交人事审核…' });
    try {
      await this.send(op, successNote);
    } finally {
      this.setData({ busy: false });
    }
  },

  onCameraError() {
    shooting += 1;
    cameraReadyFlag = false;
    stopSpeech();
    this.setData({
      cameraError: true,
      phase: 'idle',
      resultKind: 'fail',
      resultTitle: '人脸录入失败',
      resultDetail: '打不开摄像头：请在设置里允许员工小程序使用摄像头，或关闭占用相机的其他应用后重试。',
    });
  },

  onOpenSetting() {
    wx.openSetting({
      success: (r) => {
        if (r.authSetting['scope.camera']) this.setData({ cameraError: false, actionError: '', resultKind: '', resultTitle: '', resultDetail: '' });
      },
    });
  },

  async send(op: PendingOp, successNote?: string) {
    const r = await sendPending<FaceEnrollSaved>(op);
    if (r.status === 'ok' || r.status === 'confirmed') {
      this.showSuccessResult(successNote);
      await this.load();
      return;
    }
    if (r.status === 'not_sent') {
      this.showFailResult(SAVE_FAILED);
    } else if (r.status === 'signed_out') {
      toLogin();
    } else if (r.status === 'blocked') {
      this.setData({ actionError: '上一次提交还没确定：先点「再提交一次」，拿到结果再说' });
    } else if (r.status === 'rejected') {
      const code = isApiError(r.error) ? r.error.code : '';
      this.showFailResult(messageOf(r.error));
      if (FACE_RETAKE_CODES.indexOf(code) >= 0) {
        // 核验或拍摄失效：保留失败提示供员工重录
      }
      if (code === 'FACE_PENDING' || code === 'FACE_CONSENT_REQUIRED' || code === 'FACE_CONSENT_STALE') await this.load();
    } else {
      this.setData({ actionError: '已拍好，但提交审核时暂未收到门店系统回复：点上面的「再提交一次（不会重复）」即可，不用重拍' });
    }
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
