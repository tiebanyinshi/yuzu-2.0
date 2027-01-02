// v0.6.1 四 Tab 架构与二期诚实引导回归测试：
// 覆盖行程中心（在店手牌 + 预约三态筛选 + 二期诚实引导）、会籍中心（onShow 消费跨页等级）、会员码双页签、价目表快捷预约与券包亲友转赠诚实入口。
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MpPrices } from '../../src/shared/mp';
import { buildFeaturedPicks, rowsOf } from '../src/utils/prices';

type Opts = Record<string, unknown> & { data: Record<string, unknown> };
type Reply = { status: number; data: unknown };

async function mountPage(
  modulePath: string,
  routes: Record<string, Reply | ((body: unknown) => Reply)>,
  extraGlobalData: Record<string, unknown> = {},
) {
  let options: Opts | null = null;
  vi.stubGlobal('Page', (o: Opts) => (options = o));
  const globalData = { pricesTab: null, memberLevelGrade: null, memberLevelPreview: false, ...extraGlobalData };
  vi.stubGlobal('getApp', () => ({ globalData }));
  const storage: Record<string, unknown> = {};
  const navs: string[] = [];
  const switched: string[] = [];
  const calls: string[] = [];
  const toasts: string[] = [];

  vi.stubGlobal('wx', {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release', version: '0.6.1', appId: 'wx0' } }),
    getWindowInfo: () => ({ windowWidth: 375, pixelRatio: 2 }),
    getStorageSync: (k: string) => (k in storage ? storage[k] : ''),
    setStorageSync: (k: string, v: unknown) => {
      storage[k] = JSON.parse(JSON.stringify(v));
    },
    removeStorageSync: (k: string) => {
      delete storage[k];
    },
    login: (o: { success: (r: { code: string }) => void }) => o.success({ code: 'wxcode' }),
    request: (o: { url: string; method?: string; data: unknown; success: (r: unknown) => void; fail: (e: unknown) => void }) => {
      const path = o.url.replace(/^https?:\/\/[^/]+/, '');
      const route =
        path === '/v1/login'
          ? { status: 200, data: { token: 'v1.t', expiresAt: new Date(Date.now() + 7 * 86400000).toISOString() } }
          : routes[path];
      const r = typeof route === 'function' ? route(o.data) : route;
      setTimeout(() => (!r ? o.fail({ errMsg: 'request:fail' }) : o.success({ statusCode: r.status, data: r.data, header: {} })), 0);
    },
    navigateTo: (o: { url: string }) => navs.push(o.url),
    switchTab: (o: { url: string }) => switched.push(o.url),
    makePhoneCall: (o: { phoneNumber: string }) => {
      calls.push(o.phoneNumber);
      return Promise.resolve();
    },
    setNavigationBarTitle: () => undefined,
    setKeepScreenOn: () => Promise.resolve(),
    getScreenBrightness: () => undefined,
    setScreenBrightness: () => Promise.resolve(),
    showToast: (o: { title: string }) => toasts.push(o.title),
    showModal: () => undefined,
    stopPullDownRefresh: () => undefined,
  });

  vi.resetModules();
  await import(modulePath);
  const o = options as unknown as Opts;
  const page: Record<string, unknown> & { data: Record<string, unknown> } = { ...o, data: JSON.parse(JSON.stringify(o.data)) };
  page.setData = (d: Record<string, unknown>, cb?: () => void) => {
    Object.assign(page.data, d);
    if (cb) cb();
  };
  page.createSelectorQuery = () => ({ select: () => ({ fields: () => ({ exec: () => undefined }) }) });
  for (const k of Object.keys(o)) {
    if (typeof o[k] === 'function') page[k] = (o[k] as (...a: unknown[]) => unknown).bind(page);
  }
  return {
    page: page as { data: Record<string, unknown> } & Record<string, (...a: unknown[]) => Promise<void> | void>,
    globalData,
    navs,
    switched,
    calls,
    toasts,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('v0.6.1 行程中心（在店手牌 + 我的预约三态筛选 + 二期诚实入口）', () => {
  it('本人的在店服务、核账与停车登记，预约筛选和前台联系方式', async () => {
    const { page, navs, calls } = await mountPage('../src/pages/trip/index', {
      '/v1/home': {
        status: 200,
        data: { stores: [{ code: 'baoan', name: '宝安店', isHome: true, hours: '24h', address: '深圳', phone: '0755-23988888', latitude: null, longitude: null, notice: '', imageId: null }], banners: [] },
      },
      '/v1/benefits': { status: 200, data: { bindVersion: 2, items: [{ parking: { hours: 3, usedToday: true } }] } },
      '/v1/food/bill': {
        status: 200,
        data: {
          bindVersion: 2,
          sessions: [
            { itemName: '推拿', status: 'serving', endTime: '00:15' },
            { itemName: '足疗', status: 'waiting', endTime: null },
            { itemName: '采耳', status: 'paused', endTime: null },
          ],
          open: true,
          notice: null,
          tagCode: 'B108',
          checkedInAt: '2026-12-28T04:00:00.000Z',
          lines: [{ name: '花胶鸡汤', quantity: 1, amount: 18800, postedAt: '2026-12-28T05:00:00.000Z', status: 'served' }],
          total: 18800,
        },
      },
      '/v1/bookings': {
        status: 200,
        data: {
          open: true,
          notice: null,
          bindVersion: 2,
          bound: true,
          canBook: true,
          bookNotice: null,
          items: [],
          spaces: [],
          durations: [120],
          dates: ['2026-12-28'],
          rules: { maxOpen: 3, cancelLeadMinutes: 120, confirmLeadMinutes: 60, noShowMinutes: 30, minLeadMinutes: 90 },
          bookings: [
            { id: 1, bookingNo: 'BK1', kind: 'technician', status: 'pending', title: '肩颈按摩', startsAt: '2026-12-29T10:00:00.000Z', endsAt: '2026-12-29T11:00:00.000Z', guests: 1, cancelReason: null, cancellable: true },
            { id: 2, bookingNo: 'BK2', kind: 'space', status: 'confirmed', title: '派对房 A', startsAt: '2026-12-29T14:00:00.000Z', endsAt: '2026-12-29T16:00:00.000Z', guests: 6, cancelReason: null, cancellable: true },
            { id: 3, bookingNo: 'BK3', kind: 'technician', status: 'cancelled', title: '足道', startsAt: '2026-12-20T10:00:00.000Z', endsAt: '2026-12-20T11:00:00.000Z', guests: 1, cancelReason: '顾客取消', cancellable: false },
          ],
        },
      },
      '/v1/reminders/options': {
        status: 200,
        data: { enabled: false, templates: { membership: '', grace: '', coupon: '', booking: '' }, existing: [] },
      },
    });

    page.onLoad!();
    await page.load!();
    expect(page.data.billOpen).toBe(true);
    expect(page.data.sessions).toEqual([{ key: 0, label: '推拿 · 预计 00:15 结束' }, { key: 1, label: '足疗 · 等待服务' }, { key: 2, label: '采耳 · 已暂停' }]);
    page.onCheckoutInfo!();
    page.onCoupons!();
    expect(navs).toEqual(['/pages/bill/index', '/pages/coupons/index']);
    expect(page.data.tagCode).toBe('B108');
    expect(page.data.billTotal).toBe('¥188.00');
    expect(page.data.pendingCount).toBe(1);
    expect(page.data.confirmedCount).toBe(1);
    expect(page.data.historyCount).toBe(1);
    expect((page.data.filteredBookings as { id: number }[]).map((r) => r.id)).toEqual([1]);

    page.onFilter!({ currentTarget: { dataset: { filter: 'confirmed' } } });
    expect((page.data.filteredBookings as { id: number }[]).map((r) => r.id)).toEqual([2]);

    page.onFilter!({ currentTarget: { dataset: { filter: 'history' } } });
    expect((page.data.filteredBookings as { id: number }[]).map((r) => r.id)).toEqual([3]);

    page.onFilter!({ currentTarget: { dataset: { filter: 'all' } } });
    expect((page.data.filteredBookings as { id: number }[]).map((r) => r.id)).toEqual([1, 2, 3]);

    // 二期功能诚实引导入口：不造假数据，弹层提示暂未线上开放并提供客服/电话快捷动作
    for (const key of ['bands', 'parking', 'fastout', 'extend']) {
      await page.onPhase2Tap!({ currentTarget: { dataset: { key } } });
      expect(page.data.parkingInfo).toBe(key === 'parking' ? '最多免 3 小时 · 本营业日已登记' : '');
      expect(page.data.phase2Open).toBe(true);
      expect(String(page.data.phase2Desc)).toContain('暂未线上开放');
    }
    page.onCallStore!();
    expect(calls).toEqual(['0755-23988888']);
    page.onSupport!();
    expect(page.data.phase2Open).toBe(false);
    expect(navs).toContain('/pages/support/index');
    page.onHide!();
    expect(page.data.sessions).toEqual([]);
    expect(page.data.parkingInfo).toBe('');
  });

  it('手牌与预约绑定版本不符时只再查一次，不显示错误会员的服务或金额', async () => {
    const bill = vi.fn(() => ({ status: 200, data: { open: true, bindVersion: 1, sessions: [{ itemName: '旧服务' }], total: 500 } }));
    const { page } = await mountPage('../src/pages/trip/index', {
      '/v1/food/bill': bill,
      '/v1/bookings': { status: 200, data: { bindVersion: 3, bound: true } },
    });
    await page.load!();
    await vi.waitFor(() => expect(page.data.state).toBe('error'));
    expect(bill).toHaveBeenCalledTimes(2);
    expect(page.data.sessions).toEqual([]);
    expect(page.data.billTotal).toBe('');
  });

  it('首页带时间预选和手选时段只补充可约技师的当前状态，切换包房不保留', async () => {
    const startsAt = '2027-01-03T11:30:00Z';
    const other = '2027-01-03T12:00:00Z';
    const { page } = await mountPage('../src/pages/booking/index', {
      '/v1/bookings': { status: 200, data: {
        canBook: true, items: [{ id: 1 }], spaces: [{ id: 2 }], dates: ['2027-01-03'], durations: [120],
      } },
      '/v1/bookings/slots?kind=technician&date=2027-01-03&itemId=1': { status: 200, data: [
        { startsAt, free: 1, technicians: [{ id: 4, techNo: 'B1' }] },
        { startsAt: other, free: 1, technicians: [{ id: 5, techNo: 'B2' }] },
      ] },
      '/v1/bookings/live': { status: 200, data: {
        refreshSeconds: 30, technicians: [
          { id: 4, status: 'busy', freeInMinutes: 15, skillTags: ['肩颈'] },
          { id: 5, status: 'idle', freeInMinutes: null, skillTags: [] },
        ],
      } },
    });
    page.onLoad!({ time: '19:30' });
    page.onShow!();
    await vi.waitFor(() => expect(page.data.techs).toEqual([{ id: 4, label: 'B1 号', now: '忙碌 · 本次服务约剩 15 分钟', skills: '肩颈' }]));
    expect(page.data.slot).toBe(startsAt);
    page.onSlot!({ currentTarget: { dataset: { at: other } } });
    await vi.waitFor(() => expect(page.data.techs).toEqual([{ id: 5, label: 'B2 号', now: '当前空闲', skills: '' }]));
    page.onKind!({ currentTarget: { dataset: { kind: 'space' } } });
    expect(page.data.techs).toEqual([]);
    page.onHide!();
  });

  it('切回预约页先清时段和技师，旧确认框不能提交刷新或改选后的预约，重选后只发一次', async () => {
    const startsAt = '2027-01-03T11:30:00Z';
    const other = '2027-01-03T12:00:00Z';
    const technicians = [{ id: 2, techNo: 'A2' }, { id: 3, techNo: 'A3' }];
    const submitted: unknown[] = [];
    const { page } = await mountPage('../src/pages/booking/index', {
      '/v1/bookings': (body) => {
        if (body && typeof body === 'object' && 'clientKey' in body) {
          submitted.push(body);
          return { status: 201, data: { booking: {
            id: 1, title: '揉肩 · A2 号技师', kind: 'technician', status: 'pending', startsAt, endsAt: other, guests: 1,
          } } };
        }
        return { status: 200, data: {
          bindVersion: 1, canBook: true, items: [{ id: 1, name: '揉肩' }], spaces: [], dates: ['2027-01-03'], durations: [],
          rules: { cancelLeadMinutes: 60, noShowMinutes: 30 },
        } };
      },
      '/v1/bookings/slots?kind=technician&date=2027-01-03&itemId=1': { status: 200, data:
        [startsAt, other].map((at) => ({ startsAt: at, free: 2, technicians })),
      },
      '/v1/bookings/live': { status: 200, data: { refreshSeconds: 30, technicians: [] } },
    });
    const modals: { content: string; success: (r: { confirm: boolean }) => void }[] = [];
    vi.stubGlobal('wx', { ...wx, showModal: (m: typeof modals[number]) => modals.push(m) });
    const select = (at = startsAt, id = 2) => {
      page.onSlot!({ currentTarget: { dataset: { at } } });
      page.onTech!({ currentTarget: { dataset: { id } } });
    };
    const open = () => {
      page.onSubmit!();
      const modal = modals[modals.length - 1]!;
      expect(modal.content).toContain('揉肩 · A2 号技师');
      expect(modal.content).toContain('19:30');
      return () => modal.success({ confirm: true });
    };
    page.onShow!();
    await vi.waitFor(() => expect(page.data.slots).toHaveLength(2));
    select();
    const beforeHide = open();
    page.onHide!();
    page.onShow!();
    page.onSubmit!();
    expect(page.data).toMatchObject({ slot: '', technicianId: 0, techs: [], rawSlots: [] });
    expect(modals).toHaveLength(1);
    await vi.waitFor(() => expect(page.data.slots).toHaveLength(2));
    select();
    beforeHide();
    const beforeTech = open();
    select(startsAt, 3);
    beforeTech();
    select();
    const beforeSlot = open();
    select(other);
    beforeSlot();
    expect(page.data.busy).toBe(false);
    expect(submitted).toHaveLength(0);
    select();
    const confirm = open();
    confirm();
    confirm();
    await vi.waitFor(() => expect(page.data.state).toBe('done'));
    expect(submitted).toEqual([expect.objectContaining({ itemId: 1, startsAt, technicianId: 2, bindVersion: 1 })]);
    page.onHide!();
  });

  it('切离页面（onHide）、出错或迟到响应到达时不残留、不覆盖他人手牌与预约数据', async () => {
    let billOk = true;
    let bookingsOk = true;
    const { page } = await mountPage('../src/pages/trip/index', {
      '/v1/food/bill': () =>
        billOk
          ? {
              status: 200,
              data: { open: true, notice: null, tagCode: 'A009', checkedInAt: '2026-12-29T02:00:00.000Z', lines: [{ name: '拿铁', quantity: 1, amount: 3800, postedAt: '2026-12-29T02:10:00.000Z', status: 'served' }], total: 3800 },
            }
          : { status: 503, data: { error: { code: 'STORE_OFFLINE', message: '门店系统连接中' } } },
      '/v1/bookings': () =>
        bookingsOk
          ? {
              status: 200,
              data: {
                open: true,
                notice: null,
                bindVersion: 4,
                bound: true,
                canBook: true,
                bookNotice: null,
                items: [],
                spaces: [],
                durations: [60],
                dates: ['2026-12-29'],
                rules: { maxOpen: 3, cancelLeadMinutes: 120, confirmLeadMinutes: 60, noShowMinutes: 30, minLeadMinutes: 90 },
                bookings: [{ id: 9, bookingNo: 'BK9', kind: 'technician', status: 'pending', title: '足道', startsAt: '2026-12-29T12:00:00.000Z', endsAt: '2026-12-29T13:00:00.000Z', guests: 1, cancelReason: null, cancellable: true }],
              },
            }
          : { status: 503, data: { error: { code: 'STORE_OFFLINE', message: '门店系统连接中' } } },
      '/v1/reminders/options': { status: 200, data: { enabled: false, templates: { membership: '', grace: '', coupon: '', booking: '' }, existing: [] } },
    });

    page.onLoad!();
    await page.load!();
    expect(page.data.tagCode).toBe('A009');
    expect(page.data.allBookings).toHaveLength(1);

    // 1. 离开页面立即清空上一位会员的手牌、账单与预约
    page.onHide!();
    expect(page.data.bound).toBe(false);
    expect(page.data.billOpen).toBe(false);
    expect(page.data.tagCode).toBe('');
    expect(page.data.billLines).toEqual([]);
    expect(page.data.billTotal).toBe('');
    expect(page.data.allBookings).toEqual([]);
    expect(page.data.filteredBookings).toEqual([]);

    // 2. 切回后重新发起加载，但立刻 onHide：在途响应返回时必须被丢弃，不得回写
    page.onShow!();
    page.onHide!();
    await new Promise((r) => setTimeout(r, 25));
    expect(page.data.tagCode).toBe('');
    expect(page.data.allBookings).toEqual([]);

    // 3. 切回加载成功后遭遇离线错误，旧手牌与预约数据必须清空
    page.onShow!();
    await new Promise((r) => setTimeout(r, 25));
    expect(page.data.tagCode).toBe('A009');
    billOk = false;
    bookingsOk = false;
    await page.load!();
    expect(page.data.state).toBe('offline');
    expect(page.data.tagCode).toBe('');
    expect(page.data.billLines).toEqual([]);
    expect(page.data.allBookings).toEqual([]);

    page.onUnload!();
  });
});

describe('v0.6.1 会籍中心、会员码双页签、价目快捷预约与券包诚实转赠', () => {
  it('会籍中心作为一级 Tab 页时消费 appData 预览目标等级', async () => {
    const { page, globalData } = await mountPage(
      '../src/pages/member-level/index',
      {
        '/v1/me': { status: 200, data: { bound: false, bindVersion: 0, member: null } },
      },
      { memberLevelGrade: 3, memberLevelPreview: true },
    );
    page.onLoad!({});
    page.onShow!();
    await new Promise((r) => setTimeout(r, 20));
    expect(globalData.memberLevelGrade).toBeNull();
    expect(page.data.viewingGrade).toBe(3);
    expect(page.data.bound).toBe(false);
  });

  it('会员码页支持「会员码 / 到店领礼核销码」双页签切换', async () => {
    const { page } = await mountPage('../src/pages/code/index', {});
    expect(page.data.activeTab).toBe('member');
    page.onTab!({ currentTarget: { dataset: { tab: 'gift' } } });
    expect(page.data.activeTab).toBe('gift');
    page.onTab!({ currentTarget: { dataset: { tab: 'member' } } });
    expect(page.data.activeTab).toBe('member');
  });

  it('当季精选与价目表项目支持提取真实公示价并携带 itemId 跳转预约页', async () => {
    const sample: MpPrices = {
      tickets: [{ name: '12H纯浴票', price12h: 49900, price24h: 99800, note: '' }],
      items: [
        { id: 42, name: '沉香精油SPA', category: 'SPA', durationMinutes: 90, gender: null, prices: [{ tier: 'standard', price: 79800 }, { tier: 'premium', price: 99800 }], intro: '', imageId: null },
        { id: 55, name: '牛肉粥', category: '餐饮', durationMinutes: null, gender: null, prices: [{ tier: 'standard', price: 3800 }], intro: '', imageId: null },
      ],
    };
    const picks = buildFeaturedPicks(sample, 4);
    expect(picks.map((p) => [p.title, p.priceText])).toEqual([
      ['12H纯浴票', '¥499'],
      ['沉香精油SPA', '¥798'],
      ['牛肉粥', '¥38'],
    ]);
    const spaRows = rowsOf(sample, 'cat:SPA', (id) => `/img/${id}`).rows;
    expect(spaRows[0]?.bookable).toBe(true);
    expect(spaRows[0]?.itemId).toBe(42);

    const { page, navs } = await mountPage('../src/pages/prices/index', {});
    page.onBook!({ currentTarget: { dataset: { itemid: '42', category: 'SPA' } } });
    expect(navs).toEqual(['/pages/booking/index?kind=technician&itemId=42']);
  });

  it('券包页「亲友转赠」弹诚实引导提示且可一键联系在线客服', async () => {
    const { page, navs } = await mountPage('../src/pages/coupons/index', {});
    page.onTransfer!({ currentTarget: { dataset: { name: '浴票礼遇券' } } });
    expect(page.data.transferOpen).toBe(true);
    expect(page.data.transferCouponName).toBe('浴票礼遇券');
    page.onSupport!();
    expect(page.data.transferOpen).toBe(false);
    expect(navs).toContain('/pages/support/index');
  });

  it('预约页接收首页预订舱透传的 date / time / guests 预填参数并自动预选匹配可用时段', async () => {
    const { page } = await mountPage('../src/pages/booking/index', {
      '/v1/bookings': {
        status: 200,
        data: {
          open: true,
          notice: null,
          bindVersion: 1,
          bound: true,
          canBook: true,
          bookNotice: null,
          items: [{ id: 7, name: '颂钵疗愈 SPA', durationMinutes: 90, gender: null, minPrice: 98000 }],
          spaces: [],
          durations: [120],
          dates: ['2026-12-29', '2026-12-30'],
          rules: { maxOpen: 3, cancelLeadMinutes: 120, confirmLeadMinutes: 60, noShowMinutes: 30, minLeadMinutes: 90 },
          bookings: [],
        },
      },
      '/v1/bookings/slots?kind=technician&date=2026-12-30&itemId=7': {
        status: 200,
        data: [
          { startsAt: '2026-12-30T11:30:00.000Z', free: 2, technicians: [{ id: 18, techNo: '18' }] },
          { startsAt: '2026-12-30T13:00:00.000Z', free: 1, technicians: [{ id: 26, techNo: '26' }] },
        ],
      },
    });
    page.onLoad!({ kind: 'technician', date: '2026-12-30', time: '21:00', guests: '3' });
    page.onShow!();
    await vi.waitFor(() => expect(page.data.slots).toHaveLength(2));
    expect(page.data.date).toBe('2026-12-30');
    expect(page.data.guests).toBe(3);
    // 2026-12-30T13:00:00.000Z 为北京时间 21:00
    expect(page.data.slot).toBe('2026-12-30T13:00:00.000Z');
    expect((page.data.techs as { label: string }[]).map((t) => t.label)).toEqual(['26 号']);
    page.onHide!();
  });
});
