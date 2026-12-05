// 群设置（员工小程序 1.7.1，docs/STAFF_MP.md 第 11.2 节）：照网页聊天页的「群设置」（src/client/features/oa/ImGroupSettings.tsx）——
// 群名、群公告（群主、管理员能改）、成员（群主 / 管理员 / 本部门的标出来；点一位：发消息、设 / 撤管理员、转让群主、移出群聊）、
// 拉人进群（群主、管理员）、退出群聊（群主先转让，按部门进部门群的不能退）、解散（群主）。按钮按 utils/im 的规则显示，
// 门店系统照同一个规则当场核对。这些操作不带操作编号、按结果幂等（重复做直接算成功）：没收到结果就重新取一次群的现状，再决定要不要重做。
// 接口：GET /api/oa/im/conversations/:id，POST …/members、…/members/:staffId/remove、…/transfer、…/dissolve、…/leave，
// PUT …/members/:staffId/role、…/name、…/notice（网页同一套）。

import type { StaffMpMe } from '../../../../src/shared/staffmp';
import type { ImConversationDetail, ImMember } from '../../../../src/shared/oa-im';
import { call, isApiError, isOffline, isRejected, messageOf } from '../../utils/api';
import { requireMe, toLogin } from '../../utils/guard';
import { canManageGroup, GROUP_NAME_MAX, leaveRule, memberActions, NOTICE_MAX, roleTag } from '../../utils/im';
import type { MemberAction } from '../../utils/im';
import { initialOf } from '../../utils/format';
import { largeTextOn } from '../../utils/prefs';

let me: StaffMpMe | null = null;
let detail: ImConversationDetail | null = null;

