// 首页的会员端提醒（RQ-014）与换绑同时（小程序线测试 29aa0cc 的 P1）：用页面真实的代码（Page 的选项）与真实的提醒、网关模块，wx 换成假的。
//   · 换绑以前发出去、换绑以后才回来的旧回答（版本号比别的页面已经见过的旧）：丢掉，不放进弹窗；
//   · 弹着的是换绑以前那位会员的：回到首页时先关上、重新问，换成那位会员的；
//   · 点「知道了」：记已读带着看到这些提醒时的版本号；
//   · 离开首页再回来：回来以后弹的都是回来以后才问到的（280b08a 的 P1）；不在首页时不问、不弹（Codex 审查 83e74b3 的 P2）。
import { afterEach, describe, expect, it, vi } from 'vitest';

type Opts = Record<string, unknown> & { data: Record<string, unknown> };
type Reply = { status: number; data: unknown };
interface HomePage {
  data: Record<string, unknown>;
  onLoad(): void;
  loadNotices(): Promise<void>;
  onShow(): void;
  onHide(): void;
  onNoticeOk(): void;
}

/** 可以晚一点再回答的请求 */
function later() {
  let resolve: (r: Reply) => void = () => undefined;
  const promise = new Promise<Reply>((r) => (resolve = r));
  return { promise, resolve };
}

