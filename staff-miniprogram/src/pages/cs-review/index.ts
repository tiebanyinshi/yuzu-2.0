// 差评详情与部门负责人整改回复（员工小程序，docs/CS_REVIEWS.md）：
//   · 多部门场景逐部门独立展示「查看留痕」与「整改留痕」，任一方查看或回复绝不过滤或消解另一方提醒与待办；
//   · 涉及部门负责人尚未通过强制弹窗确认本条差评时，优先由全局强制弹窗要求勾选「我已知晓」/「立即整改」后落库留痕，
//     普通责任人/无弹窗角色打开详情或停留期间收到新转发均自动标已读并刷新状态；
//   · 涉及任一部门的 WCP 负责人可在页内提交整改措施、预计完成日期与整改照片（最多 4 张），
//     提交走「结果待确认」（pending.ts 的 cs_review_reply），成功后自动更新留痕与状态；
//   · 页面开启期间采用零漂移绝对锚点每 20 秒静默同步一次，系统版本更新（watchBuild）时立即重拉。

import type { CsCcStaff, CsEvent, CsReviewDetail, CsStaffOption } from '../../../../src/shared/cs-reviews';
import { CS_MAX_OWNERS } from '../../../../src/shared/cs-reviews';
import type { StaffMpMe } from '../../../../src/shared/staffmp';
import { isApiError, isOffline, messageOf } from '../../utils/api';
import { clearCsAlertsOnClosed, computeAlignedDelay, csServerNowMs, monoNow, syncCsAlerts, watchCsAlert, watchCsRectifyFocus } from '../../utils/cs-alert';
import type { CsMsgTone, CsSignedImage } from '../../utils/cs-reviews';
import {
  CS_CLOSED_MESSAGE,
  CS_EVENT_TEXT,
  CS_STATUS_TEXT,
  buildCsReplyOp,
  csDeptNames,
  csMessageStatus,
  isCsClosedError,
  loadCsDetail,
  markCsSeen,
  signCsImages,
} from '../../utils/cs-reviews';
import { shortTime } from '../../utils/format';
import { requireMe, toLogin } from '../../utils/guard';
import type { PendingOp } from '../../utils/pending';
import { loadPending, SAVE_FAILED, sendPending } from '../../utils/pending';
import { choosePhotos, uploadPhoto } from '../../utils/photo';
import { buzz, largeTextOn } from '../../utils/prefs';
import { watchBuild } from '../../utils/version';

interface HeadRowView {
  deptKey: string;
  deptName: string;
  headName: string;
  readText: string;
  readDone: boolean;
  replyText: string;
  replyDone: boolean;
  hasHead: boolean;
}

interface MentionChipView {
  id: number;
  name: string;
  deptName: string;
  isHead: boolean;
  checked: boolean;
}

interface CcStaffView {
  key: string;
  deptName: string;
  name: string;
  readText: string;
  readDone: boolean;
}

interface EventRowView {
  id: number;
  kind: string;
  kindText: string;
  staffName: string;
  time: string;
  statusText: string;
  note: string;
  ownerName: string;
  planDate: string;
  toText: string;
  ccText: string;
  images: CsSignedImage[];
}

interface UploadedPhoto {
  id: number;
  localPath: string;
}

const MAX_REPLY_IMAGES = 4;
const POLL_MS = 20000;

let me: StaffMpMe | null = null;
let pollTimer: number | null = null;
let pollRunning = false;
let pollAnchorMono = 0;
let unwatchBuild: (() => void) | null = null;
let unwatchAlert: (() => void) | null = null;
let unwatchFocus: (() => void) | null = null;
let lastAlertCount = -1;
let markingSeen = false;
let seq = 0;

