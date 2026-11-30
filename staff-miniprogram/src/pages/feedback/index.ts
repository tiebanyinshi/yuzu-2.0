// 跟柚子说（员工小程序 1.8.0，WCP 应用工作台第 3 批；店主「『跟柚子说』在小程序上单独成一个功能」）：
// 选「想要柚子做的」或「碎碎念」，写几句发给柚子（每人每天最多 20 条，一条最多 500 字）；下面列自己说过的（最近 50 条）、柚子看过没有、回了什么。
// 发带操作编号，发之前存在手机上（存不下就不发）；没收到结果的在上面写出来，只能原样重提（门店按编号回原来那一条，不会多一条）。
// 要先对上饭卡（与柚子饭堂同一个身份）；8.2.44 起发一条会提醒管柚子信箱的同事。接口：GET / POST /api/staffmp/canteen/feedback。

import type { FeedbackKind, MyFeedbackRow } from '../../../../src/shared/canteen';
import type { StaffMpMe } from '../../../../src/shared/staffmp';
import { isApiError, isOffline, messageOf } from '../../utils/api';
import { FEEDBACK_KIND_LABELS, FEEDBACK_KINDS, FEEDBACK_MAX, feedbackError, loadMyFeedback, myFeedbackView } from '../../utils/feedback';
import type { MyFeedbackView } from '../../utils/feedback';
import { shortTime } from '../../utils/format';
import { requireMe, toLogin } from '../../utils/guard';
import type { PendingOp } from '../../utils/pending';
import { loadPending, SAVE_FAILED, sendPending } from '../../utils/pending';
import { largeTextOn } from '../../utils/prefs';
import { uuid } from '../../utils/uuid';

let me: StaffMpMe | null = null;

Page({
  data: {
    large: false,
    state: 'loading',
    error: '',
    unlinked: false,
    kinds: FEEDBACK_KINDS.map((k) => ({ key: k, label: FEEDBACK_KIND_LABELS[k] })),
    kind: 'wish' as FeedbackKind,
    content: '',
    count: 0,
    max: FEEDBACK_MAX,
    sending: false,
    formError: '',
    pending: '',
    rows: [] as MyFeedbackView[],
  },

  async onShow() {
    this.setData({ large: largeTextOn() });
    me = await requireMe();
    if (!me) return;
    this.showPending();
    await this.load();
  },

  async load() {
    try {
      const rows = await loadMyFeedback();
      const now = new Date();
      this.setData({ state: 'ready', error: '', unlinked: false, rows: rows.map((r) => myFeedbackView(r, now)) });
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      if (isApiError(e) && e.code === 'CANTEEN_NOT_LINKED') return this.setData({ state: 'ready', unlinked: true });
      this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
    }
  },

  onKind(e: WechatMiniprogram.TouchEvent) {
    this.setData({ kind: e.currentTarget.dataset.key as FeedbackKind });
  },

  onInput(e: WechatMiniprogram.Input) {
    this.setData({ content: e.detail.value, count: [...e.detail.value].length, formError: '' });
  },

  async onSend() {
    if (!me || this.data.sending) return;
    if (loadPending(me.staff.id, 'feedback_submit')) {
      this.setData({ formError: '上一条还没收到结果：先点上面的「原样重提」' });
      return;
    }
    const bad = feedbackError(this.data.content);
    if (bad) return this.setData({ formError: bad });
    const clientKey = uuid();
    const content = this.data.content.trim();
    await this.send({
      staffId: me.staff.id,
      kind: 'feedback_submit',
      key: clientKey,
      path: '/canteen/feedback',
      body: { clientKey, kind: this.data.kind, content },
      at: Date.now(),
      label: `跟柚子说「${content.slice(0, 12)}${content.length > 12 ? '…' : ''}」`,
    });
  },

  async send(op: PendingOp) {
    this.setData({ sending: true, formError: '' });
    try {
      const r = await sendPending<MyFeedbackRow>(op);
      if (r.status === 'ok' || r.status === 'confirmed') {
        this.setData({ content: '', count: 0 });
        wx.showToast({ title: '柚子收到啦', icon: 'success' });
        await this.load();
      } else if (r.status === 'rejected') this.setData({ formError: messageOf(r.error) });
      else if (r.status === 'not_sent') this.setData({ formError: SAVE_FAILED });
      else if (r.status === 'signed_out') toLogin();
      else if (r.status === 'blocked') this.setData({ formError: '上一条还没收到结果：先点上面的「原样重提」' });
      else wx.showToast({ title: '没收到门店系统的回复：在上面点「原样重提」', icon: 'none' });
    } finally {
      this.setData({ sending: false });
      this.showPending();
    }
  },

  showPending() {
    if (!me) return;
    const p = loadPending(me.staff.id, 'feedback_submit');
    this.setData({ pending: p ? `${shortTime(new Date(p.at).toISOString())} 的「${p.label}」没收到门店系统的回复，可能已经发出去了。` : '' });
  },

  async onResend() {
    if (!me) return;
    const p = loadPending(me.staff.id, 'feedback_submit');
    if (!p) return this.showPending();
    await this.send(p);
  },

  onLink() {
    wx.navigateTo({ url: '/pages/meal/index' });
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
