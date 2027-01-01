// 员工资料（员工小程序 1.15.0，店主 2026-12-06 确认的「聊天与个人资料」预览）：消息页搜同事、通讯录、聊天里点头像进来。
// 部门、岗位、职务、工号、入职日期和手机号按通讯录的可见范围显示。「发消息」进和他的单聊（没聊过的新开），
// 「打电话」先确认再拨，打码的提示找主管或人事。数据就是通讯录那一份（GET /api/oa/directory），不另开接口。

import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import type { ColleagueView } from '../../utils/directory';
import { colleagueView } from '../../utils/directory';
import { cachedDirectory, loadDirectory } from '../../utils/directory-store';
import { requireMe, toLogin } from '../../utils/guard';
import { largeTextOn } from '../../utils/prefs';
import { avatarLink, avatarNow } from '../../utils/avatar';

let staffId = 0;
let selfId = 0;

Page({
  data: {
    large: false,
    state: 'loading' as 'loading' | 'ready' | 'gone' | 'error' | 'offline',
    error: '',
    view: null as ColleagueView | null,
    self: false,
    starting: false,
    avatar: '',
  },

  onLoad(q: Record<string, string | undefined>) {
    staffId = Number(q.id) || 0;
    this.setData({ large: largeTextOn() });
  },

  async onShow() {
    const me = await requireMe();
    if (!me) return;
    selfId = me.staff.id;
    const cached = cachedDirectory(selfId);
    if (cached) this.render(cached, 'cached');
    try {
      this.render(await loadDirectory(selfId), 'fresh');
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      if (!cached) this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
    }
  },

  render(dir: Parameters<typeof colleagueView>[0], source: 'fresh' | 'cached') {
    const view = colleagueView(dir, staffId, source);
    this.setData({ view, self: staffId === selfId, state: view ? 'ready' : 'gone', avatar: view ? avatarNow(view.avatarUrl) : '' });
    if (view && view.avatarUrl && !this.data.avatar) avatarLink(view.avatarUrl).then((link) => this.data.view === view && this.setData({ avatar: link }));
  },

  async onMessage() {
    if (!this.data.view || this.data.starting) return;
    this.setData({ starting: true });
    try {
      const r = await call<{ id: number }>('POST', '/oa/im/direct', { staffId });
      wx.navigateTo({ url: `/pages/chat/index?id=${r.id}` });
    } catch (e) {
      wx.showToast({ title: messageOf(e), icon: 'none' });
    } finally {
      this.setData({ starting: false });
    }
  },

  onCall() {
    const v = this.data.view;
    if (!v) return;
    if (!v.callable) {
      wx.showModal({ title: v.name, content: v.phone ? '你看不到这位同事的手机号，有事可以找他的主管或人事。' : '这位同事还没有留手机号。', showCancel: false, confirmText: '知道了' });
      return;
    }
    wx.makePhoneCall({ phoneNumber: v.phone, fail: () => undefined });
  },

  onProfile() {
    wx.navigateTo({ url: '/pages/profile/index' });
  },

  onRetry() {
    this.setData({ state: 'loading' });
    this.onShow();
  },
});
