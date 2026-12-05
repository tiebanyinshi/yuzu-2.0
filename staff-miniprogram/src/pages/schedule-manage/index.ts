// 排班管理（员工小程序 1.4.0，店主 2026-11-30「员工个人功能都放进小程序」，docs/STAFF_MP.md 第 11.2 节）：
// 照网页手机版 /oa/schedule/manage 做：一周一屏（星期一起），「按人」看一个人七天、「按天」看一天所有人；点一格选班次（最多 4 个，
// 都不选就是休息，挨着的勾「连班」），改的先存在手机上（未保存），「保存草稿」交给门店系统（不通知员工、不影响打卡），
// 「发布排班」才生效并通知排班有变动的员工；发布不按周，一次发今天起所有周的草稿（主线 8.3.68，店主 2026-12-05）。谁能看、能排、能发布由门店系统当场核对（人事、部门经理、被授权的人）。
// 保存、发布带操作编号，没收到结果的进「结果待确认」，只能原样重提（第 2.8 节）。批量排班、复制上周在电脑上做。
// 接口：GET/POST /api/oa/attendance/schedule、POST /api/oa/attendance/schedule/publish（网页同一套）。

import type { StaffMpMe } from '../../../../src/shared/staffmp';
import type { ScheduleCell, SchedulePublishResult, ScheduleWeek, ScheduleWeekMember } from '../../../../src/shared/oa';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import { requireMe, toLogin } from '../../utils/guard';
import type { PendingKind, PendingOp } from '../../utils/pending';
import { loadPending, SAVE_FAILED, sendPending } from '../../utils/pending';
import { largeTextOn } from '../../utils/prefs';
import { shortTime } from '../../utils/format';
import {
  addDays,
  barStatus,
  cellKey,
  cellLocked,
  cellMap,
  cellView,
  dayHeading,
  editCell,
  mondayOf,
  publishConfirmText,
  publishRange,
  saveBatches,
  shiftOptions,
  shownCell,
  togglePick,
  weekDates,
  weekdayText,
} from '../../utils/schedule-manage';
import type { Draft, ShiftOption } from '../../utils/schedule-manage';
import { uuid } from '../../utils/uuid';

interface CardView {
  key: string;
  staffId: number;
  date: string;
  heading: string;
  isToday: boolean;
  rest: boolean;
  chips: { id: number; name: string; time: string; inactive: boolean }[];
  consecutive: boolean;
  tag: string;
  changed: boolean;
  locked: boolean;
}

let me: StaffMpMe | null = null;
let week: ScheduleWeek | null = null;
let server: Record<string, ScheduleCell> = {};
let draft: Draft = {};
let monday = '';
let groupId = 0;
/** 页面离开以后才回来的结果不再动页面 */
let gen = 0;
/** 正在改的那一格 */
let editing: { staffId: number; date: string } | null = null;

