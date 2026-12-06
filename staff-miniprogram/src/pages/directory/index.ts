// 通讯录（docs/STAFF_MP.md 第 2.4 节）：GET /api/oa/directory；搜姓名、工号、手机号；点有手机号的人直接拨。
// 1.14.0（店主 2026-12-06）：按组织架构一层一层看——公司 → 板块（汤崎·汤泉生活、新生乐园、池里商业、PAJAMA酒吧）→ 部门……
// 每一层是一页（?key=部门），点下级部门进下一页，左上角返回回到上一层；上面一行是路径，点哪一级回到哪一级。搜索时不分层。

import type { Directory } from '../../../../src/shared/oa-directory';
import { call, isApiError, isOffline, messageOf } from '../../utils/api';
import type { DeptGroup, LevelView } from '../../utils/directory';
import { directoryGroups, directoryLevel } from '../../utils/directory';
import { loadDirectory } from '../../utils/directory-store';
import { requireMe, toLogin } from '../../utils/guard';
import { largeTextOn } from '../../utils/prefs';
import { avatarNow, loadAvatars } from '../../utils/avatar';

/** 上次取到的通讯录与它是谁看的（手机号按看的人打码：换了人登录不能用上一位的） */
let dir: Directory | null = null;
let dirOwner = 0;

Page({
  data: {
    large: false,
    state: 'loading',
    error: '',
    q: '',
    groups: [] as DeptGroup[],
    total: 0,
    /** 这一页看的那一层（?key=部门；没带的是最上面） */
    key: '',
    level: null as LevelView | null,
    /** 1.17.0：头像（门店系统的地址 → 短时地址） */
    avatars: {} as Record<string, string>,
    title: '通讯录',
  },

  onLoad(q: Record<string, string | undefined>) {
    this.setData({ key: q.key ? decodeURIComponent(q.key) : '' });
  },

  async onShow() {
    this.setData({ large: largeTextOn() });
    const me = await requireMe();
    if (!me) return;
    if (dirOwner !== me.staff.id) {
      dir = null;
      dirOwner = me.staff.id;
    }
    // 先画上次的（同一个人的），每次进来都重新取
    if (dir) this.render();
    this.load();
  },

  async load() {
    const owner = dirOwner;
    try {
      const next = await loadDirectory(owner);
      if (owner !== dirOwner) return;
      dir = next;
      this.render();
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      // 有上次的就照旧显示
      if (dir) return;
      this.setData({ state: isOffline(e) ? 'offline' : 'error', error: messageOf(e) });
    }
  },

  render() {
    if (!dir) return;
    if (this.data.q.trim()) {
      // 搜索：不分层，按部门分组、组名写上级路径
      const groups = directoryGroups(dir, this.data.q, true);
      const total = groups.reduce((n, g) => n + g.people.length, 0);
      this.setData({ groups, total, state: total ? 'ready' : 'empty', error: '' });
      this.loadFaces(groups.reduce((a, g) => a.concat(g.people.map((p) => p.avatarUrl)), [] as string[]));
      return;
    }
    const level = directoryLevel(dir, this.data.key || null);
    const empty = !level.subs.length && !level.people.length;
    this.setData({ level, groups: [], total: 0, title: level.title, state: empty ? 'empty' : 'ready', error: '' });
    this.loadFaces(level.people.map((p) => p.avatarUrl));
  },

  /** 点下级部门：进下一层（新开一页，返回就回到这一层） */
  onDept(e: WechatMiniprogram.TouchEvent) {
    const key = String(e.currentTarget.dataset.key);
    wx.navigateTo({ url: `/pages/directory/index?key=${encodeURIComponent(key)}` });
  },

  /** 点路径上的某一级：退回到那一层（在页面栈里往回退） */
  onCrumb(e: WechatMiniprogram.TouchEvent) {
    const i = Number(e.currentTarget.dataset.index);
    const crumbs = this.data.level ? this.data.level.crumbs : [];
    const back = crumbs.length - 1 - i;
    if (back <= 0) return;
    const pages = getCurrentPages();
    // 前面几页都是通讯录的上一层才往回退；直接带 key 打开的（没有上一层的页）就换成那一层
    const route = 'pages/directory/index';
    const ok = pages.length > back && pages.slice(pages.length - 1 - back, pages.length - 1).every((p) => p.route === route);
    if (ok) wx.navigateBack({ delta: back });
    else wx.redirectTo({ url: i === 0 ? '/pages/directory/index' : `/pages/directory/index?key=${encodeURIComponent(crumbs[i]!.key)}` });
  },

  onSearch(e: WechatMiniprogram.Input) {
    this.setData({ q: e.detail.value });
    this.render();
  },

  onClear() {
    this.setData({ q: '' });
    this.render();
  },

  onRetry() {
    this.setData({ state: 'loading' });
    this.load();
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },

  /** 点一位同事：进员工资料页（1.15.0），在那里发消息、打电话 */
  onCall(e: WechatMiniprogram.TouchEvent) {
    wx.navigateTo({ url: `/pages/colleague/index?id=${Number(e.currentTarget.dataset.id)}` });
  },

  /** 部门群（1.7.0）：有就进，没有、又能建的建一个再进 */
  async onDeptChat(e: WechatMiniprogram.TouchEvent) {
    try {
      const r = await call<{ id: number }>('POST', '/oa/im/dept-groups', { deptKey: String(e.currentTarget.dataset.key) });
      wx.navigateTo({ url: `/pages/chat/index?id=${r.id}` });
    } catch (err) {
      wx.showToast({ title: messageOf(err), icon: 'none' });
    }
  },

  /** 头像：换好的先放上，没换的换完一个放一个 */
  loadFaces(urls: string[]) {
    const ready: Record<string, string> = {};
    for (const u of urls) if (u && avatarNow(u)) ready[u] = avatarNow(u);
    if (Object.keys(ready).length) this.setData({ avatars: { ...this.data.avatars, ...ready } });
    loadAvatars(urls, (url, link) => this.setData({ avatars: { ...this.data.avatars, [url]: link } }));
  },
});
