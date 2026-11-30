// 消息（底部页签，员工小程序 1.7.0，docs/STAFF_MP.md 第 11.2 节）：会话列表——与网页一样短轮询：开着时每 3 秒问一次同步
// （GET /api/oa/im/sync：未读、最新一条、最近撤回），变了才取列表；页签上写未读合计。上面能搜（群名、名字、聊过的字），
// 「发起单聊」选一位在职同事（同一对人只有一个单聊）。饭堂身份用不了消息。
// 1.7.1 起能「建群」（群名 + 连自己 3–500 人，建的人是群主）：带操作编号，发之前存在手机上（存不下就不发）；
// 没收到结果的在上面写出来，只能原样重提（门店按编号回原来那个群；重提被拒先在门店作废原编号再下结论），确认前不再建新的。

import type { StaffMpMe } from '../../../../src/shared/staffmp';
import type { ApprovalPerson } from '../../../../src/shared/oa-approval';
import type { ImConversationList, ImSync } from '../../../../src/shared/oa-im';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import { transferCandidates } from '../../utils/approval-form';
import { initialOf } from '../../utils/format';
import { requireMe, toLogin } from '../../utils/guard';
import { convRow, GROUP_MIN, groupDraftError, POLL_MS, setMessagesBadge, syncKey } from '../../utils/im';
import type { ConvRow } from '../../utils/im';
import type { PendingOp } from '../../utils/pending';
import { loadPending, SAVE_FAILED, sendPending } from '../../utils/pending';
import { largeTextOn } from '../../utils/prefs';
import { shortTime } from '../../utils/format';
import { uuid } from '../../utils/uuid';

let me: StaffMpMe | null = null;
let timer: number | null = null;
let lastKey = '';
let busyPoll = false;
let people: ApprovalPerson[] | null = null;
let gen = 0;