async function loadPage(routes: Record<string, (data: unknown) => Reply | Promise<Reply>>) {
  let options: Opts | null = null;
  vi.stubGlobal('Page', (o: Opts) => (options = o));
  const storage: Record<string, unknown> = {};
  const sent: { path: string; data: unknown }[] = [];
  vi.stubGlobal('wx', {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release', version: '1.0.0', appId: 'wx0' } }),
    getStorageSync: (k: string) => (k in storage ? storage[k] : ''),
    setStorageSync: (k: string, v: unknown) => {
      storage[k] = JSON.parse(JSON.stringify(v));
    },
    removeStorageSync: (k: string) => {
      delete storage[k];
    },
    login: (o: { success: (r: { code: string }) => void }) => o.success({ code: 'wxcode' }),
    request: (o: { url: string; data: unknown; success: (r: unknown) => void; fail: (e: unknown) => void }) => {
      const path = o.url.replace(/^https?:\/\/[^/]+/, '');
      if (path !== '/v1/login') sent.push({ path, data: o.data });
      const reply =
        path === '/v1/login'
          ? Promise.resolve({ status: 200, data: { token: 'v1.t', expiresAt: new Date(Date.now() + 7 * 86400e3).toISOString() } })
          : routes[path]
            ? Promise.resolve(routes[path]!(o.data))
            : Promise.resolve(null);
      reply.then((r) => setTimeout(() => (!r ? o.fail({ errMsg: 'request:fail' }) : o.success({ statusCode: r.status, data: r.data, header: {} })), 0));
    },
    navigateTo: () => undefined,
  });
  vi.resetModules();
  await import('../src/pages/home/index');
  const api = await import('../src/utils/api');
  const o = options as unknown as Opts;
  const page: Record<string, unknown> & { data: Record<string, unknown> } = { ...o, data: { ...o.data } };
  page.setData = (d: Record<string, unknown>) => Object.assign(page.data, d);
  for (const k of Object.keys(o)) if (typeof o[k] === 'function') page[k] = (o[k] as (...a: unknown[]) => unknown).bind(page);
  // 页面加载（与微信一样先 onLoad：登记看绑定状态的变化、取门店信息）
  (page as unknown as HomePage).onLoad();
  return { page: page as unknown as HomePage, sent, api };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const notice = (id: number) => ({ id, kind: 'coupon_issued', title: `收到券 ${id}`, body: `正文 ${id}` });
const ids = (page: { data: Record<string, unknown> }) => (page.data.notices as { id: number }[]).map((n) => n.id);

/** 按调用的先后给回答：每次调用取下一个（可以是晚一点才回答的） */
function queue(...replies: (Reply | Promise<Reply>)[]) {
  let i = 0;
  return () => replies[Math.min(i++, replies.length - 1)]!;
}

describe('首页的会员端提醒与换绑同时', () => {
  it('旧会员的提醒先弹出来、更新的绑定状态晚一点才到：马上关上、重新问（小程序线测试 50ee567 的 P1 余项）', async () => {
    const firstNotices = later();
    const lateMe = later();
    const { page, api } = await loadPage({
      '/v1/me': queue({ status: 200, data: { bound: true, bindVersion: 1, member: null } }, lateMe.promise),
      '/v1/notices': queue(firstNotices.promise, { status: 403, data: { error: { code: 'MP_NOT_BOUND', message: '请先绑定会员' } } }),
    });
    await api.member('GET', '/v1/me');
    expect(api.latestBindVersion()).toBe(1);
    // 首页开始问会员 A 的提醒（回答晚一点）
    const asking = page.loadNotices();
    // 前台解绑；顾客进「我的」，「我的」的回答也晚一点；顾客先回到首页
    const meAsking = api.member('GET', '/v1/me');
    // A 的提醒先回来：这时还没见过更新的绑定状态，弹出来
    firstNotices.resolve({ status: 200, data: { notices: [notice(1)], bindVersion: 1 } });
    await asking;
    expect(page.data.noticeOpen).toBe(true);
    expect(ids(page)).toEqual([1]);
    // 「我的」晚到的回答（版本号 2，已经解绑）：首页马上关上、重新问；重新问是没绑定
    lateMe.resolve({ status: 200, data: { bound: false, bindVersion: 2, member: null } });
    await meAsking;
    expect(page.data.noticeOpen).toBe(false);
    await vi.waitFor(() => expect(ids(page)).toEqual([]));
    expect(page.data.noticeOpen).toBe(false);
  });

  it('换绑以前发出去、换绑以后才回来的旧回答：丢掉，不放进弹窗', async () => {
    const pending = later();
    const { page, api } = await loadPage({
      '/v1/notices': () => pending.promise,
      '/v1/me': () => ({ status: 200, data: { bound: true, bindVersion: 5, member: null } }),
      '/v1/notices/read': (data) => ({ status: 200, data: { read: (data as { ids: number[] }).ids } }),
    });
    const asking = page.loadNotices();
    // 问还没回来：在「我的」里解绑、换绑到另一位会员（「我的」看到的版本号是 5）
    await api.member('GET', '/v1/me');
    expect(api.latestBindVersion()).toBe(5);
    // 旧回答（版本号 3，换绑以前那位会员的）这时才到
    pending.resolve({ status: 200, data: { notices: [notice(1)], bindVersion: 3 } });
    await asking;
    expect(page.data.noticeOpen).toBe(false);
    expect(ids(page)).toEqual([]);
  });

  it('弹着的是换绑以前那位会员的：回到首页先关上、重新问，换成那位会员的；「知道了」带看到它们时的版本号', async () => {
    let version = 3;
    const { page, sent, api } = await loadPage({
      '/v1/notices': () => ({ status: 200, data: { notices: version === 3 ? [notice(1)] : [notice(2)], bindVersion: version } }),
      '/v1/me': () => ({ status: 200, data: { bound: true, bindVersion: version, member: null } }),
      '/v1/notices/read': (data) => ({ status: 200, data: { read: (data as { ids: number[] }).ids } }),
    });
    await page.loadNotices();
    expect(page.data.noticeOpen).toBe(true);
    expect(ids(page)).toEqual([1]);
    // 换绑（「我的」看到新的版本号 5），回到首页
    version = 5;
    await api.member('GET', '/v1/me');
    page.onShow();
    // 先关上：旧会员的提醒不再显示
    expect(page.data.noticeOpen).toBe(false);
    await vi.waitFor(() => expect(ids(page)).toEqual([2]));
    expect(page.data.noticeOpen).toBe(true);
    page.onNoticeOk();
    await vi.waitFor(() => expect(sent.some((x) => x.path === '/v1/notices/read')).toBe(true));
    expect(sent.filter((x) => x.path === '/v1/notices/read').map((x) => x.data)).toEqual([{ ids: [2], bindVersion: 5 }]);
  });
});

describe('离开首页再回来（小程序线测试 280b08a 的 P1）：回来以后弹的都是回来以后才问到的', () => {
  const unbound: Reply = { status: 403, data: { error: { code: 'MP_NOT_BOUND', message: '请先绑定会员' } } };
  const meReply = (bindVersion: number, bound = true): Reply => ({ status: 200, data: { bound, bindVersion, member: null } });

  for (const order of ['旧提醒先到', '新的绑定状态先到'] as const) {
    it(`去「我的」期间解绑了，离开之前发出去的旧提醒（${order}）：作废、不弹；回来重新问，没绑定就不弹`, async () => {
      const oldNotices = later();
      const lateMe = later();
      const { page, api } = await loadPage({
        '/v1/me': queue(meReply(1), lateMe.promise),
        '/v1/notices': queue(oldNotices.promise, unbound),
      });
      await api.member('GET', '/v1/me');
      const asking = page.loadNotices();
      // 离开首页去「我的」（前台这时解绑了）；「我的」的回答晚一点；顾客回到首页
      page.onHide();
      const meAsking = api.member('GET', '/v1/me');
      page.onShow();
      if (order === '新的绑定状态先到') {
        lateMe.resolve(meReply(2, false));
        await meAsking;
      }
      oldNotices.resolve({ status: 200, data: { notices: [notice(1)], bindVersion: 1 } });
      await asking;
      // 旧会员的提醒一刻也不弹
      expect(page.data.noticeOpen).toBe(false);
      expect(ids(page)).toEqual([]);
      if (order === '旧提醒先到') {
        lateMe.resolve(meReply(2, false));
        await meAsking;
      }
      await vi.waitFor(() => expect(page.data.noticeOpen).toBe(false));
      expect(ids(page)).toEqual([]);
    });
  }

  it('「我的」的绑定状态没取到（断网），也没解绑：回来重新问到的照常弹', async () => {
    const oldNotices = later();
    const { page, api } = await loadPage({
      '/v1/me': queue(meReply(1), { status: 503, data: { error: { code: 'STORE_OFFLINE', message: '门店系统连接中' } } }),
      '/v1/notices': queue(oldNotices.promise, { status: 200, data: { notices: [notice(1)], bindVersion: 1 } }),
    });
    await api.member('GET', '/v1/me');
    const asking = page.loadNotices();
    page.onHide();
    await expect(api.member('GET', '/v1/me')).rejects.toMatchObject({ code: 'STORE_OFFLINE' });
    page.onShow();
    oldNotices.resolve({ status: 200, data: { notices: [notice(1)], bindVersion: 1 } });
    await asking;
    await vi.waitFor(() => expect(page.data.noticeOpen).toBe(true));
    expect(ids(page)).toEqual([1]);
  });

  for (const change of ['解绑', '换绑'] as const) {
    it(`问还没回来时离开、回来、又离开，之后${change}（Codex 审查 83e74b3 的 P2）：不在首页时不问、不弹；30 秒内回到首页也重新问`, async () => {
      const first = later();
      // 门店系统那边这个微信此刻绑的是谁（前台解绑、换绑时改）
      let bound: 'A' | 'B' | null = 'A';
      let calls = 0;
      const { page, sent } = await loadPage({
        '/v1/notices': () => {
          calls += 1;
          if (calls === 1) return first.promise;
          if (bound === null) return unbound;
          return { status: 200, data: { notices: [notice(bound === 'A' ? 1 : 2)], bindVersion: bound === 'A' ? 1 : 2 } };
        },
      });
      const asked = () => sent.filter((x) => x.path === '/v1/notices').length;
      const busy = () => (page as unknown as { noticeBusy: boolean }).noticeBusy;
      const asking = page.loadNotices();
      // 问还没回来：离开首页、回来（约好再问）、又离开
      page.onHide();
      page.onShow();
      page.onHide();
      first.resolve({ status: 200, data: { notices: [notice(1)], bindVersion: 1 } });
      await asking;
      // 不在首页：不再问，也不弹
      await new Promise((r) => setTimeout(r, 30));
      expect(asked()).toBe(1);
      expect(page.data.noticeOpen).toBe(false);
      expect(ids(page)).toEqual([]);
      // 前台这时解绑（或换绑到会员 B），小程序别的页面都还不知道；顾客 30 秒内回到首页：重新问
      bound = change === '解绑' ? null : 'B';
      page.onShow();
      await vi.waitFor(() => expect(asked()).toBe(2));
      await vi.waitFor(() => expect(busy()).toBe(false));
      if (change === '解绑') {
        expect(page.data.noticeOpen).toBe(false);
        expect(ids(page)).toEqual([]);
      } else {
        expect(page.data.noticeOpen).toBe(true);
        expect(ids(page)).toEqual([2]);
      }
    });
  }

  it('没换绑：弹着的离开时收起来，回来重新问到照旧弹；换绑了：回来弹的是新会员的', async () => {
    let version = 1;
    const { page, api } = await loadPage({
      '/v1/me': () => meReply(version),
      '/v1/notices': () => ({ status: 200, data: { notices: version === 1 ? [notice(1)] : [notice(2)], bindVersion: version } }),
    });
    await page.loadNotices();
    expect(ids(page)).toEqual([1]);
    page.onHide();
    expect(page.data.noticeOpen).toBe(false);
    page.onShow();
    await vi.waitFor(() => expect(page.data.noticeOpen).toBe(true));
    expect(ids(page)).toEqual([1]);
    // 离开期间换绑到另一位会员（版本号 3）
    page.onHide();
    version = 3;
    await api.member('GET', '/v1/me');
    page.onShow();
    await vi.waitFor(() => expect(ids(page)).toEqual([2]));
    expect(page.data.noticeOpen).toBe(true);
  });
});

describe('首页悬浮预订舱与跨店隔离保护', () => {
  const STORES = [
    { code: 'baoan', name: '宝安店', isHome: true, hours: '24 小时营业', address: '深圳宝安', phone: '0755-1234', latitude: 22.5, longitude: 113.8, notice: '', imageId: null },
    { code: 'futian', name: '福田店', isHome: false, hours: '24 小时营业', address: '深圳福田', phone: '0755-5678', latitude: 22.5, longitude: 114.0, notice: '', imageId: null },
  ];

  it('在主营门店按分段跳转技师/派对房预约；切换到非主营门店时点预约会切回主营门店而不越店预约', async () => {
    const navigated: string[] = [];
    const { page } = await loadPage({
      '/v1/home': () => ({ status: 200, data: { stores: STORES, banners: [] } }),
    });
    (globalThis as unknown as { wx: { navigateTo: (o: { url: string }) => void } }).wx.navigateTo = (o) => navigated.push(o.url);
    const hp = page as unknown as HomePage & {
      load(): Promise<void>;
      onBookTab(e: { currentTarget: { dataset: { tab: string } } }): void;
      onBookAction(): void;
      onToggleStore(): void;
    };
    await hp.load();
    expect((hp.data.store as { code: string }).code).toBe('baoan');
    expect(hp.data.bookTab).toBe('technician');

    hp.onBookAction();
    expect(navigated).toEqual(['/pages/booking/index?kind=technician']);

    hp.onBookTab({ currentTarget: { dataset: { tab: 'space' } } });
    expect(hp.data.bookTab).toBe('space');
    hp.onBookAction();
    expect(navigated).toEqual(['/pages/booking/index?kind=technician', '/pages/booking/index?kind=space']);

    // 切到福田店（isHome: false）：再次触发预约动作时，先安全切回主营宝安店而不直接跳预约页
    hp.onToggleStore();
    expect((hp.data.store as { code: string }).code).toBe('futian');
    hp.onBookAction();
    expect((hp.data.store as { code: string }).code).toBe('baoan');
    expect(navigated).toHaveLength(2);
  });

  it('已绑定会员展示真实资产条、在店提示条跳转行程中心、当季精选加载真实价目、悬浮管家直达客服', async () => {
    const navigated: string[] = [];
    const switched: string[] = [];
    const { page } = await loadPage({
      '/v1/home': () => ({ status: 200, data: { stores: STORES, banners: [] } }),
      '/v1/me': () => ({
        status: 200,
        data: {
          bound: true,
          bindVersion: 3,
          member: {
            memberNo: 'BA001',
            name: '林先生',
            frozen: false,
            merged: false,
            principalBalance: 200000,
            bonusBalance: 50000,
            deductionRule: '先本金后赠金',
            availableCoupons: 4,
            rechargeOpen: true,
            couponCenterOpen: true,
            inviteOpen: true,
            foodOpen: true,
            bookingOpen: true,
            grade: {
              label: 'L2 观澜 · 享',
              grade: 2,
              gradeName: '观澜',
              tier: 1,
              tierName: '享',
              cycleEnd: '2027-12-01',
              daysLeft: 300,
              inGrace: false,
              cycleSpendCents: 100000,
              targets: { enjoy: 300000, honor: 600000 },
              next: null,
              ladder: ['青溪', '云润', '观澜', '望岳', '山海', '归墟'],
            },
          },
        },
      }),
      '/v1/bookings/live': () => ({
        status: 200,
        data: { refreshSeconds: 30, technicians: [
          { id: 1, status: 'busy', freeInMinutes: null, skillTags: [] },
          { id: 2, status: 'busy', freeInMinutes: 20, skillTags: ['推拿'] },
        ] },
      }),
      '/v1/food/bill': () => ({
        status: 200,
        data: { open: true, notice: null, tagCode: 'A088', checkedInAt: '2026-12-28T05:00:00.000Z', lines: [], total: 69900 },
      }),
      '/v1/prices': () => ({
        status: 200,
        data: {
          tickets: [{ name: '12H纯浴票', price12h: 49900, price24h: 99800, note: '' }],
          items: [{ id: 11, name: '舒缓精油SPA', category: 'SPA', durationMinutes: 90, gender: null, prices: [{ tier: 'standard', price: 69800 }], intro: '', imageId: null }],
        },
      }),
    });
    const wxMock = (globalThis as unknown as { wx: { navigateTo: (o: { url: string }) => void; switchTab: (o: { url: string }) => void } }).wx;
    wxMock.navigateTo = (o) => navigated.push(o.url);
    wxMock.switchTab = (o) => switched.push(o.url);

    const hp = page as unknown as HomePage & {
      load(): Promise<void>;
      onTrip(): void;
      onToggleStore(): void;
      onMemberLevel(): void;
      onPrices(): void;
      onGuide(): void;
      onSupport(): void;
      onInviteClaim(): void;
      onCompareTiers(): void;
      onPickFeatured(e: { currentTarget: { dataset: { tab: string; itemid: string } } }): void;
    };
    await hp.load();
    await vi.waitFor(() => expect(hp.data.memberBound).toBe(true));
    await vi.waitFor(() => expect(hp.data.inStoreOpen).toBe(true));
    await vi.waitFor(() => expect((hp.data.featuredPicks as unknown[]).length).toBe(2));

    expect((hp.data.homeCard as { total: string; coupons: number }).total).toBe('¥2,500.00');
    expect((hp.data.homeCard as { coupons: number }).coupons).toBe(4);
    expect(hp.data.inStoreTag).toBe('A088');
    expect(hp.data.inStoreTotal).toBe('¥699.00');
    await vi.waitFor(() => expect(hp.data.liveSummary).toBe('公示技师 2 位忙碌 · 最快约 20 分钟后结束服务'));

    hp.onTrip();
    hp.onMemberLevel();
    hp.onPrices();
    hp.onGuide();
    hp.onSupport();
    hp.onInviteClaim();
    hp.onCompareTiers();
    hp.onPickFeatured({ currentTarget: { dataset: { tab: 'cat:SPA', itemid: '11' } } });

    expect(switched).toEqual(['/pages/trip/index', '/pages/member-level/index']);
    expect(navigated).toEqual([
      '/pages/prices/index',
      '/pages/guide/index',
      '/pages/support/index',
      '/pages/invite-claim/index',
      '/pages/tier-compare/index',
      '/pages/booking/index?kind=technician&itemId=11',
    ]);
    hp.onToggleStore();
    expect(hp.data.liveSummary).toBe('');
    hp.onHide();
  });

  it('快捷切换营业日与预计到店时段/人数后，主 CTA 携带真实参数跳转预约页；默认展示 3 帧冬日汤泉主题光影轮播', async () => {
    const navigated: string[] = [];
    const { page } = await loadPage({
      '/v1/home': () => ({ status: 200, data: { stores: STORES, banners: [] } }),
    });
    (globalThis as unknown as { wx: { navigateTo: (o: { url: string }) => void } }).wx.navigateTo = (o) => navigated.push(o.url);
    const hp = page as unknown as HomePage & {
      load(): Promise<void>;
      onCycleDate(): void;
      onCycleTime(): void;
      onBookAction(): void;
      onDotTap(e: { currentTarget: { dataset: { index: number } } }): void;
      onPerkStripTap(): void;
    };
    await hp.load();
    const slides = hp.data.heroSlides as { title: string }[];
    expect(slides.map((s) => s.title)).toEqual(['冬日汤泉 · 24h 栖居', '东方疗愈 · 颂钵归心', '深夜食肆 · 臻选自助']);

    hp.onDotTap({ currentTarget: { dataset: { index: 2 } } });
    expect(hp.data.current).toBe(2);

    hp.onCycleDate();
    hp.onCycleTime();
    expect(hp.data.bookDateLabel).toBe('明天');
    expect(hp.data.bookTimeValue).toBe('21:00');
    hp.onBookAction();
    expect(navigated[0]).toMatch(/^\/pages\/booking\/index\?kind=technician&date=\d{4}-\d{2}-\d{2}&time=21%3A00&guests=2$/);

    // 游客态点击权益前置丝带跳转好友体验码兑换页
    hp.onPerkStripTap();
    expect(navigated[1]).toBe('/pages/invite-claim/index');
  });
});
