// 消息（底部页签，员工小程序 1.7.0，docs/STAFF_MP.md 第 11.2 节）：会话列表——与网页一样短轮询：开着时每 3 秒问一次同步
// （GET /api/oa/im/sync：未读、最新一条、最近撤回），变了才取列表；页签上写未读合计。上面能搜（群名、名字、聊过的字），
// 「发起单聊」选一位在职同事（同一对人只有一个单聊）。饭堂身份用不了消息。建群在 1.7.1。

import type { StaffMpMe } from '../../../../src/shared/staffmp';
import type { ApprovalPerson } from '../../../../src/shared/oa-approval';
import type { ImConversationList, ImSync } from '../../../../src/shared/oa-im';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import { transferCandidates } from '../../utils/approval-form';
import { initialOf } from '../../utils/format';
import { requireMe, toLogin } from '../../utils/guard';
import { convRow, POLL_MS, setMessagesBadge, syncKey } from '../../utils/im';
import type { ConvRow } from '../../utils/im';
import { largeTextOn } from '../../utils/prefs';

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

  onRetry() {
    this.setData({ state: 'loading' });
    this.tick(true);
  },

  async onPullDownRefresh() {
    await this.tick(true);
    wx.stopPullDownRefresh();
  },
});
