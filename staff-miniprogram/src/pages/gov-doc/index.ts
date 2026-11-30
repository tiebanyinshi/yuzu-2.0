// 业财法审批的一张单（员工小程序 1.5.0，docs/STAFF_MP.md 第 11.2 节）：照网页 /oa/gov/:id 员工用的部分——
// 单据内容、审批链（每一级的状态、现在谁能审）、经过、知会了谁；轮到我审的给「同意」「退回修改」「驳回」（退回、驳回至少写 2 个字的原因），
// 审批带操作编号，没收到结果的只能原样重提；发起人能撤回、退回以后重新提交、批了以后办理（开始执行、执行完成、归档）。
// 要看附带明细才能审的单据（SKU 提报、付款、合同、人事批量、零星采购……）请在电脑上的 WCP 后台审。
// 接口：GET /api/gf/docs/:id、POST /api/gf/docs/:id/act|submit|withdraw|execute（网页同一套）。

import type { StaffMpMe } from '../../../../src/shared/staffmp';
import type { GfDocDetail } from '../../../../src/shared/govflow';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import { shortTime } from '../../utils/format';
import { ACTION_LABELS, canActOnMobile, DOC_TYPE_LABELS, nodeRow, payloadRows, REASON_MIN, seatText, STATUS_LABELS } from '../../utils/gov';
import { requireMe, toLogin } from '../../utils/guard';
import { yuan } from '../../utils/money';
import type { PendingOp } from '../../utils/pending';
import { loadPending, SAVE_FAILED, sendPending } from '../../utils/pending';
import { largeTextOn } from '../../utils/prefs';
import { uuid } from '../../utils/uuid';

let me: StaffMpMe | null = null;
let doc: GfDocDetail | null = null;
let gen = 0;

const STEP_LABELS: Record<string, string> = { start: '开始执行', complete: '执行完成', archive: '归档' };

