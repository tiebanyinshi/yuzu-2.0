// 打卡（docs/STAFF_MP.md 第 2.2、2.8 节，SP13、SP15、SP16）：
//   · 大字的此刻（门店的钟），下面写门店系统回的「下一张卡」；主按钮只有上班打卡、已到下班时间的下班打卡；
//     没到下班时间只有文字按钮「提前下班」，先确认「会记早退」；
//   · 要定位的考勤组才取位置（WGS-84，与打卡点同一个坐标系）；没给定位权限的说清楚、给「去打开定位」；
//   · 打卡围栏（WCP RD-05，1.2.2，utils/fence.ts）：要定位的考勤组进页面就取位置，开着每 30 秒再取一次（wx.getLocation 正式版
//     30 秒内只认第一次），「重新定位」马上再取；不在范围内、取不到位置时打卡按钮置灰，写明离最近的打卡点多远、范围多大，
//     走进范围自动变成可点；不在范围内、考勤组允许外勤的可以改成外勤打卡。点打卡时照旧再取一次位置交给门店系统核对；
//   · 发之前看一眼有没有网：没网直接说到有信号的地方再点，不排队（打卡时间按门店系统收到的时刻记，SP16）；
//   · 不在打卡范围内、考勤组允许外勤的：写事由、现场拍一张照片，改成外勤打卡；
//   · 发出去没收到结果（超时、连不上、门店出错）：进「结果待确认」，只能按原编号原样重提（不会重复），没确定以前不打新的；
//   · 打上了：结果留在这一页，直到离开；轻振一下；
//   · 页面开着跨过了「下一张卡」的时间段：旧的按钮不给，自己去门店系统重新取（取不到每 30 秒再取一次）；
//   · 要人脸的考勤组（1.13.0 人脸 2.0，店主 2026-12-05「打卡时候要验证人脸，但是不用转头，就是直接刷脸」）：点「刷脸」开前置摄像头，
//     正对镜头约 1 秒抓两帧交给门店系统比对，打卡带 faceChallengeId（交帧后 5 分钟内、只能用一次）；摄像头打不开时退回自拍一张；
//     选了不用人脸的员工自拍一张、由人事核对。

import type { StaffMpMe } from '../../../../src/shared/staffmp';
import type { OaPunch, PunchResult, PunchToday } from '../../../../src/shared/oa';
import type { FaceChallenge, FaceChallengeResult } from '../../../../src/shared/oa-face';
import { captureScript, FACE_FRAMES_TIMEOUT_MS, FACE_RETAKE_CODES, runScript } from '../../utils/face-capture';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import { requireMe, toLogin } from '../../utils/guard';
import type { PendingOp } from '../../utils/pending';
import { loadPending, SAVE_FAILED, sendPending } from '../../utils/pending';
import { choosePhotos, uploadPhoto } from '../../utils/photo';
import { buzz, largeTextOn } from '../../utils/prefs';
import type { PunchView } from '../../utils/punch';
import { hintExpiresAt, punchResultText, punchTag, punchView } from '../../utils/punch';
import type { FenceView, FixState } from '../../utils/fence';
import { fenceView, fixFailure } from '../../utils/fence';
import { shortTime } from '../../utils/format';
import { uuid } from '../../utils/uuid';

const OUTWORK_REASON_MAX = 200;

let me: StaffMpMe | null = null;
let today: PunchToday | null = null;
let base = { now: 0, at: 0 };
let timer: number | null = null;
/** 页面显示的第几次：离开时加一，之前的请求回来对不上就不起计时器 */
let gen = 0;
/** 「下一张卡」过了时间段以后上一次去重新取的时刻（本机毫秒）：取着的、30 秒内取过的不再取 */
let refreshedAt = 0;
let refreshing = false;
/** 打卡围栏：这一页上一次取位置的结果；开着每 30 秒再取一次 */
let fix: FixState = { state: 'idle' };
let locTimer: number | null = null;
let locating = false;
/** 这一页正显示着（藏起来以后回来的取数不再起定位的计时器） */
let visible = false;
/** 正在刷的那一次（离开页面就作废） */
let shooting = 0;
const LOCATE_EVERY_MS = 30000;