Page({
  data: {
    large: false,
    id: 0,
    state: 'loading',
    error: '',
    title: '',
    dissolved: false,
    dept: false,
    manager: false,
    owner: false,
    name: '',
    notice: '',
    noticeBy: '',
    editing: '' as '' | 'name' | 'notice',
    draft: '',
    nameMax: GROUP_NAME_MAX,
    noticeMax: NOTICE_MAX,
    members: [] as { staffId: number; name: string; initial: string; tag: string; me: boolean; tappable: boolean }[],
    canLeave: false,
    leaveWhy: '',
    busy: false,
    addOpen: false,
    addError: '',
    memberIds: [] as number[],
  },

  onLoad(q: Record<string, string | undefined>) {
    detail = null;
    this.setData({ large: largeTextOn(), id: Number(q.id) || 0 });
  },

  async onShow() {
    me = await requireMe();
    if (!me) return;
    await this.load();
  },

  async load() {
    try {
      this.show(await call<ImConversationDetail>('GET', `/oa/im/conversations/${this.data.id}`));
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      this.setData({ state: isOffline(e) ? 'offline' : 'error', error: isApiError(e) && e.status === 404 ? '这个群不存在，或者你已经不在里面了' : messageOf(e) });
    }
  },

  show(d: ImConversationDetail) {
    if (!me) return;
    detail = d;
    const meId = me.staff.id;
    const self = { staffId: meId, role: d.myRole };
    const leave = leaveRule(d, meId);
    // 群主、管理员在前，其余按进群的顺序
    const order = (m: ImMember) => (m.role === 'owner' ? 0 : m.role === 'admin' ? 1 : 2);
    const members = [...d.members].sort((a, b) => order(a) - order(b));
    this.setData({
      state: 'ready',
      error: '',
      title: d.title,
      dissolved: d.dissolved,
      dept: !!d.deptKey,
      manager: !d.dissolved && canManageGroup(d.myRole),
      owner: !d.dissolved && d.myRole === 'owner',
      name: d.title,
      notice: d.notice ? d.notice.text : '',
      noticeBy: d.notice ? d.notice.byName : '',
      members: members.map((m) => ({
        staffId: m.staffId,
        name: m.name,
        initial: initialOf(m.name),
        tag: roleTag(m),
        me: m.staffId === meId,
        tappable: memberActions(self, m, d.dissolved).length > 0,
      })),
      memberIds: d.members.map((m) => m.staffId),
      canLeave: leave.canLeave,
      leaveWhy: leave.why,
    });
  },

  /** 发一次群管理：成功换成门店回来的现状；没收到结果重新取一次现状（按结果幂等，看了再决定要不要重做） */
  async run(method: 'POST' | 'PUT', path: string, body: Record<string, unknown>, done: string): Promise<boolean> {
    if (this.data.busy) return false;
    this.setData({ busy: true });
    try {
      this.show(await call<ImConversationDetail>(method, `/oa/im/conversations/${this.data.id}${path}`, body));
      if (done) wx.showToast({ title: done, icon: 'success' });
      return true;
    } catch (e) {
      if (isApiError(e) && e.status === 401) {
        toLogin();
        return false;
      }
      if (isRejected(e)) wx.showModal({ title: '没办成', content: messageOf(e), showCancel: false, confirmText: '知道了' });
      else wx.showModal({ title: '没收到结果', content: '可能已经办好了：下面是重新取回来的群现状，看一下再决定要不要重做。', showCancel: false, confirmText: '知道了' });
      await this.load();
      return false;
    } finally {
      this.setData({ busy: false });
    }
  },

  // ── 群名、群公告 ──

  onEditName() {
    if (this.data.manager) this.setData({ editing: 'name', draft: this.data.name });
  },

  onEditNotice() {
    if (this.data.manager) this.setData({ editing: 'notice', draft: this.data.notice });
  },

  onDraft(e: WechatMiniprogram.Input) {
    this.setData({ draft: e.detail.value });
  },

  onCancelEdit() {
    this.setData({ editing: '' });
  },

  async onSaveEdit() {
    const v = this.data.draft.trim();
    if (this.data.editing === 'name') {
      if (!v) {
        wx.showToast({ title: '请填写群名', icon: 'none' });
        return;
      }
      if (await this.run('PUT', '/name', { name: v }, '群名改好了')) this.setData({ editing: '' });
    } else if (this.data.editing === 'notice') {
      if (await this.run('PUT', '/notice', { notice: v }, v ? '公告发好了' : '公告清掉了')) this.setData({ editing: '' });
    }
  },

  // ── 成员 ──

  onMember(e: WechatMiniprogram.TouchEvent) {
    if (!me || !detail) return;
    const target = detail.members.find((m) => m.staffId === Number(e.currentTarget.dataset.id));
    if (!target) return;
    const items: MemberAction[] = memberActions({ staffId: me.staff.id, role: detail.myRole }, target, detail.dissolved);
    if (!items.length) return;
    wx.showActionSheet({
      itemList: items,
      success: (r) => this.act(items[r.tapIndex]!, target),
    });
  },

  async act(what: MemberAction, t: ImMember) {
    if (what === '发消息') {
      try {
        const r = await call<{ id: number }>('POST', '/oa/im/direct', { staffId: t.staffId });
        wx.navigateTo({ url: `/pages/chat/index?id=${r.id}` });
      } catch (e) {
        wx.showToast({ title: messageOf(e), icon: 'none' });
      }
      return;
    }
    if (what === '设为管理员' || what === '取消管理员') {
      await this.run('PUT', `/members/${t.staffId}/role`, { role: what === '设为管理员' ? 'admin' : 'member' }, what === '设为管理员' ? '已设为管理员' : '已取消管理员');
      return;
    }
    const ask =
      what === '转让群主'
        ? { title: `把群主转给${t.name}？`, content: '转让以后你变成普通成员，设管理员、解散都要找新群主。', ok: '转让' }
        : { title: `把${t.name}移出群聊？`, content: '移出以后收不到这个群的消息；要回来得再拉进来。', ok: '移出' };
    wx.showModal({
      title: ask.title,
      content: ask.content,
      confirmText: ask.ok,
      cancelText: '先不',
      success: (r) => {
        if (!r.confirm) return;
        if (what === '转让群主') this.run('POST', '/transfer', { staffId: t.staffId }, '群主转好了');
        else this.run('POST', `/members/${t.staffId}/remove`, {}, '已移出');
      },
    });
  },

  onAdd() {
    if (this.data.manager) this.setData({ addOpen: true, addError: '' });
  },

  onCloseAdd() {
    this.setData({ addOpen: false });
  },

  async onAddConfirm(e: WechatMiniprogram.CustomEvent<{ ids: number[] }>) {
    const ok = await this.run('POST', '/members', { staffIds: e.detail.ids }, '已拉进群');
    if (ok) this.setData({ addOpen: false });
  },

  // ── 退出、解散 ──

  onLeave() {
    wx.showModal({
      title: '退出这个群？',
      content: '退了以后收不到这个群的消息；要回来得请群主或管理员再拉你。',
      confirmText: '退出',
      cancelText: '先不退',
      success: async (r) => {
        if (!r.confirm || this.data.busy) return;
        this.setData({ busy: true });
        try {
          await call('POST', `/oa/im/conversations/${this.data.id}/leave`, {});
          wx.showToast({ title: '已退出', icon: 'success' });
          // 群设置、聊天两页一起退回去
          wx.navigateBack({ delta: 2, fail: () => wx.switchTab({ url: '/pages/messages/index' }) });
        } catch (err) {
          if (isApiError(err) && err.status === 401) return toLogin();
          wx.showToast({ title: messageOf(err), icon: 'none' });
          await this.load();
        } finally {
          this.setData({ busy: false });
        }
      },
    });
  },

  onDissolve() {
    wx.showModal({
      title: '解散这个群？',
      content: '解散以后谁都不能再发消息，以前的消息还能看。解散了不能恢复。',
      confirmText: '解散',
      cancelText: '先不',
      success: (r) => {
        if (r.confirm) this.run('POST', '/dissolve', {}, '群已解散');
      },
    });
  },

  noop() {},

  onRetry() {
    this.setData({ state: 'loading' });
    this.load();
  },
});