Page({
  data: {
    large: false,
    id: 0,
    state: 'loading',
    error: '',
    title: '',
    bizNo: '',
    typeText: '',
    status: '',
    statusText: '',
    meta: '',
    fields: [] as { label: string; text: string }[],
    planNotes: [] as string[],
    nodes: [] as ReturnType<typeof nodeRow>[],
    actions: [] as { id: number; text: string; time: string; comment: string }[],
    cc: [] as { key: string; text: string }[],
    specials: 0,
    // 审批
    canAct: false,
    actOnPc: false,
    seats: '',
    comment: '',
    // 发起人
    canSubmit: false,
    submitText: '',
    steps: [] as { step: string; label: string }[],
    canWithdraw: false,
    busy: false,
    actionError: '',
    pending: '',
  },

  onLoad(q: Record<string, string | undefined>) {
    doc = null;
    this.setData({ large: largeTextOn(), id: Number(q.id) || 0 });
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
    const p = me ? loadPending(me.staff.id, 'gf_act', this.data.id) : null;
    this.setData({ pending: p ? `${shortTime(new Date(p.at).toISOString())} 的「${p.label}」没收到门店系统的回复，可能已经办了。` : '' });
  },

  async load() {
    const my = ++gen;
    try {
      const d = await call<GfDocDetail>('GET', `/gf/docs/${this.data.id}`);
      if (my !== gen) return;
      this.render(d);
    } catch (e) {
      if (my !== gen) return;
      if (isApiError(e) && e.status === 401) return toLogin();
      this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
    }
  },

  render(d: GfDocDetail) {
    doc = d;
    const fields: { label: string; text: string }[] = [];
    if (d.amountCents !== null) fields.push({ label: '金额', text: `¥${yuan(d.amountCents)}` });
    if (d.departmentName) fields.push({ label: '费用承担部门', text: d.departmentName });
    if (d.entityName) fields.push({ label: '经营主体', text: d.entityName });
    if (d.performerName) fields.push({ label: '内部履约执行人', text: d.performerName });
    fields.push(...payloadRows(d));
    if (d.note) fields.push({ label: '说明', text: d.note });
    const steps: { step: string; label: string }[] = [];
    if (d.canExecute && d.status === 'to_execute') steps.push({ step: 'start', label: STEP_LABELS.start! });
    if (d.canExecute && (d.status === 'to_execute' || d.status === 'executing')) steps.push({ step: 'complete', label: STEP_LABELS.complete! });
    if (d.canExecute && d.status === 'completed') steps.push({ step: 'archive', label: STEP_LABELS.archive! });
    const canAct = d.mySeats.length > 0 && canActOnMobile(d.docType);
    this.setData({
      state: 'ready',
      error: '',
      title: d.title,
      bizNo: d.bizNo,
      typeText: DOC_TYPE_LABELS[d.docType] ?? d.docType,
      status: d.status,
      statusText: STATUS_LABELS[d.status] ?? d.status,
      meta: `${d.createdByName} · ${shortTime(d.createdAt)} 发起${d.round > 1 ? ` · 第 ${d.round} 轮` : ''}`,
      fields,
      planNotes: d.notes,
      nodes: d.nodes.map(nodeRow),
      actions: d.actions.map((a) => ({ id: a.id, text: `第 ${a.level} 级 · ${a.actorName} ${ACTION_LABELS[a.action] ?? a.action}`, time: shortTime(a.createdAt), comment: a.comment })),
      cc: d.cc.map((c, i) => ({ key: `${i}`, text: `${c.staffName}${c.urgent ? '（即时）' : ''}${c.readAt ? ' · 已看' : ''}` })),
      specials: d.specials.length,
      canAct,
      actOnPc: d.mySeats.length > 0 && !canActOnMobile(d.docType),
      seats: seatText(d.mySeats),
      canSubmit: d.canSubmit,
      submitText: d.round > 0 ? '改好了，重新提交' : '提交审批',
      steps,
      canWithdraw: d.canWithdraw,
    });
  },

  onComment(e: WechatMiniprogram.Input) {
    this.setData({ comment: e.detail.value, actionError: '' });
  },

  onApprove() {
    this.act('approve');
  },

  onReturn() {
    this.act('return');
  },

  onReject() {
    this.act('reject');
  },

  async act(action: 'approve' | 'return' | 'reject') {
    if (this.data.busy || !doc || !me) return;
    const comment = this.data.comment.trim();
    if (action !== 'approve' && comment.length < REASON_MIN) return this.setData({ actionError: `${ACTION_LABELS[action]}要写原因（至少 ${REASON_MIN} 个字），写在上面的意见里` });
    if (doc.currentLevel === null) return this.setData({ actionError: '这一级刚被别人处理了，下拉刷新看最新的' });
    const clientKey = uuid();
    const op: PendingOp = {
      staffId: me.staff.id,
      kind: 'gf_act',
      ref: doc.id,
      key: clientKey,
      path: `/gf/docs/${doc.id}/act`,
      body: { clientKey, action, level: doc.currentLevel, comment },
      at: Date.now(),
      label: ACTION_LABELS[action] ?? action,
    };
    await this.send(op);
  },

  async send(op: PendingOp) {
    this.setData({ busy: true, actionError: '' });
    try {
      const r = await sendPending<GfDocDetail>(op);
      if (r.status === 'ok') {
        wx.showToast({ title: `已${op.label}`, icon: 'success' });
        this.setData({ comment: '' });
        this.render(r.data);
      } else if (r.status === 'confirmed') {
        wx.showToast({ title: `已${op.label}`, icon: 'success' });
        await this.load();
      } else if (r.status === 'not_sent') this.setData({ actionError: SAVE_FAILED });
      else if (r.status === 'signed_out') toLogin();
      else if (r.status === 'blocked') this.setData({ actionError: '上一次处理还没确定：先点「再提交一次」，拿到结果再说' });
      else if (r.status === 'rejected') {
        this.setData({ actionError: messageOf(r.error) });
        // 别人先审了这一级、单子不在审批中：取回最新的
        if (isApiError(r.error) && (r.error.code === 'GF_MOVED' || r.error.code === 'GF_NOT_PENDING' || r.error.code === 'GF_ALREADY')) await this.load();
      } else this.setData({ actionError: '没收到门店系统的回复，可能已经办了：点上面的「再提交一次」（不会重复）' });
    } finally {
      this.setData({ busy: false });
      this.showPending();
    }
  },

  async onResend() {
    const p = me ? loadPending(me.staff.id, 'gf_act', this.data.id) : null;
    if (p) await this.send(p);
  },

  /** 发起人的几样（撤回、重新提交、办理）：带页面上看到的版本号，别人先动过就取回最新的 */
  async owner(path: string, body: Record<string, unknown>, done: string) {
    if (this.data.busy || !doc) return;
    this.setData({ busy: true, actionError: '' });
    try {
      const d = await call<GfDocDetail>('POST', path, body);
      wx.showToast({ title: done, icon: 'success' });
      this.render(d);
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      this.setData({ actionError: messageOf(e) });
      if (isApiError(e) && e.code === 'VERSION_CONFLICT') await this.load();
    } finally {
      this.setData({ busy: false });
    }
  },

  onSubmit() {
    if (doc) this.owner(`/gf/docs/${doc.id}/submit`, { version: doc.version }, '已提交');
  },

  onStep(e: WechatMiniprogram.TouchEvent) {
    const step = String(e.currentTarget.dataset.step);
    if (doc) this.owner(`/gf/docs/${doc.id}/execute`, { version: doc.version, step }, STEP_LABELS[step] ?? '已办好');
  },

  onWithdraw() {
    wx.showModal({
      title: '撤回这个事项？',
      content: '撤回以后审批人就不用再审了；要的话可以重新提交。',
      confirmText: '撤回',
      cancelText: '先不撤',
      success: (r) => {
        if (r.confirm && doc) this.owner(`/gf/docs/${doc.id}/withdraw`, { version: doc.version }, '已撤回');
      },
    });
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