interface PunchRow {
  id: number;
  time: string;
  text: string;
  sub: string;
  /** 结果的颜色（punchTag：正常绿、迟到黄、早退橙、休息日灰） */
  tone: string;
}

function rowsOf(punches: OaPunch[]): PunchRow[] {
  return punches
    .slice()
    .sort((a, b) => a.punchedAt.localeCompare(b.punchedAt))
    .map((p) => ({
      id: p.id,
      time: p.localTime,
      text: punchResultText(p).slice(p.localTime.length + 1),
      sub: [p.shiftName, p.outwork ? `外勤：${p.outworkReason ?? ''}` : p.locationName ? `${p.locationName}${p.distanceM !== null ? ` · ${p.distanceM} 米` : ''}` : '', p.makeup ? '补卡' : '']
        .filter(Boolean)
        .join(' · '),
      tone: punchTag(p).tone,
    }));
}

function deviceText(): string {
  try {
    const d = wx.getDeviceInfo();
    return `staffmp ${d.brand} ${d.model} ${d.system}`.slice(0, 200);
  } catch {
    return 'staffmp';
  }
}

function getLocation(): Promise<{ lat: number; lng: number; accuracy: number }> {
  return new Promise((resolve, reject) => {
    wx.getLocation({
      type: 'wgs84',
      isHighAccuracy: true,
      highAccuracyExpireTime: 4000,
      success: (r) => resolve({ lat: r.latitude, lng: r.longitude, accuracy: r.accuracy }),
      fail: (e) => reject(e),
    });
  });
}

function networkNone(): Promise<boolean> {
  return new Promise((resolve) => {
    wx.getNetworkType({ success: (r) => resolve(r.networkType === 'none'), fail: () => resolve(false) });
  });
}

/** AT6：这一次打卡选了「上班卡忘打了，这次打下班卡」（外勤补填时沿用） */
let forgotIn = false;

