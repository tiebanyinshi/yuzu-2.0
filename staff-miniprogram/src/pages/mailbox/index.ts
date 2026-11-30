// 柚子信箱（员工小程序 1.8.0，WCP 应用工作台第 3 批；店主「信箱人事来回，小程序里人事账号会有专门的提醒」）：
// 管柚子信箱的同事（8.2.44 起是人力行政部，看岗位的 canteen.menu / checkin / mailbox）看员工在「跟柚子说」里的留言：没看过的在前，
// 能标看过、回一句话（回信自动算看过；再回一次是改回信，员工看到的是最新的那句）。与后台「应用工作台 → 柚子饭堂 → 柚子信箱」是同一份。
// 回信带操作编号，发之前存在手机上（存不下就不发）；没收到结果的在上面写出来，只能原样重提，重提被拒先在门店作废原编号（canteen_reply）再下结论。
// 新留言的通知（8.2.44）点开到这一页；首页也提醒没看过的条数。接口：GET /api/staffmp/canteen/mailbox，POST …/:id/read、…/:id/reply。

import type { CanteenFeedbackRow } from '../../../../src/shared/canteen';
import type { StaffMpMe } from '../../../../src/shared/staffmp';
import { isApiError, isOffline, messageOf } from '../../utils/api';
import type { MailboxFilter, MailboxView } from '../../utils/feedback';
import { loadMailbox, MAILBOX_FILTERS, mailboxView, markMailboxRead, REPLY_MAX, replyError } from '../../utils/feedback';
import { shortTime } from '../../utils/format';
import { requireMe, toLogin } from '../../utils/guard';
import type { PendingOp } from '../../utils/pending';
import { listPending, SAVE_FAILED, sendPending } from '../../utils/pending';
import { largeTextOn } from '../../utils/prefs';
import { uuid } from '../../utils/uuid';

let me: StaffMpMe | null = null;
let rows: CanteenFeedbackRow[] = [];

Page({
  data: {
    large: false,
    state: 'loading',
    error: '',
    filters: MAILBOX_FILTERS,
    filter: 'unread' as MailboxFilter,
    unread: 0,
    total: 0,
    items: [] as MailboxView[],
    pending: [] as { key: string; text: string }[],
    busy: false,
    // 回信
    replyId: 0,
    replyTo: '',
    replyText: '',
    replyMax: REPLY_MAX,
    replyError: '',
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
      const list = await loadMailbox(this.data.filter);
      rows = list.rows;
      this.render();
      this.setData({ state: 'ready', error: '', unread: list.unread, total: list.total });
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
    }
  },

  render() {
    const now = new Date();
    this.setData({ items: rows.map((r) => mailboxView(r, now)) });
  },

  onFilter(e: WechatMiniprogram.TouchEvent) {
    const f = e.currentTarget.dataset.key as MailboxFilter;
    if (f === this.data.filter) return;
    this.setData({ filter: f, state: 'loading' });
    this.load();
  },

  /** 换成门店回来的那一条（看过、回信以后） */
  replace(row: CanteenFeedbackRow) {
    const i = rows.findIndex((r) => r.id === row.id);
    if (i >= 0) rows[i] = row;
    this.render();
  },

  async onRead(e: WechatMiniprogram.TouchEvent) {
    if (this.data.busy) return;
    const id = Number(e.currentTarget.dataset.id);
    this.setData({ busy: true });
    try {
      const row = await markMailboxRead(id);
      this.replace(row);
      this.setData({ unread: Math.max(0, this.data.unread - 1) });
    } catch (err) {
      if (isApiError(err) && err.status === 401) return toLogin();
      wx.showToast({ title: messageOf(err), icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  // ── 回信 ──

  onReply(e: WechatMiniprogram.TouchEvent) {
    const r = rows.find((x) => x.id === Number(e.currentTarget.dataset.id));
    if (!r || !me) return;
    if (listPending(me.staff.id, 'mailbox_reply').some((p) => p.ref === r.id)) {
      wx.showToast({ title: '给这一条的回信还没收到结果：先点上面的「原样重提」', icon: 'none' });
      return;
    }
    this.setData({ replyId: r.id, replyTo: r.name, replyText: r.reply ?? '', replyError: '' });
  },

  onReplyInput(e: WechatMiniprogram.Input) {
    this.setData({ replyText: e.detail.value, replyError: '' });
  },

  onCloseReply() {
    if (!this.data.busy) this.setData({ replyId: 0 });
  },

  async onSendReply() {
    if (!me || this.data.busy) return;
    const bad = replyError(this.data.replyText);
    if (bad) return this.setData({ replyError: bad });
    const id = this.data.replyId;
    const reply = this.data.replyText.trim();
    const clientKey = uuid();
    await this.send({
      staffId: me.staff.id,
      kind: 'mailbox_reply',
      ref: id,
      key: clientKey,
      path: `/canteen/mailbox/${id}/reply`,
      body: { clientKey, reply },
      at: Date.now(),
      label: `给${this.data.replyTo}回信「${reply.slice(0, 12)}${reply.length > 12 ? '…' : ''}」`,
    });
  },

  async send(op: PendingOp) {
    this.setData({ busy: true, replyError: '' });
    try {
      const r = await sendPending<CanteenFeedbackRow>(op);
      if (r.status === 'ok') {
        this.replace(r.data);
        this.setData({ replyId: 0 });
        wx.showToast({ title: '回好了', icon: 'success' });
      } else if (r.status === 'confirmed') {
        this.setData({ replyId: 0 });
        wx.showToast({ title: '回信已经送到了', icon: 'success' });
        await this.load();
      } else if (r.status === 'rejected') {
        if (this.data.replyId) this.setData({ replyError: messageOf(r.error) });
        else wx.showModal({ title: '没回成', content: messageOf(r.error), showCancel: false, confirmText: '知道了' });
      } else if (r.status === 'not_sent') this.setData({ replyError: SAVE_FAILED });
      else if (r.status === 'signed_out') toLogin();
      else if (r.status === 'blocked') this.setData({ replyId: 0 });
      else {
        this.setData({ replyId: 0 });
        wx.showToast({ title: '没收到门店系统的回复：在上面点「原样重提」', icon: 'none' });
      }
    } finally {
      this.setData({ busy: false });
      this.showPending();
    }
  },

  showPending() {
    if (!me) return;
    this.setData({
      pending: listPending(me.staff.id, 'mailbox_reply').map((p) => ({ key: p.key, text: `${shortTime(new Date(p.at).toISOString())} 的「${p.label}」没收到门店系统的回复，可能已经回好了。` })),
    });
  },

  async onResend(e: WechatMiniprogram.TouchEvent) {
    if (!me) return;
    const p = listPending(me.staff.id, 'mailbox_reply').find((x) => x.key === e.currentTarget.dataset.key);
    if (!p) return this.showPending();
    await this.send(p);
  },

  noop() {},

  onRetry() {
    this.setData({ state: 'loading' });
    this.load();
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },
});