function buildHeadRows(d: CsReviewDetail, now: Date): HeadRowView[] {
  if (d.deptTracks && d.deptTracks.length) {
    return d.deptTracks.map((t) => {
      const readDone = !!t.readAt;
      const replyDone = !!t.repliedAt;
      const hasResponder = typeof t.hasResponder === 'boolean' ? t.hasResponder : t.hasHead;
      const readText = !t.hasHead ? '未设主管' : readDone ? `已查看 ${shortTime(t.readAt!, now)}` : '未查看';
      const replyText = !hasResponder ? '无需回复' : replyDone ? `已回复${t.repliedByName ? `(${t.repliedByName})` : ''} ${shortTime(t.repliedAt!, now)}` : '待部门回复';
      return {
        deptKey: t.deptKey,
        deptName: t.deptName,
        headName: t.hasHead ? t.headName : t.ccStaffCount ? `暂无负责人 · 抄送 ${t.ccStaffCount} 人` : '暂无负责人',
        readText,
        readDone,
        replyText,
        replyDone,
        hasHead: hasResponder,
      };
    });
  }
  const ccs = d.headCcs || [];
  const list = d.heads && d.heads.length ? d.heads : [{ deptKey: d.deptKey, deptName: d.deptName, head: d.head }];
  return list.map((h) => {
    const cc = ccs.find((c) => c.deptKey === h.deptKey);
    const hasHead = !!(h.head || (cc && cc.hasHead));
    const readDone = !!(cc && cc.readAt);
    const headName = h.head ? h.head.name : cc && cc.hasHead ? cc.name : '暂无负责人';
    const readText = !hasHead ? '未设主管' : readDone ? `已查看 ${shortTime(cc!.readAt!, now)}` : '未查看';
    return {
      deptKey: h.deptKey,
      deptName: h.deptName,
      headName,
      readText,
      readDone,
      replyText: !hasHead ? '无需回复' : d.needsReply ? '待部门回复' : '已回复',
      replyDone: !d.needsReply,
      hasHead,
    };
  });
}

function buildCcStaffRows(list: readonly CsCcStaff[] | undefined, now: Date): CcStaffView[] {
  return (list || []).map((c) => ({
    key: `${c.deptKey}:${c.staffId}`,
    deptName: c.deptName,
    name: c.name,
    readText: c.readAt ? `已查看 ${shortTime(c.readAt, now)}` : '未查看',
    readDone: !!c.readAt,
  }));
}

function buildMentionChips(staff: readonly CsStaffOption[] | undefined, selected: readonly number[]): MentionChipView[] {
  const picked = new Set(selected);
  return (staff || []).map((s) => ({
    id: s.id,
    name: s.name,
    deptName: s.deptName,
    isHead: s.isHead,
    checked: picked.has(s.id),
  }));
}

function mapEventBase(e: CsEvent, now: Date): EventRowView {
  const recipients = e.recipients || [];
  const toNames = recipients
    .filter((r) => r.role === 'to')
    .map((r) => `${r.name}${r.staffId === null ? '' : r.readAt ? '（已看）' : '（未看）'}`);
  const ccNames = recipients
    .filter((r) => r.role === 'cc')
    .map((r) => `${r.name}${r.staffId === null ? '' : r.readAt ? '（已看）' : '（未看）'}`);
  return {
    id: e.id,
    kind: e.kind,
    kindText: CS_EVENT_TEXT[e.kind] || e.kind,
    staffName: e.staffName,
    time: shortTime(e.createdAt, now),
    statusText: e.status ? CS_STATUS_TEXT[e.status] || e.status : '',
    note: e.note,
    ownerName: e.ownerName,
    planDate: e.planDate || '',
    toText: toNames.length ? `抄送/发给：${toNames.join('、')}` : '',
    ccText: ccNames.length ? `抄送负责人：${ccNames.join('、')}` : '',
    images: [],
  };
}

