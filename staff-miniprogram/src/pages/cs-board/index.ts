// 差评公示（员工小程序，docs/CS_REVIEWS.md）：
//   · 全店在职员工可看公示栏、改进关注榜 TOP 3 与实时动态；
//   · 涉及部门负责人顶部优先展示「待整改回复」紧急提示条，点击直达服务端筛选与回复（超过 50 条不截断）；
//   · 页面显示期间采用零漂移绝对锚点每 15 秒静默同步一次，系统版本更新（watchBuild）或强制弹窗确认后立即同步。

import type { CsActivity, CsMe, CsRankRange, CsRanking, CsReviewRow, CsStats } from '../../../../src/shared/cs-reviews';
import { isApiError, isOffline, messageOf } from '../../utils/api';
import { applyCsMeSnapshot, clearCsAlertsOnClosed, computeAlignedDelay, csServerNowMs, monoNow, syncCsAlerts, watchCsAlert } from '../../utils/cs-alert';
import type { CsListQuery, CsMsgTone } from '../../utils/cs-reviews';
import {
  CS_CLOSED_MESSAGE,
  CS_EVENT_TEXT,
  CS_RANK_LABELS,
  CS_STATUS_TEXT,
  csDeptNames,
  csDeptTrackSummary,
  csMessageStatus,
  isCsClosedError,
  loadCsActivity,
  loadCsList,
  loadCsMe,
  loadCsRanking,
  loadCsStats,
} from '../../utils/cs-reviews';
import { shortTime } from '../../utils/format';
import { requireMe, toLogin } from '../../utils/guard';
import { largeTextOn } from '../../utils/prefs';
import { watchBuild } from '../../utils/version';

type ViewTab = 'list' | 'activity';
type ScopeMode = 'all' | 'mine';
type StatusFilter = 'all' | 'pendingReply' | 'open' | 'closed';

interface ReviewCardView {
  id: number;
  occurredOn: string;
  deptNames: string;
  content: string;
  ownerName: string;
  statusText: string;
  msgLabel: string;
  msgTone: CsMsgTone;
  overdue: boolean;
  ccSummary: string;
  createdTime: string;
}

interface RankRowView {
  rank: number;
  deptKey: string;
  deptName: string;
  n: number;
}

interface ActivityRowView {
  id: number;
  kindText: string;
  staffName: string;
  time: string;
  note: string;
  summary: string;
  reviewId: number;
}

const POLL_MS = 15000;

let pollTimer: number | null = null;
let pollRunning = false;
let pollAnchorMono = 0;
let unwatchBuild: (() => void) | null = null;
let unwatchAlert: (() => void) | null = null;
let lastAlertSig = '';
let seq = 0;
let rawRows: CsReviewRow[] = [];
let csMe: CsMe | null = null;

function mapReview(r: CsReviewRow, now: Date): ReviewCardView {
  const msg = csMessageStatus(r);
  return {
    id: r.id,
    occurredOn: r.occurredOn,
    deptNames: csDeptNames(r),
    content: r.content,
    ownerName: r.ownerName,
    statusText: CS_STATUS_TEXT[r.status] || r.status,
    msgLabel: msg.label,
    msgTone: msg.tone,
    overdue: r.overdue || r.replyOverdue,
    ccSummary: csDeptTrackSummary(r),
    createdTime: shortTime(r.createdAt, now),
  };
}

function mapActivity(a: CsActivity, now: Date): ActivityRowView {
  const first = a.reviews && a.reviews.length ? a.reviews[0] : null;
  const suffix = a.reviews.length > 1 ? ` 等 ${a.reviews.length} 条` : '';
  const summary = first ? `${first.deptName} · ${first.content.slice(0, 32)}${first.content.length > 32 ? '…' : ''}${suffix}` : '';
  return {
    id: a.id,
    kindText: CS_EVENT_TEXT[a.kind] || a.kind,
    staffName: a.staffName,
    time: shortTime(a.createdAt, now),
    note: a.note,
    summary,
    reviewId: first ? first.id : 0,
  };
}

