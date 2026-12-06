// 消息（底部页签，员工小程序 1.7.0，docs/STAFF_MP.md 第 11.2 节）：会话列表——与网页一样短轮询：开着时每 3 秒问一次同步
// （GET /api/oa/im/sync：未读、最新一条、最近撤回），变了才取列表；页签上写未读合计。上面能搜（群名、名字、聊过的字），
// 1.15.0 起没有「发起单聊」按钮（店主 2026-12-06 确认的预览）：搜索框同时搜同事（姓名、工号、部门），点同事进员工资料页再「发消息」
// （同一对人只有一个单聊）。
// 1.7.1 起能「建群」（群名 + 连自己 3–500 人，建的人是群主）：带操作编号，发之前存在手机上（存不下就不发）；
// 没收到结果的在上面写出来，只能原样重提（门店按编号回原来那个群；重提被拒先在门店作废原编号再下结论），确认前不再建新的。

import type { StaffMpMe } from '../../../../src/shared/staffmp';
import type { ImConversationList, ImSync } from '../../../../src/shared/oa-im';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import type { PersonHit } from '../../utils/directory';
import { searchColleagues } from '../../utils/directory';
import { cachedDirectory, loadDirectory } from '../../utils/directory-store';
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
let gen = 0;

Page({
  data: {
    large: false,
    state: 'loading',
    error: '',
    q: '',
    rows: [] as ConvRow[],
    // 搜同事（1.15.0）
    hits: [] as PersonHit[],
    // 建群（1.7.1）
    groupOpen: false,
    groupBusy: false,
    groupError: '',
    groupMin: GROUP_MIN - 1,
    selfIds: [] as number[],
    pendingGroup: '',
  },

  async onShow() {
    const my = ++gen;
    this.setData({ large: largeTextOn() });
    me = await requireMe();
    if (!me || my !== gen) return;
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
    this.searchPeople();
  },

  /** 搜同事：用通讯录那一份（第一次搜时取，之后用缓存） */
  async searchPeople() {
    if (!me) return;
    const q = this.data.q;
    const dir = cachedDirectory(me.staff.id);
    if (dir || !q.trim()) return this.setData({ hits: dir ? searchColleagues(dir, q, me.staff.id) : [] });
    try {
      const d = await loadDirectory(me.staff.id);
      if (this.data.q === q) this.setData({ hits: searchColleagues(d, q, me.staff.id) });
    } catch {
      // 通讯录没取到：只搜会话
    }
  },

  onPerson(e: WechatMiniprogram.TouchEvent) {
    wx.navigateTo({ url: `/pages/colleague/index?id=${e.currentTarget.dataset.id}` });
  },

  onOpen(e: WechatMiniprogram.TouchEvent) {
    wx.navigateTo({ url: `/pages/chat/index?id=${e.currentTarget.dataset.id}` });
  },

  noop() {},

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