Page({
  data: {
    large: false,
    id: 0,
    wantFocusReply: false,
    replyFocus: false,
    state: 'loading',
    closed: false,
    error: '',
    deptNames: '',
    occurredOn: '',
    createdByName: '',
    createdTime: '',
    statusText: '',
    msgLabel: '',
    msgTone: 'neutral' as CsMsgTone,
    content: '',
    summary: '',
    note: '',
    ownerName: '',
    canReply: false,
    needsReply: false,
    myNeedsReply: false,
    replyToCheck: false,
    replyDueText: '',
    heads: [] as HeadRowView[],
    ccStaffRows: [] as CcStaffView[],
    involvedStaffRaw: [] as CsStaffOption[],
    mentionStaffIds: [] as number[],
    mentionChips: [] as MentionChipView[],
    images: [] as CsSignedImage[],
    events: [] as EventRowView[],
    // 部门回复表单
    replyNote: '',
    planDate: '',
    replyPhotos: [] as UploadedPhoto[],
    uploading: false,
    busy: false,
    replyError: '',
    pendingText: '',
  },

  onLoad(q: Record<string, string | undefined>) {
    markingSeen = false;
    lastAlertCount = -1;
    if (unwatchBuild) unwatchBuild();
    if (unwatchAlert) unwatchAlert();
    if (unwatchFocus) unwatchFocus();
    this.setData({ large: largeTextOn(), id: Number(q.id) || 0, wantFocusReply: q.focus === 'reply', replyFocus: false });
    unwatchBuild = watchBuild(() => {
      if (this.data.id) this.load(true);
    });
    unwatchAlert = watchCsAlert((s) => {
      if (lastAlertCount >= 0 && s.total < lastAlertCount && this.data.id && this.data.state === 'ready') {
        this.load(true);
      }
      lastAlertCount = s.total;
    });
    unwatchFocus = watchCsRectifyFocus((reviewId) => {
      if (reviewId === this.data.id) {
        this.setData({ wantFocusReply: true });
        this.load(true);
        this.focusReplySection();
      }
    });
  },

  async onShow() {
    this.setData({ large: largeTextOn() });
    me = await requireMe();
    if (!me) return;
    this.showPending();
    if (!this.data.id) {
      this.setData({ state: 'error', error: '缺少差评编号，请返回重试' });
      return;
    }
    this.load(false);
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
    if (unwatchFocus) unwatchFocus();
    unwatchFocus = null;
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
        this.load(true);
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

  focusReplySection() {
    if (!this.data.canReply) return;
    this.setData({ replyFocus: true, wantFocusReply: false });
    try {
      wx.pageScrollTo({ selector: '#cs-reply-section', duration: 200 });
    } catch {
      // 忽略滚动异常
    }
  },

  showPending() {
    if (!me || !this.data.id) return;
    const p = loadPending(me.staff.id, 'cs_review_reply', this.data.id);
    this.setData({
      pendingText: p ? `${shortTime(new Date(p.at).toISOString())} 的「${p.label}」未收到门店系统明确回复，可能已经提交。` : '',
    });
  },

  applyDetail(d: CsReviewDetail) {
    const now = new Date(csServerNowMs());
    const msg = csMessageStatus(d);
    const prevByEv: Record<number, CsSignedImage[]> = {};
    for (const ev of this.data.events) {
      if (ev.images && ev.images.length) prevByEv[ev.id] = ev.images;
    }
    const eventsDesc = (d.events || []).slice().reverse().map((e) => ({ ...mapEventBase(e, now), images: prevByEv[e.id] || [] }));
    const myNeedsReply = typeof d.myNeedsReply === 'boolean' ? d.myNeedsReply : d.needsReply;
    const involvedStaff = d.involvedStaff || [];
    const validMentionIds = this.data.mentionStaffIds.filter((sid) => involvedStaff.some((s) => s.id === sid));
    this.setData({
      state: 'ready',
      closed: false,
      error: '',
      deptNames: csDeptNames(d),
      occurredOn: d.occurredOn,
      createdByName: d.createdByName,
      createdTime: shortTime(d.createdAt, now),
      statusText: CS_STATUS_TEXT[d.status] || d.status,
      msgLabel: msg.label,
      msgTone: msg.tone,
      content: d.content,
      summary: d.summary,
      note: d.note,
      ownerName: d.ownerName,
      canReply: d.canReply,
      needsReply: d.needsReply,
      myNeedsReply,
      replyToCheck: d.replyToCheck,
      replyDueText: d.replyDueAt ? shortTime(d.replyDueAt, now) : '',
      heads: buildHeadRows(d, now),
      ccStaffRows: buildCcStaffRows(d.ccStaff, now),
      involvedStaffRaw: involvedStaff,
      mentionStaffIds: validMentionIds,
      mentionChips: buildMentionChips(involvedStaff, validMentionIds),
      events: eventsDesc,
    });
    if (this.data.wantFocusReply && d.canReply) {
      this.focusReplySection();
    }
  },

  async hydrateImages(d: CsReviewDetail, mine: number) {
    const [orig, evImgs] = await Promise.all([
      signCsImages(d.images || []),
      Promise.all((d.events || []).slice().reverse().map(async (e) => ({ id: e.id, imgs: await signCsImages(e.images || []) }))),
    ]);
    if (mine !== seq) return;
    const byEv: Record<number, CsSignedImage[]> = {};
    for (const item of evImgs) byEv[item.id] = item.imgs;
    const nextEvents = this.data.events.map((ev) => ({ ...ev, images: byEv[ev.id] || ev.images }));
    this.setData({ images: orig, events: nextEvents });
  },

  async ensureSeenIfNoMandatoryPopup(d: CsReviewDetail, mine: number) {
    if (!d.myUnreadCc || markingSeen) return;
    markingSeen = true;
    try {
      // 若本人为涉及部门负责人且存在未确认强制弹窗，交给 <nav-bar> 强制弹窗由本人勾选「我已知晓」/「立即整改」后落库留痕，绝不静默跳过
      const alertSnap = await syncCsAlerts(true);
      if (mine !== seq) return;
      if (alertSnap.queue.some((a) => a.reviewId === d.id)) return;
      const r = await markCsSeen(d.id, { action: 'view' });
      if (r.marked > 0 && mine === seq) {
        const fresh = await loadCsDetail(d.id);
        if (mine === seq) {
          this.applyDetail(fresh);
          this.hydrateImages(fresh, mine);
        }
      }
    } catch {
      // 自动标已读失败不阻塞详情展示
    } finally {
      markingSeen = false;
    }
  },

  async load(silent = false) {
    const mine = ++seq;
    try {
      const d = await loadCsDetail(this.data.id);
      if (mine !== seq) return;
      this.applyDetail(d);
      this.hydrateImages(d, mine);
      if (d.myUnreadCc) void this.ensureSeenIfNoMandatoryPopup(d, mine);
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

  onRetry() {
    this.setData({ state: 'loading', closed: false, error: '' });
    this.load(false);
  },

  async onPullDownRefresh() {
    await Promise.all([this.load(false), syncCsAlerts(true)]);
    wx.stopPullDownRefresh();
  },

  onPreviewMain(e: WechatMiniprogram.TouchEvent) {
    const url = String(e.currentTarget.dataset.url || '');
    const urls = this.data.images.map((x) => x.full).filter(Boolean);
    if (url && urls.length) wx.previewImage({ current: url, urls });
  },

  onPreviewEvent(e: WechatMiniprogram.TouchEvent) {
    const evId = Number(e.currentTarget.dataset.ev);
    const url = String(e.currentTarget.dataset.url || '');
    const ev = this.data.events.find((x) => x.id === evId);
    const urls = ev ? ev.images.map((x) => x.full).filter(Boolean) : [];
    if (url && urls.length) wx.previewImage({ current: url, urls });
  },

  onReplyInput(e: WechatMiniprogram.Input) {
    this.setData({ replyNote: e.detail.value, replyError: '' });
  },

  onToggleMention(e: WechatMiniprogram.TouchEvent) {
    if (this.data.busy) return;
    const id = Number(e.currentTarget.dataset.id);
    if (!id) return;
    const cur = this.data.mentionStaffIds;
    let next: number[];
    if (cur.indexOf(id) >= 0) {
      next = cur.filter((x) => x !== id);
    } else {
      if (cur.length >= CS_MAX_OWNERS) {
        wx.showToast({ title: `最多勾选 ${CS_MAX_OWNERS} 位员工`, icon: 'none' });
        return;
      }
      next = cur.concat(id);
    }
    this.setData({
      mentionStaffIds: next,
      mentionChips: buildMentionChips(this.data.involvedStaffRaw, next),
    });
  },

  onPlanDate(e: WechatMiniprogram.PickerChange) {
    this.setData({ planDate: String(e.detail.value || '') });
  },

  onClearPlanDate() {
    this.setData({ planDate: '' });
  },

  async onAddPhoto() {
    if (this.data.uploading || this.data.busy) return;
    const left = MAX_REPLY_IMAGES - this.data.replyPhotos.length;
    if (left <= 0) return;
    this.setData({ uploading: true, replyError: '' });
    try {
      const paths = await choosePhotos(left, false);
      if (!paths.length) return;
      const added: UploadedPhoto[] = [];
      for (const p of paths) {
        const att = await uploadPhoto(p, 'cs-reply');
        added.push({ id: att.id, localPath: p });
      }
      this.setData({ replyPhotos: this.data.replyPhotos.concat(added) });
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      this.setData({ replyError: messageOf(e) });
    } finally {
      this.setData({ uploading: false });
    }
  },

  onRemovePhoto(e: WechatMiniprogram.TouchEvent) {
    const id = Number(e.currentTarget.dataset.id);
    this.setData({ replyPhotos: this.data.replyPhotos.filter((p) => p.id !== id) });
  },

  async onSubmitReply() {
    if (!me || this.data.busy || this.data.uploading) return;
    const note = this.data.replyNote.trim();
    if (!note) {
      this.setData({ replyError: '请先填写部门回复' });
      return;
    }
    const op = buildCsReplyOp(
      me.staff.id,
      this.data.id,
      note,
      this.data.planDate || null,
      this.data.replyPhotos.map((p) => p.id),
      this.data.mentionStaffIds,
    );
    await this.sendReply(op);
  },

  async onResendReply() {
    if (!me || this.data.busy) return;
    const op = loadPending(me.staff.id, 'cs_review_reply', this.data.id);
    if (!op) {
      this.showPending();
      return;
    }
    await this.sendReply(op);
  },

  async sendReply(op: PendingOp) {
    this.setData({ busy: true, replyError: '' });
    try {
      const r = await sendPending<CsReviewDetail>(op);
      if (r.status === 'not_sent') {
        this.setData({ replyError: SAVE_FAILED });
        return;
      }
      if (r.status === 'signed_out') return toLogin();
      if (r.status === 'blocked') {
        this.showPending();
        this.setData({ replyError: '上一条整改回复尚未收到结果，请先点击「原样重提」确认' });
        return;
      }
      if (r.status === 'ok') {
        buzz();
        this.applyDetail(r.data);
        this.hydrateImages(r.data, ++seq);
        this.setData({
          replyNote: '',
          planDate: '',
          replyPhotos: [],
          mentionStaffIds: [],
          mentionChips: buildMentionChips(this.data.involvedStaffRaw, []),
          pendingText: '',
          replyFocus: false,
        });
        void syncCsAlerts(true);
        wx.showToast({ title: '部门回复已提交，已抄送大客户部', icon: 'success', duration: 1800 });
        return;
      }
      if (r.status === 'confirmed') {
        this.setData({
          replyNote: '',
          planDate: '',
          replyPhotos: [],
          mentionStaffIds: [],
          mentionChips: buildMentionChips(this.data.involvedStaffRaw, []),
          pendingText: '',
          replyFocus: false,
        });
        wx.showToast({ title: '部门回复已同步', icon: 'success', duration: 1800 });
        await Promise.all([this.load(false), syncCsAlerts(true)]);
        return;
      }
      if (r.status === 'rejected') {
        this.setData({ replyError: messageOf(r.error) });
        this.showPending();
        return;
      }
      this.showPending();
      wx.showToast({ title: '未收到回复，请点「原样重提」', icon: 'none' });
    } finally {
      this.setData({ busy: false });
      this.showPending();
    }
  },
});