Page({
  data: {
    large: false,
    state: 'loading',
    error: '',
    canteenOnly: false,
    q: '',
    rows: [] as ConvRow[],
    // 发起单聊
    pickerOpen: false,
    peopleState: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
    peopleError: '',
    peopleQuery: '',
    peopleRows: [] as (ApprovalPerson & { initial: string })[],
    starting: false,
    // 建群（1.7.1）
    groupOpen: false,
    groupBusy: false,
    groupError: '',
    groupMin: GROUP_MIN - 1,
    selfIds: [] as number[],
    pendingGroup: '',
  },

  onLoad() {
    people = null;
  },

  async onShow() {
    const my = ++gen;
    this.setData({ large: largeTextOn() });
    me = await requireMe();
    if (!me || my !== gen) return;
    if (me.canteenOnly) return this.setData({ canteenOnly: true, state: 'ready' });
    this.setData({ selfIds: [me.staff.id] });
    this.showPendingGroup();
    lastKey = '';
    await this.tick(true);
    if (my === gen && timer === null) timer = setInterval(() => this.tick(false), POLL_MS) as unknown as number;
  },

  onHide() {
    gen += 1;
    if (timer !== null) clearInterval(timer);
    timer = null;
  },

  onUnload() {
    this.onHide();
  },

  /** 问一次同步；变了（或要强制）就取会话列表 */
  async tick(force: boolean) {
    if (busyPoll) return;
    busyPoll = true;
    const my = gen;
    try {
      const s = await call<ImSync>('GET', '/oa/im/sync');
      if (my !== gen) return;
      setMessagesBadge(s.unread);
      const key = syncKey(s);
      if (!force && key === lastKey) return;
      lastKey = key;
      await this.loadList();
    } catch (e) {
      if (my !== gen) return;
      if (isApiError(e) && e.status === 401) return toLogin();
      if (force) this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
    } finally {
      busyPoll = false;
    }
  },

  async loadList() {
    const q = this.data.q.trim();
    const list = await call<ImConversationList>('GET', `/oa/im/conversations${q ? `?q=${encodeURIComponent(q.slice(0, 30))}` : ''}`);
    const rows = list.items.map((c) => convRow(c));
    this.setData({ rows, state: rows.length ? 'ready' : q ? 'ready' : 'empty', error: '' });
  },

  onSearch(e: WechatMiniprogram.Input) {
    this.setData({ q: e.detail.value });
    this.loadList().catch(() => undefined);
  },

  onOpen(e: WechatMiniprogram.TouchEvent) {
    wx.navigateTo({ url: `/pages/chat/index?id=${e.currentTarget.dataset.id}` });
  },

  // ── 发起单聊 ──

  async onStart() {
    this.setData({ pickerOpen: true, peopleQuery: '' });
    if (people) return this.renderPeople();
    this.setData({ peopleState: 'loading' });
    try {
      people = await call<ApprovalPerson[]>('GET', '/oa/approval/people');
      this.setData({ peopleState: 'ready' });
      this.renderPeople();
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      this.setData({ peopleState: 'error', peopleError: messageOf(e) });
    }
  },

  renderPeople() {
    if (!people) return;
    const { rows } = transferCandidates(people, this.data.peopleQuery, [me ? me.staff.id : 0]);
    this.setData({ peopleRows: rows.map((p) => ({ ...p, initial: initialOf(p.name) })) });
  },

  onPeopleQuery(e: WechatMiniprogram.Input) {
    this.setData({ peopleQuery: e.detail.value });
    this.renderPeople();
  },

  onClosePicker() {
    this.setData({ pickerOpen: false });
  },

  noop() {},

  async onPick(e: WechatMiniprogram.TouchEvent) {
    if (this.data.starting) return;
    this.setData({ starting: true });
    try {
      const r = await call<{ id: number }>('POST', '/oa/im/direct', { staffId: Number(e.currentTarget.dataset.id) });
      this.setData({ pickerOpen: false });
      wx.navigateTo({ url: `/pages/chat/index?id=${r.id}` });
    } catch (err) {
      wx.showToast({ title: messageOf(err), icon: 'none' });
    } finally {
      this.setData({ starting: false });
    }
  },

  // ── 建群（1.7.1） ──

  onNewGroup() {
    if (!me) return;
    if (loadPending(me.staff.id, 'im_group')) {
      wx.showToast({ title: '上一次建群还没收到结果：先点上面的「原样重提」', icon: 'none' });
      return;
    }
    this.setData({ groupOpen: true, groupError: '' });
  },

  onCloseGroup() {
    this.setData({ groupOpen: false });
  },

  async onGroupConfirm(e: WechatMiniprogram.CustomEvent<{ ids: number[]; name: string }>) {
    if (!me || this.data.groupBusy) return;
    const { ids, name } = e.detail;
    const bad = groupDraftError(name, ids.length);
    if (bad) return this.setData({ groupError: bad });
    const clientKey = uuid();
    const op: PendingOp = {
      staffId: me.staff.id,
      kind: 'im_group',
      key: clientKey,
      path: '/oa/im/groups',
      body: { clientKey, name, memberIds: ids },
      at: Date.now(),
      label: `建群「${name}」（${ids.length + 1} 人）`,
    };
    await this.sendGroup(op);
  },

  /** 建群（第一次或原样重提） */
  async sendGroup(op: PendingOp) {
    this.setData({ groupBusy: true, groupError: '' });
    try {
      const r = await sendPending<{ id: number }>(op);
      if (r.status === 'ok') {
        this.setData({ groupOpen: false });
        wx.navigateTo({ url: `/pages/chat/index?id=${r.data.id}` });
      } else if (r.status === 'confirmed') {
        this.setData({ groupOpen: false });
        wx.showToast({ title: '群已经建好了', icon: 'success' });
        if (r.refId) wx.navigateTo({ url: `/pages/chat/index?id=${r.refId}` });
      } else if (r.status === 'rejected') this.setData({ groupError: messageOf(r.error) });
      else if (r.status === 'not_sent') this.setData({ groupError: SAVE_FAILED });
      else if (r.status === 'blocked') this.setData({ groupOpen: false, groupError: '' });
      else if (r.status === 'signed_out') toLogin();
      else {
        this.setData({ groupOpen: false });
        wx.showToast({ title: '没收到门店系统的回复：在上面点「原样重提」', icon: 'none' });
      }
    } finally {
      this.setData({ groupBusy: false });
      this.showPendingGroup();
      this.tick(true);
    }
  },

  showPendingGroup() {
    if (!me) return;
    const p = loadPending(me.staff.id, 'im_group');
    this.setData({ pendingGroup: p ? `${shortTime(new Date(p.at).toISOString())} 的「${p.label}」没收到门店系统的回复，群可能已经建好了。` : '' });
  },

  async onResendGroup() {
    if (!me) return;
    const p = loadPending(me.staff.id, 'im_group');
    if (!p) return this.showPendingGroup();
    await this.sendGroup(p);
  },

  onRetry() {
    this.setData({ state: 'loading' });
    this.tick(true);
  },

  async onPullDownRefresh() {
    await this.tick(true);
    wx.stopPullDownRefresh();
  },
});
