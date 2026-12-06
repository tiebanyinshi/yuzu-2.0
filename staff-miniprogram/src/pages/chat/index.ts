// 一个会话（员工小程序 1.7.0，docs/STAFF_MP.md 第 11.2 节）：照网页即时通讯的会话页——先取最近 30 条，「查看更早的消息」往上翻；
// 开着时每 3 秒取一次新消息（after 只算取到的、since 接着取撤回；有系统消息就重新取会话详情），页面显示着才报已读。
// 发文字（群里打「@」能选人，选过的名字还留在文字里才算 @）、发图片（拍或从相册选，先传成附件）；发出去先存在手机上（存不下就不发），
// 没收到结果的写「没发出去」，可以「重发」（同一个操作编号，不会多一条）或「不发了」。自己的 2 分钟内长按撤回。
// 群公告写在上面；解散了的群只能看。1.7.1 起：发文件（从微信聊天里选，先传成附件）；群里点「几人已读」看谁读了、谁没读；
// 上面的「群设置」进单独一页（pages/group：群名、公告、成员、拉人、设管理员、转让、移出、退群、解散）。
// 1.15.0（店主 2026-12-06 确认的预览）：每条带头像（点了看员工资料，自己的看个人资料），隔 5 分钟以上写一行时间；
// 长按出一排浮在消息上面的小菜单（复制、撤回）。
// 1.17.0（店主 2026-12-06 CH1–CH5，主线 #261）：头像换成自己传的（没传的照旧写名字第一个字）；长按加「引用」（输入框上面一条
// 「回复 某某：……」，发的时候带 replyTo，原样重提照原值）与「删除」（只删自己看到的）；被引用的撤回了，摘要换成「原消息已撤回」，
// 正在引用它的取消。上面的「设置」：置顶、免打扰、查找聊天记录（?q=，最近 30 条）、清空聊天记录、删除聊天（都带点下去那一刻
// 页面上显示到的最后一条 upTo，之后来的新消息不删；没收到回复的照原值再试），群里还有「群设置」。都只对自己。
// 接口：GET /api/oa/im/conversations/:id、…/messages、…/poll，POST …/messages、…/read、…/leave、/api/oa/im/messages/:id/revoke（网页同一套）。

import type { StaffMpMe, StaffMpMediaLink } from '../../../../src/shared/staffmp';
import type { ImConversationDetail, ImMessage, ImMessagePage, ImPollResult, ImRead, ImSent } from '../../../../src/shared/oa-im';
import { absoluteUrl, call, download, isApiError, isOffline, isRejected, messageOf } from '../../utils/api';
import { requireMe, toLogin } from '../../utils/guard';
import {
  applyMention,
  bubbleOf,
  dropPendingMessage,
  fileCheck,
  loadPendingMessages,
  mentionCandidates,
  mentionQuery,
  mentionsOf,
  mergeMessages,
  nextCursor,
  POLL_MS,
  readersOf,
  receiptText,
  savePendingMessage,
  TEXT_MAX,
  timeSeparators,
} from '../../utils/im';
import { replyDraftOf, withRevoked } from '../../utils/im-reply';
import { avatarNow, loadAvatars } from '../../utils/avatar';
import type { Bubble, PendingMessage } from '../../utils/im';
import { chooseChatFile, choosePhotos, uploadFile, uploadPhoto } from '../../utils/photo';
import { largeTextOn } from '../../utils/prefs';
import { shortTime } from '../../utils/format';
import { uuid } from '../../utils/uuid';

let me: StaffMpMe | null = null;
let detail: ImConversationDetail | null = null;
let messages: ImMessage[] = [];
let cursor = 0;
let syncedAt = '';
let reads: ImRead[] = [];
let readUpTo = 0;
let timer: number | null = null;
let polling = false;
let gen = 0;
/** 选过的 @（发的时候按文字里还留着的算） */
let picked: { id: number; name: string }[] = [];
/** 图片的短时地址（按附件编号；过期前不再要） */
const thumbs: Record<number, { url: string; expiresAt: number }> = {};