Page({
  data: {
    large: false,
    state: 'loading',
    closed: false,
    error: '',
    tab: 'list' as ViewTab,
    scope: 'all' as ScopeMode,
    statusFilter: 'all' as StatusFilter,
    deptFilter: '',
    deptFilterName: '',
    rankRange: 'month' as CsRankRange,
    rankRanges: [
      { key: 'week', label: CS_RANK_LABELS.week },
      { key: 'month', label: CS_RANK_LABELS.month },
      { key: 'all', label: CS_RANK_LABELS.all },
    ],
    hasMineDepts: false,
    pendingReplyCount: 0,
    unreadNoticeCount: 0,
    stats: null as CsStats | null,
    rankTop: [] as RankRowView[],
    rankTotal: 0,
    items: [] as ReviewCardView[],
    activities: [] as ActivityRowView[],
    nextCursor: null as string | null,
    loadingMore: false,
    updatedTime: '',
  },

  onLoad(q: Record<string, string | undefined>) {
    const scope: ScopeMode = q.scope === 'mine' ? 'mine' : 'all';
    const statusFilter: StatusFilter = q.only === 'pending' ? 'pendingReply' : 'all';
    const deptFilter = q.dept || '';
    this.setData({ large: largeTextOn(), scope, statusFilter, deptFilter });
    unwatchBuild = watchBuild(() => {
      this.refresh(true);
    });
    unwatchAlert = watchCsAlert((s) => {
      const sig = `${s.enabled}:${s.pendingReplyCount}:${s.total}`;
      if (sig === lastAlertSig) return;
      lastAlertSig = sig;
      if (this.data.state !== 'ready') return;
      if (!s.enabled && csMe && !csMe.canManage) {
        this.setData({ state: 'error', closed: true, error: CS_CLOSED_MESSAGE });
        return;
      }
      this.setData({ pendingReplyCount: s.pendingReplyCount, unreadNoticeCount: s.unreadNoticeCount });
      this.reloadList();
    });
  },

  async onShow() {
    this.setData({ large: largeTextOn() });
    if (!(await requireMe())) return;
    this.refresh(false);
    this.startPoll();
  },

  onHide() {
    this.stopPoll();
  },

  onUnload() {
    this.stopPoll();
    if (unwatchBuild) unwatchBuild();
    unwatchBuild = null;
    if (unwatchAlert) unwatchAlert();
    unwatchAlert = null;
  },

  startPoll() {
    if (pollRunning) return;
    pollRunning = true;
    pollAnchorMono = monoNow();
    const schedule = () => {
      const { delayMs } = computeAlignedDelay(pollAnchorMono, monoNow(), POLL_MS);
      pollTimer = setTimeout(() => {
        pollTimer = null;
        if (!pollRunning) return;
        this.refresh(true);
        if (pollRunning) schedule();
      }, delayMs) as unknown as number;
    };
    schedule();
  },

  stopPoll() {
    pollRunning = false;
    pollAnchorMono = 0;
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
  },

  mineDeptKeys(): string[] {
    if (!csMe) return [];
    const keys: string[] = [];
    for (const k of csMe.headOf || []) if (keys.indexOf(k) < 0) keys.push(k);
    if (csMe.deptKey && keys.indexOf(csMe.deptKey) < 0) keys.push(csMe.deptKey);
    return keys;
  },

  serverStatusParam(): string {
    const sf = this.data.statusFilter;
    if (sf === 'pendingReply' || sf === 'open') return 'open';
    if (sf === 'closed') return 'closed';
    return 'all';
  },

  buildListQuery(before?: string): CsListQuery {
    const query: CsListQuery = {
      status: this.serverStatusParam(),
      limit: 50,
    };
    if (this.data.deptFilter) {
      query.dept = this.data.deptFilter;
    } else if (this.data.scope === 'mine') {
      query.mine = true;
    }
    if (this.data.statusFilter === 'pendingReply') {
      query.onlyPendingReply = true;
    }
    if (before) query.before = before;
    return query;
  },

  renderRows() {
    const now = new Date(csServerNowMs());
    this.setData({ items: rawRows.map((r) => mapReview(r, now)) });
  },

  async refresh(silent = false) {
    const mine = ++seq;
    const t0 = Date.now();
    try {
      const m = await loadCsMe();
      if (mine !== seq) return;
      csMe = m;
      applyCsMeSnapshot(m, Math.round((t0 + Date.now()) / 2));
      lastAlertSig = `${m.enabled}:${m.pendingReplyCount}:${(m.pendingAlerts || []).length}`;
      if (!m.enabled && !m.canManage) {
        clearCsAlertsOnClosed();
        this.setData({ state: 'error', closed: true, error: CS_CLOSED_MESSAGE });
        return;
      }
      const mineKeys = this.mineDeptKeys();
      const [stats, ranking, page, act] = await Promise.all([
        loadCsStats(),
        loadCsRanking(this.data.rankRange),
        loadCsList(this.buildListQuery()),
        loadCsActivity(30),
      ]);
      if (mine !== seq) return;
      rawRows = page.items;
      const now = new Date(csServerNowMs());
      const rankTop = (ranking.byDept || []).slice(0, 3).map((d, idx) => ({ rank: idx + 1, deptKey: d.deptKey, deptName: d.deptName, n: d.n }));
      this.setData({
        state: 'ready',
        closed: false,
        error: '',
        hasMineDepts: mineKeys.length > 0 || m.pendingReplyCount > 0,
        pendingReplyCount: m.pendingReplyCount,
        unreadNoticeCount: m.unreadNoticeCount,
        stats,
        rankTop,
        rankTotal: ranking.total,
        activities: act.map((a) => mapActivity(a, now)),
        nextCursor: page.nextCursor,
        updatedTime: shortTime(now.toISOString(), now),
      });
      this.renderRows();
    } catch (e) {
      if (mine !== seq) return;
      if (isApiError(e) && e.status === 401) return toLogin();
      if (isCsClosedError(e)) {
        clearCsAlertsOnClosed();
        this.setData({ state: 'error', closed: true, error: CS_CLOSED_MESSAGE });
        return;
      }
      if (!silent || this.data.state !== 'ready') {
        this.setData({ state: isOffline(e) ? 'offline' : 'error', closed: false, error: messageOf(e) });
      }
    }
  },

  async reloadList() {
    const mine = ++seq;
    try {
      const page = await loadCsList(this.buildListQuery());
      if (mine !== seq) return;
      rawRows = page.items;
      this.setData({ nextCursor: page.nextCursor });
      this.renderRows();
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      if (isCsClosedError(e)) {
        clearCsAlertsOnClosed();
        this.setData({ state: 'error', closed: true, error: CS_CLOSED_MESSAGE });
        return;
      }
      wx.showToast({ title: messageOf(e), icon: 'none' });
    }
  },

  async onLoadMore() {
    if (!this.data.nextCursor || this.data.loadingMore) return;
    this.setData({ loadingMore: true });
    try {
      const page = await loadCsList(this.buildListQuery(this.data.nextCursor));
      rawRows = rawRows.concat(page.items);
      this.setData({ nextCursor: page.nextCursor });
      this.renderRows();
    } catch (e) {
      wx.showToast({ title: messageOf(e), icon: 'none' });
    } finally {
      this.setData({ loadingMore: false });
    }
  },

  onRetry() {
    this.setData({ state: 'loading', closed: false, error: '' });
    this.refresh(false);
  },

  async onPullDownRefresh() {
    await Promise.all([this.refresh(false), syncCsAlerts(true)]);
    wx.stopPullDownRefresh();
  },

  onJumpPending() {
    this.setData({ tab: 'list', scope: 'mine', statusFilter: 'pendingReply', deptFilter: '', deptFilterName: '' });
    this.reloadList();
  },

  onTab(e: WechatMiniprogram.TouchEvent) {
    const tab = String(e.currentTarget.dataset.tab || 'list') as ViewTab;
    if (tab === this.data.tab) return;
    this.setData({ tab });
  },

  onScope(e: WechatMiniprogram.TouchEvent) {
    const scope = String(e.currentTarget.dataset.scope || 'all') as ScopeMode;
    if (scope === this.data.scope && !this.data.deptFilter) return;
    this.setData({ scope, deptFilter: '', deptFilterName: '' });
    this.reloadList();
  },

  onStatus(e: WechatMiniprogram.TouchEvent) {
    const statusFilter = String(e.currentTarget.dataset.status || 'all') as StatusFilter;
    if (statusFilter === this.data.statusFilter) return;
    this.setData({ statusFilter });
    this.reloadList();
  },

  async onRankRange(e: WechatMiniprogram.TouchEvent) {
    const range = String(e.currentTarget.dataset.range || 'month') as CsRankRange;
    if (range === this.data.rankRange) return;
    this.setData({ rankRange: range });
    try {
      const ranking: CsRanking = await loadCsRanking(range);
      const rankTop = (ranking.byDept || []).slice(0, 3).map((d, idx) => ({ rank: idx + 1, deptKey: d.deptKey, deptName: d.deptName, n: d.n }));
      this.setData({ rankTop, rankTotal: ranking.total });
    } catch (err) {
      wx.showToast({ title: messageOf(err), icon: 'none' });
    }
  },

  onPickDept(e: WechatMiniprogram.TouchEvent) {
    const key = String(e.currentTarget.dataset.key || '');
    const name = String(e.currentTarget.dataset.name || '');
    if (!key) return;
    this.setData({ tab: 'list', scope: 'all', deptFilter: key, deptFilterName: name });
    this.reloadList();
  },

  onClearDept() {
    this.setData({ deptFilter: '', deptFilterName: '' });
    this.reloadList();
  },

  onOpenReview(e: WechatMiniprogram.TouchEvent) {
    const id = Number(e.currentTarget.dataset.id);
    if (!id) return;
    wx.navigateTo({ url: `/pages/cs-review/index?id=${id}` });
  },
});