Page({
  data: {
    large: false,
    state: 'loading',
    error: '',
    emptyTitle: '',
    groups: [] as { id: number; name: string }[],
    groupNames: [] as string[],
    groupIndex: 0,
    rangeText: '',
    isThisWeek: true,
    view: 'person' as 'person' | 'day',
    memberNames: [] as string[],
    personIndex: 0,
    days: [] as { date: string; wd: string; day: string; isToday: boolean }[],
    dayIndex: 0,
    cards: [] as CardView[],
    editable: false,
    publishable: false,
    readOnly: false,
    unpublishedTotal: 0,
    barText: '',
    dirtyCount: 0,
    recent: '',
    canGrants: false,
    busy: false,
    actionError: '',
    pending: '',
    // 改一格
    editorOpen: false,
    editorTitle: '',
    options: [] as ShiftOption[],
    picked: [] as number[],
    consecutive: false,
    hasInactive: false,
  },

  onLoad() {
    draft = {};
    week = null;
    server = {};
    monday = '';
    groupId = 0;
    this.setData({ large: largeTextOn() });
  },

  async onShow() {
    me = await requireMe();
    if (!me) return;
    this.setData({ canGrants: me.entries.indexOf('scheduleGrants') >= 0 });
    this.showPending();
    if (!week) this.load();
  },

  onHide() {
    gen += 1;
  },

  onUnload() {
    gen += 1;
  },

  /** 取这一周：第一次不带日子、考勤组（门店系统给今天与第一个考勤组），再按星期一取一次 */
  async load() {
    const my = ++gen;
    try {
      if (!monday) {
        const first = await call<ScheduleWeek>('GET', '/oa/attendance/schedule?days=1');
        if (my !== gen) return;
        monday = mondayOf(first.today);
        groupId = first.group ? first.group.id : 0;
      }
      const q = `/oa/attendance/schedule?days=7&from=${monday}${groupId ? `&groupId=${groupId}` : ''}`;
      const w = await call<ScheduleWeek>('GET', q);
      if (my !== gen) return;
      week = w;
      server = cellMap(w.cells);
      groupId = w.group ? w.group.id : 0;
      this.render();
      this.showPending();
    } catch (e) {
      if (my !== gen) return;
      if (isApiError(e) && e.status === 401) return toLogin();
      if (isApiError(e) && e.status === 403) return this.setData({ state: 'error', error: '你没有排班管理的权限：要排班请找人事或部门经理授权' });
      this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
    }
  },

  /** 把这一周画出来（换了人、换了天、改了一格都重画） */
  render() {
    const w = week;
    if (!w) return;
    if (!w.groups.length) return this.setData({ state: 'empty', emptyTitle: '还没有你能管的考勤组' });
    const dates = weekDates(monday);
    const members = w.members;
    const personIndex = Math.min(this.data.personIndex, Math.max(0, members.length - 1));
    let dayIndex = this.data.dayIndex;
    if (dayIndex < 0 || dayIndex > 6) dayIndex = Math.max(0, dates.indexOf(w.today));
    const card = (m: ScheduleWeekMember, date: string, heading: string): CardView => {
      const k = cellKey(m.staffId, date);
      const changed = !!draft[k];
      const v = cellView(shownCell(draft, server, m.staffId, date), w.shifts, changed, !!server[k]?.unpublished);
      return { key: k, staffId: m.staffId, date, heading, isToday: date === w.today, ...v, changed, locked: cellLocked(m, date, w.today, this.data.busy) };
    };
    let cards: CardView[] = [];
    if (members.length) {
      if (this.data.view === 'person') {
        const m = members[personIndex]!;
        cards = dates.map((d) => card(m, d, dayHeading(d)));
      } else {
        const d = dates[dayIndex]!;
        cards = members.map((m) => card(m, d, m.name));
      }
    }
    const last = w.recentPublishes[0];
    const groupIndex = Math.max(
      0,
      w.groups.findIndex((g) => g.id === groupId),
    );
    this.setData({
      state: members.length ? 'ready' : 'empty',
      emptyTitle: members.length ? '' : '这个考勤组里还没有你能管的员工',
      error: '',
      groups: w.groups,
      groupNames: w.groups.map((g) => g.name),
      groupIndex,
      rangeText: `${monday.slice(5)} – ${addDays(monday, 6).slice(5)}`,
      isThisWeek: monday === mondayOf(w.today),
      memberNames: members.map((m) => `${m.name}${m.editable ? '' : '（只读）'}`),
      personIndex,
      days: dates.map((d) => ({ date: d, wd: weekdayText(d), day: d.slice(8), isToday: d === w.today })),
      dayIndex,
      cards,
      editable: w.editable,
      publishable: w.publishable,
      readOnly: !w.editable,
      unpublishedTotal: w.unpublishedTotal,
      barText: barStatus(Object.keys(draft).length, w),
      dirtyCount: Object.keys(draft).length,
      recent: last ? `最近发布：${last.publishedByName} 发布了 ${last.fromDate.slice(5)} 至 ${last.toDate.slice(5)}（${last.staffCount} 人 · ${last.cellCount} 格）· ${shortTime(last.createdAt)}` : '',
    });
  },

  /** 有改了没保存的格子时，换周、换考勤组先问一句 */
  confirmDiscard(what: string, go: () => void) {
    if (!Object.keys(draft).length) return go();
    wx.showModal({
      title: '有改了还没保存的格子',
      content: `${what}以后，改了还没保存的 ${Object.keys(draft).length} 格会丢掉。`,
      confirmText: '丢掉',
      cancelText: '先不换',
      success: (r) => {
        if (r.confirm) go();
      },
    });
  },

  goWeek(next: string) {
    if (this.data.busy || next === monday) return;
    this.confirmDiscard('换一周', () => {
      draft = {};
      monday = next;
      this.setData({ state: 'loading', dayIndex: -1, actionError: '' });
      this.load();
    });
  },

  onPrevWeek() {
    this.goWeek(addDays(monday, -7));
  },

  onNextWeek() {
    this.goWeek(addDays(monday, 7));
  },

  onThisWeek() {
    if (week) this.goWeek(mondayOf(week.today));
  },

  onGroup(e: WechatMiniprogram.PickerChange) {
    const g = this.data.groups[Number(e.detail.value)];
    if (!g || g.id === groupId || this.data.busy) return;
    this.confirmDiscard('换考勤组', () => {
      draft = {};
      groupId = g.id;
      this.setData({ state: 'loading', personIndex: 0, actionError: '' });
      this.load();
    });
  },

  onView(e: WechatMiniprogram.TouchEvent) {
    const view = e.currentTarget.dataset.view === 'day' ? 'day' : 'person';
    this.setData({ view });
    this.render();
  },

  onPerson(e: WechatMiniprogram.PickerChange) {
    this.setData({ personIndex: Number(e.detail.value) || 0 });
    this.render();
  },

  onDay(e: WechatMiniprogram.TouchEvent) {
    this.setData({ dayIndex: Number(e.currentTarget.dataset.index) || 0 });
    this.render();
  },

  // ── 改一格 ──

  onCell(e: WechatMiniprogram.TouchEvent) {
    const c = this.data.cards.find((x) => x.key === e.currentTarget.dataset.key);
    if (!c || c.locked || !week) return;
    const m = week.members.find((x) => x.staffId === c.staffId);
    const cur = shownCell(draft, server, c.staffId, c.date);
    editing = { staffId: c.staffId, date: c.date };
    const options = shiftOptions(week.shifts, cur.shiftIds);
    this.setData({
      editorOpen: true,
      editorTitle: `${m ? m.name : ''} · ${dayHeading(c.date)}`,
      options,
      picked: cur.shiftIds,
      consecutive: cur.consecutive,
      hasInactive: options.some((o) => o.inactive && o.picked),
    });
  },

  onPick(e: WechatMiniprogram.TouchEvent) {
    const id = Number(e.currentTarget.dataset.id);
    const next = togglePick(this.data.picked, id);
    if (!next) {
      wx.showToast({ title: '一天最多排 4 个班次', icon: 'none' });
      return;
    }
    const options = this.data.options.map((o) => ({ ...o, picked: next.indexOf(o.id) >= 0 }));
    this.setData({ picked: next, options, hasInactive: options.some((o) => o.inactive && o.picked), consecutive: next.length ? this.data.consecutive : false });
  },

  onRest() {
    this.setData({ picked: [], consecutive: false, options: this.data.options.map((o) => ({ ...o, picked: false })), hasInactive: false });
  },

  onConsecutive(e: WechatMiniprogram.SwitchChange) {
    this.setData({ consecutive: !!e.detail.value });
  },

  onEditorDone() {
    if (editing) draft = editCell(draft, server, editing.staffId, editing.date, { shiftIds: this.data.picked, consecutive: this.data.consecutive });
    editing = null;
    this.setData({ editorOpen: false, actionError: '' });
    this.render();
  },

  onEditorCancel() {
    editing = null;
    this.setData({ editorOpen: false });
  },

  noop() {},

  onDiscard() {
    wx.showModal({
      title: '放弃这些改动？',
      content: `改了还没保存的 ${Object.keys(draft).length} 格恢复成原来的样子。`,
      confirmText: '放弃',
      cancelText: '留着',
      success: (r) => {
        if (!r.confirm) return;
        draft = {};
        this.render();
      },
    });
  },

  // ── 保存、发布 ──

  /** 留着没确定的保存、发布（这个考勤组的） */
  showPending() {
    if (!me || !groupId) return this.setData({ pending: '' });
    const p = loadPending(me.staff.id, 'schedule_save', groupId) || loadPending(me.staff.id, 'schedule_publish', groupId);
    this.setData({ pending: p ? `${shortTime(new Date(p.at).toISOString())} 的「${p.label}」没收到门店系统的回复，可能已经办了。` : '' });
  },

  /** 交一笔（保存的一批或发布）：返回 true 是办好了，false 是没办成（原因已经写在页面上） */
  async send<T>(op: PendingOp, onOk: (data: T | null) => void): Promise<boolean> {
    const r = await sendPending<T>(op);
    if (r.status === 'ok') {
      onOk(r.data);
      return true;
    }
    if (r.status === 'confirmed') {
      onOk(null);
      return true;
    }
    if (r.status === 'not_sent') this.setData({ actionError: SAVE_FAILED });
    else if (r.status === 'signed_out') toLogin();
    else if (r.status === 'blocked') this.setData({ actionError: '上一次还没确定：先点上面的「再提交一次」，拿到结果再说' });
    else if (r.status === 'rejected') {
      if (isApiError(r.error) && r.error.code === 'SCHEDULE_CHANGED') {
        wx.showModal({ title: '排班刚被别人改过', content: `${messageOf(r.error)}\n已经取回最新的排班，请重新排。`, showCancel: false });
        draft = {};
        this.load();
      } else this.setData({ actionError: messageOf(r.error) });
    } else this.setData({ actionError: '没收到门店系统的回复，可能已经办了：点上面的「再提交一次」（不会重复）' });
    this.showPending();
    return false;
  },

  async onSave() {
    if (this.data.busy || !me || !week || !groupId) return;
    const batches = saveBatches(draft);
    if (!batches.length) return;
    this.setData({ busy: true, actionError: '' });
    let changed = 0;
    try {
      for (const cells of batches) {
        const clientKey = uuid();
        const op: PendingOp = {
          staffId: me.staff.id,
          kind: 'schedule_save',
          ref: groupId,
          key: clientKey,
          path: '/oa/attendance/schedule',
          body: { clientKey, storeId: me.store.id, groupId, cells },
          at: Date.now(),
          label: `保存排班（${week.group ? week.group.name : ''} ${cells.length} 格）`,
        };
        const ok = await this.send<{ changed: number }>(op, (data) => {
          changed += data ? data.changed : 0;
          // 这一批交好了：从草稿里拿掉（后面的批没交成时，交好的不再算「未保存」）
          for (const c of cells) delete draft[cellKey(c.staffId, c.date)];
        });
        if (!ok) break;
      }
    } finally {
      this.setData({ busy: false });
    }
    if (!Object.keys(draft).length) wx.showToast({ title: `已保存草稿（${changed} 格）`, icon: 'success' });
    this.load();
  },

  onPublish() {
    if (this.data.busy || !me || !week || !groupId || Object.keys(draft).length) return;
    if (!week.unpublishedTotal) return;
    const range = publishRange(week);
    wx.showModal({
      title: '发布排班？',
      content: publishConfirmText(week),
      confirmText: '发布',
      cancelText: '再看看',
      success: (r) => {
        if (r.confirm) this.publish(range.from, range.to);
      },
    });
  },

  async publish(from: string, to: string) {
    if (!me || !week) return;
    const clientKey = uuid();
    const op: PendingOp = {
      staffId: me.staff.id,
      kind: 'schedule_publish',
      ref: groupId,
      key: clientKey,
      path: '/oa/attendance/schedule/publish',
      body: { clientKey, storeId: me.store.id, groupId, from, to },
      at: Date.now(),
      label: `发布排班（${week.group ? week.group.name : ''} ${from.slice(5)} 起全部待发布）`,
    };
    this.setData({ busy: true, actionError: '' });
    try {
      await this.send<SchedulePublishResult>(op, (data) => {
        const title = !data ? '已发布' : data.cellCount > 0 ? `已发布（${data.staffCount} 人 · ${data.cellCount} 格）` : '没有要发布的改动';
        wx.showToast({ title, icon: data && data.cellCount === 0 ? 'none' : 'success' });
      });
    } finally {
      this.setData({ busy: false });
    }
    this.load();
  },

  /** 原样重提留着的那一笔（同一个编号，门店系统认得出来，不会重复） */
  async onResend() {
    if (!me || this.data.busy) return;
    const kinds: PendingKind[] = ['schedule_save', 'schedule_publish'];
    const p = kinds.map((k) => loadPending(me!.staff.id, k, groupId)).find((x) => !!x);
    if (!p) return this.showPending();
    this.setData({ busy: true, actionError: '' });
    try {
      await this.send<unknown>(p, () => wx.showToast({ title: '已办好', icon: 'success' }));
    } finally {
      this.setData({ busy: false });
    }
    this.showPending();
    this.load();
  },

  onGrants() {
    wx.navigateTo({ url: '/pages/schedule-grants/index' });
  },

  onRetry() {
    this.setData({ state: 'loading' });
    this.load();
  },

  async onPullDownRefresh() {
    if (Object.keys(draft).length) {
      wx.stopPullDownRefresh();
      wx.showToast({ title: '有没保存的改动，先保存或放弃再刷新', icon: 'none' });
      return;
    }
    await this.load();
    wx.stopPullDownRefresh();
  },
});