const OPENABLE = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'];

Page({
  data: {
    large: false,
    id: 0,
    state: 'loading',
    error: '',
    title: '',
    group: false,
    dissolved: false,
    notice: '',
    memberCount: 0,
    bubbles: [] as (Bubble & { thumb: string; sep: string })[],
    /** 长按的小菜单：浮在那条消息上面（top 是页面里的像素位置） */
    menu: null as null | { id: number; items: string[]; top: number; mine: boolean },
    /** 正在引用的那一条（输入框上面） */
    replying: null as null | { id: number; senderName: string; preview: string },
    pinned: false,
    muted: false,
    /** 查找聊天记录 */
    findOpen: false,
    findQ: '',
    findBusy: false,
    findDone: false,
    findHits: [] as { id: number; sender: string; text: string; time: string }[],
    failed: [] as { clientKey: string; text: string }[],
    receipt: '',
    hasMore: false,
    loadingMore: false,
    text: '',
    sending: false,
    candidates: [] as { id: number; name: string }[],
    /** 群里点「几人已读」：谁读了、谁没读（最后一条自己发的） */
    readersOpen: false,
    readCount: 0,
    readText: '',
    unreadCount: 0,
    unreadText: '',
  },

  onLoad(q: Record<string, string | undefined>) {
    detail = null;
    messages = [];
    cursor = 0;
    syncedAt = '';
    reads = [];
    readUpTo = 0;
    picked = [];
    this.setData({ large: largeTextOn(), id: Number(q.id) || 0 });
  },

  async onShow() {
    const my = ++gen;
    me = await requireMe();
    if (!me || my !== gen) return;
    if (!detail) await this.load();
    else await this.poll();
    if (my === gen && timer === null) timer = setInterval(() => this.poll(), POLL_MS) as unknown as number;
  },

  onHide() {
    gen += 1;
    if (timer !== null) clearInterval(timer);
    timer = null;
  },

  onUnload() {
    this.onHide();
  },

  async load() {
    const my = gen;
    try {
      const [d, page] = await Promise.all([call<ImConversationDetail>('GET', `/oa/im/conversations/${this.data.id}`), call<ImMessagePage>('GET', `/oa/im/conversations/${this.data.id}/messages`)]);
      if (my !== gen) return;
      detail = d;
      messages = page.messages;
      cursor = nextCursor(0, page.messages);
      syncedAt = page.syncedAt;
      reads = page.reads;
      readUpTo = d.lastReadMessageId;
      this.setData({ state: 'ready', error: '', hasMore: page.hasMore });
      this.renderDetail();
      this.render(true);
      this.markRead();
    } catch (e) {
      if (my !== gen) return;
      if (isApiError(e) && e.status === 401) return toLogin();
      this.setData({ state: isOffline(e) ? 'offline' : 'error', error: isApiError(e) && e.status === 404 ? '这个会话不存在，或者你已经不在里面了' : messageOf(e) });
    }
  },

  /** 取一次新消息与撤回 */
  async poll() {
    if (polling || !detail) return;
    polling = true;
    const my = gen;
    try {
      const r = await call<ImPollResult>('GET', `/oa/im/conversations/${this.data.id}/poll?after=${cursor}&since=${encodeURIComponent(syncedAt)}`);
      if (my !== gen) return;
      const fresh = r.messages.filter((m) => !messages.some((x) => x.id === m.id));
      messages = withRevoked(mergeMessages(messages, r.messages, r.revoked), r.revoked);
      if (this.data.replying && r.revoked.indexOf(this.data.replying.id) >= 0) this.setData({ replying: null });
      cursor = nextCursor(cursor, r.messages);
      syncedAt = r.syncedAt;
      reads = r.reads;
      // 有系统消息（拉人、改名、解散……）：重新取会话详情
      if (r.messages.some((m) => m.kind === 'system')) {
        detail = await call<ImConversationDetail>('GET', `/oa/im/conversations/${this.data.id}`);
        if (my !== gen) return;
        this.renderDetail();
      }
      this.render(fresh.length > 0);
      this.markRead();
    } catch (e) {
      if (isApiError(e) && e.status === 401) toLogin();
      // 别的（没网、门店忙）：下一次再取
    } finally {
      polling = false;
    }
  },

  /** 页面显示着才报已读（只往前走） */
  markRead() {
    if (cursor <= readUpTo) return;
    const upTo = cursor;
    call('POST', `/oa/im/conversations/${this.data.id}/read`, { upTo })
      .then(() => {
        readUpTo = Math.max(readUpTo, upTo);
      })
      .catch(() => undefined);
  },

  renderDetail() {
    if (!detail || !me) return;
    const d = detail;
    this.setData({
      title: d.title,
      group: d.kind === 'group',
      dissolved: d.dissolved,
      notice: d.notice ? d.notice.text : '',
      memberCount: d.members.length,
      pinned: !!d.pinned,
      muted: !!d.muted,
    });
  },

  /** 画消息（toBottom：滚到最下面） */
  render(toBottom: boolean) {
    if (!me || !detail) return;
    const meId = me.staff.id;
    const now = Date.now();
    const seps = timeSeparators(messages, new Date(now));
    const bubbles = messages.map((m, i) => ({
      ...bubbleOf(m, meId, now),
      sep: seps[i] ?? '',
      avatar: avatarNow(m.senderAvatarUrl),
      thumb: m.attachment && thumbs[m.attachment.id] && thumbs[m.attachment.id]!.expiresAt > now ? thumbs[m.attachment.id]!.url : '',
    }));
    const lastMine = [...messages].reverse().find((m) => m.senderId === meId && m.kind !== 'system' && !m.revoked);
    const failed = loadPendingMessages(meId, this.data.id).map((p) => ({
      clientKey: p.clientKey,
      text: p.kind === 'image' ? '[图片]' : p.kind === 'file' ? `[文件] ${p.fileName ?? ''}` : p.body,
    }));
    this.setData({ bubbles, failed, receipt: lastMine ? receiptText(detail.kind, lastMine.id, detail.members, reads, meId) : '' });
    if (toBottom) wx.nextTick(() => wx.pageScrollTo({ scrollTop: 1000000, duration: 0 }));
    this.loadThumbs();
    loadAvatars(
      messages.map((m) => m.senderAvatarUrl),
      (url, link) => {
        this.data.bubbles.forEach((b, i) => {
          if (b.avatarUrl === url && b.avatar !== link) this.setData({ [`bubbles[${i}].avatar`]: link });
        });
      },
    );
  },

  /** 图片要短时地址（<image> 带不了请求头）；拿过的过期前不再要 */
  async loadThumbs() {
    const now = Date.now();
    const need = messages.filter((m) => m.attachment && m.attachment.isImage && !m.revoked && !(thumbs[m.attachment.id] && thumbs[m.attachment.id]!.expiresAt > now + 30000));
    for (const m of need.slice(-20)) {
      const a = m.attachment!;
      try {
        const link = await call<StaffMpMediaLink>('POST', '/media', { kind: a.hasThumb ? 'thumb' : 'attachment', id: a.id });
        thumbs[a.id] = { url: absoluteUrl(link.url), expiresAt: Date.parse(link.expiresAt) || now + 5 * 60000 };
        const i = this.data.bubbles.findIndex((b) => b.attachmentId === a.id);
        if (i >= 0) this.setData({ [`bubbles[${i}].thumb`]: thumbs[a.id]!.url });
      } catch {
        // 撤回了、退群了、没网：只写「[图片]」
      }
    }
  },

  async onMore() {
    if (this.data.loadingMore || !messages.length) return;
    this.setData({ loadingMore: true });
    try {
      const page = await call<ImMessagePage>('GET', `/oa/im/conversations/${this.data.id}/messages?before=${messages[0]!.id}`);
      messages = mergeMessages(messages, page.messages);
      this.setData({ hasMore: page.hasMore });
      this.render(false);
    } catch (e) {
      wx.showToast({ title: messageOf(e), icon: 'none' });
    } finally {
      this.setData({ loadingMore: false });
    }
  },

  // ── 发 ──

  onInput(e: WechatMiniprogram.Input) {
    const text = e.detail.value;
    const q = this.data.group && detail && me ? mentionQuery(text) : null;
    this.setData({ text, candidates: q === null || !detail || !me ? [] : mentionCandidates(detail.members, q, me.staff.id) });
  },

  onMention(e: WechatMiniprogram.TouchEvent) {
    const c = this.data.candidates.find((x) => x.id === Number(e.currentTarget.dataset.id));
    if (!c) return;
    picked = picked.filter((p) => p.id !== c.id).concat([c]);
    this.setData({ text: applyMention(this.data.text, c.name), candidates: [] });
  },

  async onSend() {
    if (!me || this.data.sending) return;
    const body = this.data.text.trim();
    if (!body) return;
    if ([...body].length > TEXT_MAX) {
      wx.showToast({ title: `一条最多 ${TEXT_MAX} 个字`, icon: 'none' });
      return;
    }
    const at = this.data.group ? mentionsOf(body, picked) : { mentions: [], mentionAll: false };
    const replyTo = this.data.replying ? this.data.replying.id : null;
    const p: PendingMessage = { clientKey: uuid(), kind: 'text', body, attachmentId: null, mentions: at.mentions, mentionAll: at.mentionAll, at: Date.now(), replyTo };
    if (!savePendingMessage(me.staff.id, this.data.id, p)) {
      wx.showToast({ title: '手机上存不下，为了不重复没有发：清一下微信的存储空间再试', icon: 'none' });
      return;
    }
    this.setData({ text: '', candidates: [], replying: null });
    picked = [];
    await this.deliver(p);
  },

  async onImage() {
    if (!me || this.data.sending) return;
    try {
      const [path] = await choosePhotos(1, false);
      if (!path) return;
      this.setData({ sending: true });
      const a = await uploadPhoto(path, `聊天图片-${Date.now()}`);
      const p: PendingMessage = { clientKey: uuid(), kind: 'image', body: '', attachmentId: a.id, mentions: [], mentionAll: false, at: Date.now() };
      if (!savePendingMessage(me.staff.id, this.data.id, p)) {
        wx.showToast({ title: '手机上存不下，为了不重复没有发', icon: 'none' });
        return;
      }
      await this.deliver(p);
    } catch (e) {
      wx.showToast({ title: `图片没发出去：${messageOf(e)}`, icon: 'none' });
    } finally {
      this.setData({ sending: false });
    }
  },

  /** 发文件（1.7.1）：从微信聊天里选一个，核对格式与大小，先传成附件再发 */
  async onFile() {
    if (!me || this.data.sending) return;
    try {
      const f = await chooseChatFile();
      if (!f) return;
      const ok = fileCheck(f.name, f.size);
      if (ok.error) {
        wx.showToast({ title: ok.error, icon: 'none' });
        return;
      }
      this.setData({ sending: true });
      const a = await uploadFile(f.path, f.name, ok.mime);
      const p: PendingMessage = { clientKey: uuid(), kind: 'file', body: '', attachmentId: a.id, fileName: a.fileName, mentions: [], mentionAll: false, at: Date.now() };
      if (!savePendingMessage(me.staff.id, this.data.id, p)) {
        wx.showToast({ title: '手机上存不下，为了不重复没有发', icon: 'none' });
        return;
      }
      await this.deliver(p);
    } catch (e) {
      wx.showToast({ title: `文件没发出去：${messageOf(e)}`, icon: 'none' });
    } finally {
      this.setData({ sending: false });
    }
  },

  /** 交一条（第一次或重发，同一个操作编号）：成功或明确被拒都从手机上删掉；别的留着写「没发出去」 */
  async deliver(p: PendingMessage) {
    if (!me) return;
    this.setData({ sending: true });
    try {
      const r = await call<ImSent>('POST', `/oa/im/conversations/${this.data.id}/messages`, {
        clientKey: p.clientKey,
        kind: p.kind,
        body: p.body,
        attachmentId: p.attachmentId,
        mentions: p.mentions,
        mentionAll: p.mentionAll,
        ...(p.replyTo ? { replyTo: p.replyTo } : {}),
      });
      dropPendingMessage(me.staff.id, this.data.id, p.clientKey);
      // 自己发的不推进取新消息的位置（免得跳过别人在它之前发的）
      messages = mergeMessages(messages, [r.message]);
      this.render(true);
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      if (isRejected(e)) {
        // 门店系统明确拒绝（不在群里了、群解散了、内容不对）：不再留着
        dropPendingMessage(me.staff.id, this.data.id, p.clientKey);
        wx.showToast({ title: messageOf(e), icon: 'none' });
      }
      this.render(false);
    } finally {
      this.setData({ sending: false });
    }
  },

  async onResend(e: WechatMiniprogram.TouchEvent) {
    if (!me) return;
    const p = loadPendingMessages(me.staff.id, this.data.id).find((x) => x.clientKey === e.currentTarget.dataset.key);
    if (p) await this.deliver(p);
  },

  onGiveUp(e: WechatMiniprogram.TouchEvent) {
    if (!me) return;
    const key = String(e.currentTarget.dataset.key);
    wx.showModal({
      title: '不发这一条了？',
      content: '只是不在手机上留着；门店系统要是已经收到了，它还是会出现在聊天里（2 分钟内可以撤回）。',
      confirmText: '不发了',
      cancelText: '留着',
      success: (r) => {
        if (!r.confirm || !me) return;
        dropPendingMessage(me.staff.id, this.data.id, key);
        this.render(false);
      },
    });
  },

  // ── 看图、文件、撤回 ──

  async onAttachment(e: WechatMiniprogram.TouchEvent) {
    const b = this.data.bubbles.find((x) => x.id === Number(e.currentTarget.dataset.id));
    if (!b || !b.attachmentId || b.revoked) return;
    try {
      if (b.kind === 'image') {
        const link = await call<StaffMpMediaLink>('POST', '/media', { kind: 'attachment', id: b.attachmentId });
        wx.previewImage({ urls: [absoluteUrl(link.url)] });
        return;
      }
      const ext = (/\.([a-z0-9]+)$/i.exec(b.fileName)?.[1] ?? '').toLowerCase();
      if (OPENABLE.indexOf(ext) < 0) {
        wx.showToast({ title: '这种文件小程序里打不开，请在电脑上看', icon: 'none' });
        return;
      }
      const path = await download(`/oa/attachments/${b.attachmentId}`);
      wx.openDocument({ filePath: path, fileType: ext as 'pdf', showMenu: false });
    } catch (err) {
      wx.showToast({ title: messageOf(err), icon: 'none' });
    }
  },

  onLongPress(e: WechatMiniprogram.TouchEvent) {
    const b = this.data.bubbles.find((x) => x.id === Number(e.currentTarget.dataset.id));
    if (!b) return;
    const items = [
      ...(b.kind === 'text' && !b.revoked ? ['复制'] : []),
      ...(!b.revoked && !b.system && !this.data.dissolved ? ['引用'] : []),
      ...(b.canRevoke ? ['撤回'] : []),
      ...(!b.system ? ['删除'] : []),
    ];
    if (!items.length) return;
    const t = e.touches && e.touches[0];
    const y = t ? t.clientY : 200;
    const { windowHeight } = wx.getWindowInfo();
    // 浮在手指上面；太靠上（顶到导航栏）就放到手指下面
    const top = y < 160 ? Math.min(y + 24, windowHeight - 120) : y - 72;
    try {
      wx.vibrateShort({ type: 'light' });
    } catch {
      // 不支持震动的不管
    }
    this.setData({ menu: { id: b.id, items, top, mine: b.mine } });
  },

  onCloseMenu() {
    this.setData({ menu: null });
  },

  async onMenu(e: WechatMiniprogram.TouchEvent) {
    const menu = this.data.menu;
    this.setData({ menu: null });
    const b = menu ? this.data.bubbles.find((x) => x.id === menu.id) : undefined;
    if (!b) return;
    const what = String(e.currentTarget.dataset.what);
    if (what === '复制') {
      wx.setClipboardData({ data: b.text });
      return;
    }
    if (what === '引用') {
      const m = messages.find((x) => x.id === b.id);
      if (m) this.setData({ replying: replyDraftOf(m) });
      return;
    }
    if (what === '删除') return this.hideMessage(b.id);
    if (what !== '撤回') return;
    try {
      const m = await call<ImMessage>('POST', `/oa/im/messages/${b.id}/revoke`, {});
      messages = withRevoked(mergeMessages(messages, [m]), [b.id]);
      if (this.data.replying && this.data.replying.id === b.id) this.setData({ replying: null });
      this.render(false);
    } catch (err) {
      wx.showToast({ title: messageOf(err), icon: 'none' });
    }
  },

  onCancelReply() {
    this.setData({ replying: null });
  },

  /** 删除一条（CH4）：只删自己看到的，别人不受影响 */
  hideMessage(id: number) {
    wx.showModal({
      title: '删除这条消息？',
      content: '只从你这边删掉，别人还能看到。',
      confirmText: '删除',
      cancelText: '不删',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          await call('POST', `/oa/im/messages/${id}/hide`, {});
          messages = messages.filter((m) => m.id !== id);
          if (this.data.replying && this.data.replying.id === id) this.setData({ replying: null });
          this.render(false);
        } catch (err) {
          if (isApiError(err) && err.status === 401) return toLogin();
          wx.showToast({ title: messageOf(err), icon: 'none' });
        }
      },
    });
  },

  // ── 设置：置顶、免打扰、查找、清空、删除聊天（1.17.0，CH2–CH4、CH7） ──

  onMoreSettings() {
    const items = [...(this.data.group ? ['群设置'] : []), this.data.pinned ? '取消置顶' : '置顶聊天', this.data.muted ? '打开消息提醒' : '消息免打扰', '查找聊天记录', '清空聊天记录', '删除聊天'];
    wx.showActionSheet({
      itemList: items,
      success: (r) => {
        const what = items[r.tapIndex];
        if (what === '群设置') this.onSettings();
        else if (what === '取消置顶' || what === '置顶聊天') this.setPrefs({ pinned: !this.data.pinned });
        else if (what === '打开消息提醒' || what === '消息免打扰') this.setPrefs({ muted: !this.data.muted });
        else if (what === '查找聊天记录') this.setData({ findOpen: true, findQ: '', findHits: [], findDone: false });
        else if (what === '清空聊天记录') this.askClear(false);
        else if (what === '删除聊天') this.askClear(true);
      },
    });
  },

  async setPrefs(p: { pinned?: boolean; muted?: boolean }) {
    try {
      const r = await call<{ pinned: boolean; muted: boolean }>('PUT', `/oa/im/conversations/${this.data.id}/prefs`, p);
      this.setData({ pinned: r.pinned, muted: r.muted });
      wx.showToast({ title: p.pinned !== undefined ? (r.pinned ? '已置顶' : '已取消置顶') : r.muted ? '已设免打扰' : '已打开提醒', icon: 'none' });
    } catch (err) {
      if (isApiError(err) && err.status === 401) return toLogin();
      wx.showToast({ title: messageOf(err), icon: 'none' });
    }
  },

  /** 清空（hide=false）或删除聊天（hide=true）：点下去那一刻定下 upTo＝页面上显示到的最后一条 */
  askClear(hide: boolean) {
    const upTo = messages.length ? messages[messages.length - 1]!.id : 0;
    wx.showModal({
      title: hide ? '删除这个聊天？' : '清空聊天记录？',
      content: hide ? '只从你这边删掉这个聊天和里面的消息，别人不受影响；之后有新消息会重新出现。' : '只清空你这边看到的消息，别人不受影响。',
      confirmText: hide ? '删除' : '清空',
      cancelText: '取消',
      success: (r) => {
        if (r.confirm) this.clear(hide, upTo);
      },
    });
  },

  async clear(hide: boolean, upTo: number) {
    try {
      await call('POST', `/oa/im/conversations/${this.data.id}/${hide ? 'hide' : 'clear'}`, { upTo });
      if (hide) {
        wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/messages/index' }) });
        return;
      }
      messages = messages.filter((m) => m.id > upTo);
      this.setData({ hasMore: false, replying: null });
      this.render(false);
      wx.showToast({ title: '已清空', icon: 'none' });
    } catch (err) {
      if (isApiError(err) && err.status === 401) return toLogin();
      if (isRejected(err)) {
        wx.showToast({ title: messageOf(err), icon: 'none' });
        return;
      }
      // 没收到回复：照刚才的位置再试（只对自己、按 upTo，不会多删）
      wx.showModal({
        title: '没收到门店系统的回复',
        content: `可能已经${hide ? '删掉' : '清空'}了。再试一次（按刚才的位置，之后的新消息不会被${hide ? '删' : '清'}）？`,
        confirmText: '再试一次',
        cancelText: '先不了',
        success: (r) => {
          if (r.confirm) this.clear(hide, upTo);
        },
      });
    }
  },

  onFindInput(e: WechatMiniprogram.Input) {
    this.setData({ findQ: e.detail.value });
  },

  async onFind() {
    const q = this.data.findQ.trim();
    if (!q || this.data.findBusy || !me) return;
    const meId = me.staff.id;
    this.setData({ findBusy: true });
    try {
      const page = await call<ImMessagePage>('GET', `/oa/im/conversations/${this.data.id}/messages?q=${encodeURIComponent(q.slice(0, 30))}`);
      const now = new Date();
      this.setData({
        findDone: true,
        findHits: page.messages
          .slice()
          .reverse()
          .map((m) => ({ id: m.id, sender: m.senderId === meId ? '我' : m.senderName, text: m.body, time: shortTime(m.createdAt, now) })),
      });
    } catch (err) {
      if (isApiError(err) && err.status === 401) return toLogin();
      wx.showToast({ title: messageOf(err), icon: 'none' });
    } finally {
      this.setData({ findBusy: false });
    }
  },

  onCloseFind() {
    this.setData({ findOpen: false });
  },

  /** 点头像：同事的看员工资料，自己的看个人资料 */
  onAvatar(e: WechatMiniprogram.TouchEvent) {
    const id = Number(e.currentTarget.dataset.sid);
    if (!id) return;
    if (me && id === me.staff.id) wx.navigateTo({ url: '/pages/profile/index' });
    else wx.navigateTo({ url: `/pages/colleague/index?id=${id}` });
  },

  // ── 群设置、已读名单 ──

  onSettings() {
    wx.navigateTo({ url: `/pages/group/index?id=${this.data.id}` });
  },

  onReceipt() {
    if (!me || !detail || detail.kind !== 'group') return;
    const meId = me.staff.id;
    const lastMine = [...messages].reverse().find((m) => m.senderId === meId && m.kind !== 'system' && !m.revoked);
    if (!lastMine) return;
    const { read, unread } = readersOf(
      lastMine.id,
      detail.members.filter((m) => m.staffId !== meId),
      reads.filter((r) => r.staffId !== meId),
    );
    this.setData({
      readersOpen: true,
      readCount: read.length,
      readText: read.length ? read.map((m) => m.name).join('、') : '还没有人读',
      unreadCount: unread.length,
      unreadText: unread.length ? unread.map((m) => m.name).join('、') : '都读了',
    });
  },

  onCloseReaders() {
    this.setData({ readersOpen: false });
  },

  noop() {},

  onRetry() {
    this.setData({ state: 'loading' });
    this.load();
  },
});
