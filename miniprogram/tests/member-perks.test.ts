import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MpCoupon } from '../../src/shared/mp';
import { OFFICIAL_BUTLER, resolveOfficialButler } from '../src/config/butler-catalog';
import { encodeCode128, encodeCode128B, encodeCode128C } from '../src/utils/barcode';
import { clearLegacyLocalPerks, couponsToGiftItems, pendingGiftCount } from '../src/utils/member-perks';

type Opts = Record<string, unknown> & { data: Record<string, unknown> };
type Reply = { status: number; data: unknown };

async function mountPage(modulePath: string, routes: Record<string, Reply | (() => Reply)>, initialStorage: Record<string, unknown> = {}) {
  let options: Opts | null = null;
  vi.stubGlobal('Page', (o: Opts) => (options = o));
  const storage: Record<string, unknown> = { ...initialStorage };
  const navs: string[] = [];
  const calls: string[] = [];
  const previews: string[] = [];
  let selectorQueried = false;

  vi.stubGlobal('wx', {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release', version: '0.6.2', appId: 'wx0' } }),
    getWindowInfo: () => ({ windowWidth: 375, pixelRatio: 2 }),
    getStorageSync: (k: string) => (k in storage ? storage[k] : ''),
    setStorageSync: (k: string, v: unknown) => {
      storage[k] = JSON.parse(JSON.stringify(v));
    },
    removeStorageSync: (k: string) => {
      delete storage[k];
    },
    login: (o: { success: (r: { code: string }) => void }) => o.success({ code: 'wxcode' }),
    request: (o: { url: string; success: (r: unknown) => void; fail: (e: unknown) => void }) => {
      const path = o.url.replace(/^https?:\/\/[^/]+/, '');
      const route =
        path === '/v1/login'
          ? { status: 200, data: { token: 'v1.t', expiresAt: new Date(Date.now() + 7 * 86400000).toISOString() } }
          : routes[path];
      const r = typeof route === 'function' ? route() : route;
      setTimeout(() => (!r ? o.fail({ errMsg: 'request:fail' }) : o.success({ statusCode: r.status, data: r.data, header: {} })), 0);
    },
    navigateTo: (o: { url: string }) => navs.push(o.url),
    switchTab: (o: { url: string }) => navs.push(o.url),
    previewImage: (o: { urls: string[] }) => previews.push(...o.urls),
    makePhoneCall: (o: { phoneNumber: string }) => {
      calls.push(o.phoneNumber);
      return Promise.resolve();
    },
    setKeepScreenOn: () => Promise.resolve(),
    getScreenBrightness: () => undefined,
    setScreenBrightness: () => Promise.resolve(),
    showToast: () => undefined,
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
  page.createSelectorQuery = () => {
    selectorQueried = true;
    return { select: () => ({ fields: () => ({ select: () => ({ fields: () => ({ exec: () => undefined }) }), exec: () => undefined }) }) };
  };
  for (const k of Object.keys(o)) {
    if (typeof o[k] === 'function') page[k] = (o[k] as (...a: unknown[]) => unknown).bind(page);
  }
  return {
    page: page as { data: Record<string, unknown> } & Record<string, (...a: unknown[]) => Promise<void> | void>,
    storage,
    navs,
    calls,
    previews,
    wasSelectorQueried: () => selectorQueried,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('官方会员管家（无假二维码占位）与服务端真实礼券核销', () => {
  it('官方会员管家配置仅接受有效 http/https 二维码地址，未配置时不暴露任何占位数字码', () => {
    const withRemote = resolveOfficialButler('https://cdn.example.com/official-butler-qr.png');
    expect(withRemote.wecomQrUrl).toBe('https://cdn.example.com/official-butler-qr.png');
    expect(withRemote.name).toBe(OFFICIAL_BUTLER.name);

    const empty = resolveOfficialButler('');
    expect(empty.wecomQrUrl).toBe('');
    expect('fallbackCode' in empty).toBe(false);
    expect(resolveOfficialButler('not-a-url').wecomQrUrl).toBe('');
  });

  it('管家页：未配置后台二维码时严禁绘制占位假二维码，展示诚实不可用态并提供在线客服与门店电话', async () => {
    const { page, navs, calls, wasSelectorQueried } = await mountPage('../src/pages/butler/index', {
      '/v1/home': {
        status: 200,
        data: { stores: [{ code: 'baoan', name: '宝安店', isHome: true, hours: '24h', address: '', phone: '0755-23988888', latitude: null, longitude: null, notice: '', imageId: null }], banners: [] },
      },
      '/v1/me': {
        status: 200,
        data: { bound: true, bindVersion: 1, member: { memberNo: 'M1', name: '张先生', frozen: false, principalBalance: 500000, bonusBalance: 0, deductionRule: '先本金', availableCoupons: 0, grade: { label: 'L1 云涧 · 初', grade: 1, gradeName: '云涧', tier: 0, tierName: '初', cycleEnd: '2027-12-29', daysLeft: 365, inGrace: false, cycleSpendCents: 0, targets: null, next: null, ladder: [] } } },
      },
    });
    page.onLoad!();
    await page.loadOfficialButler!();
    await new Promise((r) => setTimeout(r, 20));
    expect(page.data.unlocked).toBe(true);
    expect(page.data.hasQr).toBe(false);
    expect(wasSelectorQueried()).toBe(false);
    page.onGoSupport!();
    expect(navs).toContain('/pages/support/index');
    page.onCallStore!();
    expect(calls).toEqual(['0755-23988888']);
  });

  it('管家页：后端下发真实企微二维码 URL 时支持预览', async () => {
    const { page, previews } = await mountPage('../src/pages/butler/index', {
      '/v1/me': {
        status: 200,
        data: { bound: true, bindVersion: 1, member: { memberNo: 'M1', name: '张先生', frozen: false, officialButlerQrUrl: 'https://sys.yuzusystem.xyz/qr.png', principalBalance: 500000, bonusBalance: 0, deductionRule: '先本金', availableCoupons: 0, grade: { label: 'L2 潭影 · 初', grade: 2, gradeName: '潭影', tier: 0, tierName: '初', cycleEnd: '2027-12-29', daysLeft: 365, inGrace: false, cycleSpendCents: 0, targets: null, next: null, ladder: [] } } },
      },
    });
    await page.loadOfficialButler!();
    expect(page.data.unlocked).toBe(true);
    expect(page.data.hasQr).toBe(true);
    page.onPreviewQr!();
    expect(previews).toEqual(['https://sys.yuzusystem.xyz/qr.png']);
  });

  it('礼遇列表与核销整页完全对接门店 /v1/coupons 真实持久化券码，刷新实时同步核销状态并清理本地旧存储', async () => {
    const coupons: MpCoupon[] = [
      { code: 'K9M7P2Q4R8T3', name: '首充迎宾浴票券', kind: 'exchange', summary: '兑换 12 小时浴票 1 张', validFrom: '2026-12-29', validTo: '2027-01-31', state: 'available' },
      { code: 'ABCDEF234567', name: '满减代金券', kind: 'cash', summary: '满 ¥100 减 ¥30', validFrom: '2026-12-01', validTo: '2026-12-28', state: 'used' },
    ];
    const mapped = couponsToGiftItems(coupons);
    expect(mapped).toHaveLength(2);
    expect(mapped[0]).toMatchObject({ id: 'K9M7P2Q4R8T3', code: 'K9M7P2Q4R8T3', displayCode: 'K9M7 P2Q4 R8T3', usable: true, status: 'pending' });
    expect(mapped[1]).toMatchObject({ id: 'ABCDEF234567', usable: false, status: 'claimed' });
    expect(pendingGiftCount(mapped)).toBe(1);

    let serverCoupons = coupons.slice();
    const { page, storage } = await mountPage(
      '../src/pages/gift-verify/index',
      { '/v1/coupons': () => ({ status: 200, data: serverCoupons }) },
      { tq_member_perks_state_v1: { gifts: [{ code: '2026122900001234' }] } },
    );
    page.onLoad!({ id: 'K9M7P2Q4R8T3' });
    page.onShow!();
    await new Promise((r) => setTimeout(r, 20));
    expect(storage.tq_member_perks_state_v1).toBeUndefined();
    expect((page.data.current as { code: string; usable: boolean }).code).toBe('K9M7P2Q4R8T3');
    expect((page.data.current as { usable: boolean }).usable).toBe(true);

    // 门店前台核销后，点刷新同步最新状态而非本地伪造
    serverCoupons = [{ ...coupons[0]!, state: 'used' }, coupons[1]!];
    await page.onRefresh!();
    await new Promise((r) => setTimeout(r, 20));
    expect((page.data.current as { usable: boolean; rawState: string }).usable).toBe(false);
    expect((page.data.current as { rawState: string }).rawState).toBe('used');
    expect(page.data.pendingCount).toBe(0);

    // 离开页面清理内存态
    page.onHide!();
    expect(page.data.gifts).toEqual([]);
    expect(page.data.current).toBeNull();
  });

  it('Code 128 条形码同时支持纯数字（128C）与门店 12 位字母数字券码（128B）', () => {
    const cWidths = encodeCode128C('2026880139281024');
    expect(cWidths.length).toBeGreaterThan(40);
    expect(cWidths.every((w) => w >= 1 && w <= 4)).toBe(true);

    const bWidths = encodeCode128B('K9M7P2Q4R8T3');
    expect(bWidths.length).toBeGreaterThan(70);
    expect(bWidths.every((w) => w >= 1 && w <= 4)).toBe(true);
    expect(encodeCode128('K9M7P2Q4R8T3')).toEqual(bWidths);
    expect(encodeCode128('2026880139281024')).toEqual(cWidths);

    clearLegacyLocalPerks();
  });
});