Page({
  data: {
    large: false,
    state: 'loading',
    error: '',
    view: null as PunchView | null,
    busy: false,
    actionError: '',
    locationDenied: false,
    result: '',
    resultTone: '',
    pending: null as { label: string; at: string } | null,
    outwork: false,
    outworkReason: '',
    outworkPhoto: '',
    /** 要人脸的考勤组：这次打卡的自拍（手机上的临时文件；打上了、对不上就清掉，1.6.0） */
    selfie: '',
    /** 刷脸（1.13.0）：交帧判过的拍摄编号、提示、阶段；摄像头打不开时 faceFallback 改用自拍 */
    faceId: '',
    faceNote: '',
    facePhase: 'idle' as 'idle' | 'camera' | 'checking',
    facePrompt: '',
    faceFallback: false,
    rows: [] as PunchRow[],
    /** 打卡围栏（RD-05）：不要定位的考勤组是 free，按钮照常 */
    fence: fenceView(null, { state: 'idle' }) as FenceView,
  },

  onLoad() {
    // 新开的一页：不用上一次（可能是上一位员工）的打卡数据
    me = null;
    today = null;
    fix = { state: 'idle' };
  },

  async onShow() {
    const my = ++gen;
    visible = true;
    this.setData({ large: largeTextOn() });
    me = await requireMe();
    if (!me || my !== gen) return;
    this.showPending();
    // 取到今天的打卡页以后，要定位的考勤组由 load() 起定位（第一次没取到、重试或下拉刷新才取到的也一样，Codex 审查 368990d）
    await this.load();
    if (my === gen) this.startClock();
  },

  onHide() {
    this.stopFace();
    gen += 1;
    visible = false;
    this.stopClock();
    this.stopLocating();
  },

  onUnload() {
    this.stopFace();
    gen += 1;
    visible = false;
    this.stopClock();
    this.stopLocating();
  },

  /** 要定位的考勤组：马上取一次位置，开着每 30 秒再取一次（不要定位的不取）；页面藏起来了不起 */
  startLocating() {
    this.stopLocating();
    this.renderFence();
    if (!visible || !today?.group?.gpsRequired) return;
    this.locate();
    locTimer = setInterval(() => this.locate(), LOCATE_EVERY_MS) as unknown as number;
  },

  /** 取到今天的打卡页以后：要定位而还没在定位的起定位；不要定位了的停下 */
  syncLocating() {
    if (!today?.group?.gpsRequired) this.stopLocating();
    else if (locTimer === null) this.startLocating();
  },

  stopLocating() {
    if (locTimer !== null) clearInterval(locTimer);
    locTimer = null;
  },

  /** 取一次位置；之前没取到过的先显示「正在获取定位…」（取到过的照旧显示上一次的，免得闪） */
  async locate() {
    if (locating || !today?.group?.gpsRequired) return;
    locating = true;
    const my = gen;
    if (fix.state !== 'ok') {
      fix = { state: 'locating' };
      this.renderFence();
    }
    try {
      const where = await getLocation();
      if (my !== gen) return;
      fix = { state: 'ok', lat: where.lat, lng: where.lng };
    } catch (e) {
      if (my !== gen) return;
      fix = { state: 'failed', why: fixFailure(String((e as { errMsg?: string }).errMsg ?? '')) };
    } finally {
      locating = false;
    }
    this.renderFence();
  },

  renderFence() {
    this.setData({ fence: fenceView(today?.group ?? null, fix) });
  },

  onRelocate() {
    fix = { state: 'idle' };
    this.locate();
  },

  /**
   * 不在打卡范围内、考勤组允许外勤：改成外勤打卡（写事由、拍照片）。
   * 还没到下班时间（只有「提前下班」）时外勤打的是下班卡、会记早退：先照「提前下班」一样确认（SP15，Codex 审查 368990d）
   */
  onToOutwork() {
    const v = this.data.view;
    // 小程序里打不了卡的（要刷脸、没进考勤组，view.blocked）：外勤也打不成（门店系统要刷脸照片），不给这个入口（Codex 审查 858cb20）
    if (!v || v.blocked) return;
    if (v.early && !v.primary) {
      wx.showModal({
        title: '提前下班？',
        content: `现在还没到下班时间，打外勤下班卡会记早退 ${v.earlyMinutes} 分钟。`,
        confirmText: '改外勤打卡',
        cancelText: '先不打',
        success: (r) => {
          if (r.confirm) this.setData({ outwork: true, actionError: '' });
        },
      });
      return;
    }
    this.setData({ outwork: true, actionError: '' });
  },

  startClock() {
    this.stopClock();
    timer = setInterval(() => this.tick(), 10000) as unknown as number;
  },

  stopClock() {
    if (timer !== null) clearInterval(timer);
    timer = null;
  },

  /** 门店的钟按本机时钟往前走（每 10 秒刷新一次大字与按钮）；过了「下一张卡」的时间段就去门店系统重新取 */
  tick() {
    if (!today) return;
    const now = base.now + Math.floor((Date.now() - base.at) / 60000);
    this.setData({ view: punchView(today, now) });
    const expires = hintExpiresAt(today.nextPunch);
    if (expires !== null && now >= expires && !refreshing && !this.data.busy && Date.now() - refreshedAt >= 30000) {
      refreshedAt = Date.now();
      refreshing = true;
      const my = gen;
      this.load(my).finally(() => {
        refreshing = false;
      });
    }
  },

  /** 取今天的打卡页；带了第几次显示的（计时器里重新取的），回来时已经离开就不认 */
  async load(my?: number) {
    try {
      const got = await call<PunchToday>('GET', '/oa/attendance/today');
      if (my !== undefined && my !== gen) return;
      today = got;
      base = { now: today.now, at: Date.now() };
      this.setData({ state: 'ready', view: punchView(today), rows: rowsOf(today.punches), error: '', fence: fenceView(today.group, fix) });
      this.syncLocating();
    } catch (e) {
      if (my !== undefined && my !== gen) return;
      if (isApiError(e) && e.status === 401) return toLogin();
      if (!today) this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
      else this.setData({ state: 'ready' });
    }
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },

  onRetry() {
    this.setData({ state: 'loading' });
    this.load();
  },

  showPending() {
    const p = me ? loadPending(me.staff.id, 'punch') : null;
    this.setData({ pending: p ? { label: p.label, at: shortTime(new Date(p.at).toISOString()) } : null });
  },

  onPunch() {
    if (!this.data.fence.canPunch) return;
    // AT6（店主 2026-12-06，主线 #253）：这一班还没打上班卡、已到下班打卡时段——先问这次算哪一张
    if (today && today.nextPunch.askForgotIn) {
      wx.showActionSheet({
        alertText: '还没打上班卡，已经到了下班打卡的时间。这次打卡算哪一张？',
        itemList: ['上班卡忘打了，这次打下班卡', '我现在才来上班（记迟到）'],
        success: (r) => {
          if (r.tapIndex === 0) {
            this.punch(undefined, 'out');
            wx.showToast({ title: '之后到「我的考勤」补上班卡', icon: 'none', duration: 2500 });
          } else if (r.tapIndex === 1) this.punch();
        },
      });
      return;
    }
    this.punch();
  },

  /** 要人脸的考勤组：先用前置摄像头自拍一张（不能从相册选） */
  async onSelfie() {
    try {
      const [path] = await choosePhotos(1, true, true);
      if (path) this.setData({ selfie: path, actionError: '' });
    } catch (e) {
      this.setData({ actionError: messageOf(e) });
    }
  },

  stopFace() {
    shooting += 1;
    if (this.data.facePhase === 'camera') this.setData({ facePhase: 'idle', facePrompt: '' });
  },

  /** 刷脸：正对镜头约 1 秒，抓两帧交给门店系统比对（不转头） */
  async onFaceScan() {
    if (this.data.facePhase !== 'idle' || this.data.busy) return;
    const mine = ++shooting;
    const alive = () => mine === shooting;
    this.setData({ facePhase: 'camera', facePrompt: '请正对镜头', faceId: '', faceNote: '', actionError: '' });
    try {
      const challenge = await call<FaceChallenge>('POST', '/oa/face/challenge', { purpose: 'punch' });
      if (!alive()) return;
      const frames = await runScript(wx.createCameraContext(), captureScript('punch', challenge.actions), (text) => this.setData({ facePrompt: text }), alive);
      if (!alive()) return;
      this.setData({ facePhase: 'checking', facePrompt: '' });
      const result = await call<FaceChallengeResult>('POST', `/oa/face/challenge/${challenge.id}/frames`, { frames }, undefined, FACE_FRAMES_TIMEOUT_MS);
      if (!alive()) return;
      if (result.blocked) this.setData({ actionError: result.message || '没认出来，请正对镜头再刷一次' });
      else this.setData({ faceId: challenge.id, faceNote: result.faceResult === 'pass' ? '刷好了，可以打卡' : '刷好了，可以打卡（这次由人事核对）' });
    } catch (e) {
      if (!alive()) return;
      if (isApiError(e) && e.status === 401) return toLogin();
      this.setData({ actionError: `没刷完：${messageOf(e)}；请再刷一次` });
    } finally {
      if (alive()) this.setData({ facePhase: 'idle', facePrompt: '' });
    }
  },

  /** 摄像头打不开（没给权限、设备不支持）：退回自拍一张 */
  onFaceCameraError() {
    shooting += 1;
    this.setData({ facePhase: 'idle', facePrompt: '', faceFallback: true, actionError: '打不开实时画面：改成自拍一张（也可以去设置里允许用摄像头）' });
  },

  onFaceEntry() {
    wx.navigateTo({ url: '/pages/face/index' });
  },

  onEarly() {
    const v = this.data.view;
    if (!v || !this.data.fence.canPunch) return;
    wx.showModal({
      title: '提前下班？',
      content: `现在还没到下班时间，打下班卡会记早退 ${v.earlyMinutes} 分钟。`,
      confirmText: '提前下班',
      cancelText: '先不打',
      success: (r) => {
        if (r.confirm) this.punch();
      },
    });
  },

  onOpenSetting() {
    wx.openSetting({
      success: () => {
        this.setData({ locationDenied: false, actionError: '' });
        this.onRelocate();
      },
    });
  },

  /** 打一张卡（outwork 给了就是外勤打卡；asOut：AT6 上班卡忘打了，这次记下班卡） */
  async punch(outwork?: { reason: string; photoId: number }, asOut?: 'out') {
    if (asOut) forgotIn = true;
    else if (!outwork) forgotIn = false;
    if (this.data.busy || !me || !today) return;
    if (loadPending(me.staff.id, 'punch')) {
      this.showPending();
      this.setData({ actionError: '上一次打卡还没确定：先点「再提交一次」，拿到结果再说' });
      return;
    }
    this.setData({ busy: true, actionError: '', result: '' });
    try {
      if (await networkNone()) {
        this.setData({ actionError: '现在连不上门店系统，打不了卡：到有信号的地方再点' });
        return;
      }
      let where: { lat: number; lng: number; accuracy: number } | null = null;
      // 选了不用人脸的（人脸 2.0，主线 8.3.85 安全审查）：考勤组不要定位也要带位置（取不到就不发，说清楚）
      const optedOut = !!today.group?.faceRequired && !!today.faceOptedOut;
      if (today.group?.gpsRequired || outwork || optedOut) {
        try {
          where = await getLocation();
        } catch (e) {
          const msg = String((e as { errMsg?: string }).errMsg ?? '');
          if (/system permission|privacy/i.test(msg)) {
            // 手机没给微信定位权限（或没同意隐私指引）：小程序的设置页打不开这个，说清楚去哪开
            this.setData({ actionError: '微信没有手机的定位权限：到手机的「设置 → 微信 → 位置」里打开，再回来打卡' });
          } else if (/auth|deny|denied/i.test(msg)) {
            this.setData({ locationDenied: true, actionError: '打卡要核对位置：请允许微信使用你的位置（只在打卡时取一次）' });
          } else {
            this.setData({ actionError: optedOut ? '你选了不用人脸，打卡要带定位：到窗边或室外，打开手机的定位再试' : '没取到位置：到窗边或室外，打开手机的定位再试' });
          }
          return;
        }
      }
      const body: Record<string, unknown> = { clientKey: uuid(), storeId: me.store.id, device: deviceText() };
      if (where) Object.assign(body, { lat: where.lat, lng: where.lng, accuracy: where.accuracy });
      if (outwork) body.outwork = outwork;
      // 外勤是被「不在范围内」拒了以后再填的：沿用刚才选的「上班卡忘打了」
      if (forgotIn) body.as = 'out';
      // 要人脸的考勤组：先定位、再传自拍（与网页、门店系统的先后一样：先核对位置再比对人脸）；只有要人脸的才带 faceImageId
      if (today.group?.faceRequired && this.data.faceId) {
        body.faceChallengeId = this.data.faceId;
      } else if (today.group?.faceRequired) {
        if (!this.data.selfie) {
          this.setData({
            actionError: this.data.view?.faceMode === 'live' && !this.data.faceFallback ? '这个考勤组打卡要先刷脸：点上面的「刷脸」' : '这个考勤组打卡要先自拍一张：点上面的「自拍一张」',
          });
          return;
        }
        try {
          const shot = await uploadPhoto(this.data.selfie, `打卡自拍-${today.today}`);
          body.faceImageId = shot.id;
        } catch (e) {
          this.setData({ actionError: `自拍没传上：${messageOf(e)}` });
          return;
        }
      }
      const op: PendingOp = {
        staffId: me.staff.id,
        kind: 'punch',
        key: String(body.clientKey),
        path: '/oa/attendance/punch',
        body,
        at: Date.now(),
        label: `${outwork ? '外勤打卡' : '打卡'}${forgotIn ? '（上班卡忘打，记下班卡）' : ''}`,
      };
      await this.send(op);
    } finally {
      this.setData({ busy: false });
    }
  },

  async send(op: PendingOp) {
    const r = await sendPending<PunchResult>(op);
    if (r.status === 'not_sent') return this.setData({ actionError: SAVE_FAILED });
    if (r.status === 'signed_out') return toLogin();
    if (r.status === 'blocked') {
      this.showPending();
      return this.setData({ actionError: '上一次打卡还没确定：先点「再提交一次」，拿到结果再说' });
    }
    if (r.status === 'ok') {
      buzz();
      this.setData({
        result: punchResultText(r.data.punch),
        resultTone: punchTag(r.data.punch).tone,
        pending: null,
        outwork: false,
        outworkReason: '',
        outworkPhoto: '',
        selfie: '',
        faceId: '',
        faceNote: '',
      });
      await this.load();
      return;
    }
    if (r.status === 'confirmed') {
      // 门店系统查到那一次已经打上了（拿不回当时的结果）：重新取今天的打卡
      this.setData({
        result: '那一次已经打上了（门店系统查到了），下面是今天的打卡记录',
        resultTone: '',
        pending: null,
        outwork: false,
        outworkReason: '',
        outworkPhoto: '',
        selfie: '',
        faceId: '',
        faceNote: '',
      });
      await this.load();
      return;
    }
    if (r.status === 'rejected') {
      const e = r.error;
      if (isApiError(e) && e.code === 'LOCATION_OUT' && this.data.view?.outworkAllowed) {
        this.setData({ outwork: true, actionError: e.message });
      } else if (isApiError(e) && (FACE_RETAKE_CODES.indexOf(e.code) >= 0 || e.code === 'ATTACHMENT_INVALID')) {
        // 对不上、刷脸过期或用过了、自拍没传上：清掉，重刷（重拍）一次再打
        this.setData({ selfie: '', faceId: '', faceNote: '', actionError: e.message });
      } else if (isApiError(e) && e.code === 'PUNCH_AS_OUT_NOT_ALLOWED') {
        // 这时候已经不能「先打下班卡」了（有了上班卡、换了班、还没到下班时段）：照门店系统重新取一次再打
        forgotIn = false;
        this.setData({ actionError: e.message });
        await this.load();
      } else if (isApiError(e) && (e.code === 'FACE_NOT_ENROLLED' || e.code === 'FACE_REQUIRED')) {
        // 人脸录入停用了、考勤组改成要人脸了：重新取今天的打卡页
        this.setData({ actionError: e.message });
        await this.load();
      } else {
        this.setData({ actionError: messageOf(e) });
      }
      this.showPending();
      return;
    }
    // 结果不确定：留着这一笔，只能原样重提
    this.showPending();
    this.setData({ actionError: '' });
  },

  async onResend() {
    const p = me ? loadPending(me.staff.id, 'punch') : null;
    if (!p || this.data.busy) return;
    this.setData({ busy: true, actionError: '' });
    try {
      await this.send(p);
    } finally {
      this.setData({ busy: false });
    }
  },

  onOutworkReason(e: WechatMiniprogram.Input) {
    this.setData({ outworkReason: e.detail.value });
  },

  async onOutworkPhoto() {
    try {
      const [path] = await choosePhotos(1, true);
      if (path) this.setData({ outworkPhoto: path, actionError: '' });
    } catch (e) {
      this.setData({ actionError: messageOf(e) });
    }
  },

  onCancelOutwork() {
    this.setData({ outwork: false, outworkReason: '', outworkPhoto: '', actionError: '' });
  },

  async onOutwork() {
    const reason = this.data.outworkReason.trim();
    if (!reason) return this.setData({ actionError: '请写外勤事由（在外面办什么事）' });
    if ([...reason].length > OUTWORK_REASON_MAX) return this.setData({ actionError: `外勤事由最多 ${OUTWORK_REASON_MAX} 个字` });
    if (!this.data.outworkPhoto) return this.setData({ actionError: '外勤要现场拍一张照片' });
    if (this.data.busy) return;
    this.setData({ busy: true, actionError: '' });
    let photoId = 0;
    try {
      photoId = (await uploadPhoto(this.data.outworkPhoto, 'outwork')).id;
    } catch (e) {
      this.setData({ busy: false, actionError: messageOf(e) });
      return;
    }
    this.setData({ busy: false });
    await this.punch({ reason, photoId });
  },
});
