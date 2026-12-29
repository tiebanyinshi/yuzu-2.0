// 客户端小程序「客服咨询」功能与入口跳转测试（方案 B 全自研闭环）
import { afterEach, describe, expect, it, vi } from 'vitest';

type Opts = Record<string, unknown> & { data: Record<string, unknown> };
type Reply = { status: number; data: unknown };

function makeSessionView(overrides: Record<string, unknown> = {}) {
  return {
    open: true,
    notice: '',
    humanOnline: true,
    humanHours: '10:00–24:00',
    welcomeText: '欢迎致询池里宝安店官方客服部。',
    offlineHint: '当前为非人工服务时段，欢迎留言。',
    storePhone: '0755-23988888',
    faqs: [
      { id: 'ticket', question: '门票价格、过夜与儿童政策怎么算？' },
      { id: 'refund', question: '消费账单有疑问或申请售后退款' },
    ],
    session: {
      id: 12,
      mode: 'bot',
      topic: 'other',
      syncProfile: true,
      queuePosition: 0,
      agentName: null,
      agentCode: null,
      rated: false,
      ratingScore: null,
      ratingCallback: false,
      closedAt: null,
    },
    member: {
      memberId: 7,
      memberNo: 'BA20260918',
      name: '林先生',
      phoneMasked: '138****6219',
      gradeLabel: 'L2 观澜 · 初',
      grade: 2,
      principalBalance: 1500000,
      bonusBalance: 120000,
      availableCoupons: 3,
    },
    messages: [],
    openTicketsCount: 0,
    ...overrides,
  };
}

async function mountPage(modulePath: string, routes: Record<string, Reply | ((body: unknown) => Reply)>) {
  let options: Opts | null = null;
  vi.stubGlobal('Page', (o: Opts) => (options = o));
  const storage: Record<string, unknown> = {};
  const navs: string[] = [];
  const sent: { method: string; path: string; data: unknown }[] = [];

  vi.stubGlobal('wx', {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release', version: '0.6.0', appId: 'wx0' } }),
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
      if (path !== '/v1/login') sent.push({ method: o.method || 'GET', path, data: o.data });
      const route =
        path === '/v1/login'
          ? { status: 200, data: { token: 'v1.t', expiresAt: new Date(Date.now() + 7 * 86400000).toISOString() } }
          : routes[path];
      const r = typeof route === 'function' ? route(o.data) : route;
      setTimeout(() => (!r ? o.fail({ errMsg: 'request:fail' }) : o.success({ statusCode: r.status, data: r.data, header: {} })), 0);
    },
    navigateTo: (o: { url: string }) => navs.push(o.url),
    switchTab: (o: { url: string }) => navs.push(o.url),
    makePhoneCall: () => undefined,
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
  for (const k of Object.keys(o)) {
    if (typeof o[k] === 'function') page[k] = (o[k] as (...a: unknown[]) => unknown).bind(page);
  }
  return {
    page: page as { data: Record<string, unknown> } & Record<string, (...a: unknown[]) => Promise<void> | void>,
    navs,
    sent,
    storage,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('客户端小程序：客服咨询核心流程与双入口', () => {
  it('「我的」页同步未读角标并可直达客服咨询页', async () => {
    const { page, navs } = await mountPage('../src/pages/me/index', {
      '/v1/support/unread': {
        status: 200,
        data: {
          open: true,
          unreadCount: 2,
          mode: 'active',
          agentName: '林舒',
          lastReplyPreview: '已为您备注周六晚间餐位',
          humanOnline: true,
          humanHours: '10:00–24:00',
        },
      },
    });
    page.syncSupportUnread!();
    await new Promise((r) => setTimeout(r, 30));
    expect(page.data.supportOpen).toBe(true);
    expect(page.data.supportUnread).toBe(2);
    expect(String(page.data.supportSub)).toContain('林舒');
    page.onSupport!();
    expect(navs).toContain('/pages/support/index');
  });

  it('《会员服务须知》与「我的会员等级」的联系客服统一跳转至新的客服咨询页', async () => {
    const guide = await mountPage('../src/pages/member-guide/index', {});
    guide.page.onContactService!();
    expect(guide.navs).toContain('/pages/support/index');

    const level = await mountPage('../src/pages/member-level/index', {});
    level.page.onContactService!();
    expect(level.navs).toContain('/pages/support/index');
  });

  it('客服聊天室：发消息获取智能答复、一键转人工排队、取消排队与提交留言单', async () => {
    let view = makeSessionView();
    const { page, sent } = await mountPage('../src/pages/support/index', {
      '/v1/support/session': () => ({ status: 200, data: view }),
      '/v1/support/messages': (body) => {
        const b = body as { content: string };
        view = makeSessionView({
          messages: [
            { id: 1, sessionId: 12, senderRole: 'member', senderName: '林先生', content: b.content, card: null, feedback: null, createdAt: '2026-12-26T10:00:00.000Z' },
            { id: 2, sessionId: 12, senderRole: 'bot', senderName: '池里官方客服', content: '池里宝安店 1 米以下儿童免门票。', card: null, feedback: null, createdAt: '2026-12-26T10:00:01.000Z' },
          ],
        });
        return { status: 201, data: { session: view, replayed: false } };
      },
      '/v1/support/transfer': () => {
        view = makeSessionView({
          session: { ...view.session, mode: 'queued', queuePosition: 1, topic: 'bill' },
        });
        return { status: 200, data: { offHours: false, session: view } };
      },
      '/v1/support/transfer/cancel': () => {
        view = makeSessionView({
          session: { ...view.session, mode: 'bot', queuePosition: 0 },
        });
        return { status: 200, data: view };
      },
      '/v1/support/tickets': () => ({
        status: 201,
        data: {
          ticket: {
            id: 9,
            ticketNo: 'CS-20261226-108',
            source: 'callback_request',
            topic: 'bill',
            phone: '138****6219',
            content: '请帮我核对昨晚消费账单',
            status: 'open',
            handlerName: null,
            handleNote: '',
            handledAt: null,
            createdAt: '2026-12-26T10:05:00.000Z',
          },
          replayed: false,
        },
      }),
    });

    await page.loadSession!(true);
    expect(page.data.open).toBe(true);
    expect(String(page.data.greetName)).toContain('林先生');
    // 不得把脱敏手机号（138****6219）预填进回访电话框，防止误入库导致客服无法回拨
    expect(page.data.leavePhone).toBe('');

    // 发送高频问题
    await page.sendMessage!('门票价格、过夜与儿童政策怎么算？', 'ticket');
    expect((page.data.messages as unknown[]).length).toBe(2);

    // 打开转人工抽屉并确认转人工
    page.onOpenTransfer!();
    expect(page.data.sheet).toBe('transfer');
    await page.onConfirmTransfer!();
    expect(page.data.mode).toBe('queued');
    expect(page.data.queuePosition).toBe(1);

    // 取消排队回到智能接待
    await page.onCancelQueue!();
    expect(page.data.mode).toBe('bot');

    // 提交回电留言单：含星号脱敏手机号拦截不发送，完整手机号正常提交
    page.onOpenLeaveMsg!();
    page.onLeavePhoneInput!({ detail: { value: '138****6219' } });
    page.onLeaveContentInput!({ detail: { value: '请帮我核对昨晚消费账单' } });
    await page.onSubmitLeaveMsg!();
    expect(sent.some((s) => s.path === '/v1/support/tickets')).toBe(false);

    page.onLeavePhoneInput!({ detail: { value: '13800136219' } });
    await page.onSubmitLeaveMsg!();
    expect(sent.some((s) => s.path === '/v1/support/tickets')).toBe(true);
    expect(page.data.sheet).toBe('');

    // 清理轮询定时器
    page.onUnload!();
  });

  it('服务结束低分评价：不传脱敏手机号，且提交后保留已评价确认态与主管回访提示', async () => {
    const closedView = makeSessionView({
      session: {
        id: 18,
        mode: 'closed',
        topic: 'bill',
        syncProfile: true,
        queuePosition: 0,
        agentName: '林舒',
        agentCode: 'CS-02',
        rated: false,
        ratingScore: null,
        ratingCallback: false,
        closedAt: '2026-12-28T12:00:00.000Z',
      },
    });
    const ratedView = makeSessionView({
      session: {
        ...closedView.session,
        rated: true,
        ratingScore: 2,
        ratingCallback: true,
      },
    });
    const { page, sent } = await mountPage('../src/pages/support/index', {
      '/v1/support/session': { status: 200, data: closedView },
      '/v1/support/rate': { status: 200, data: { session: ratedView, callbackTicketNo: 'CS-20261228-301' } },
    });

    await page.loadSession!(true);
    expect(page.data.showRateCard).toBe(true);
    expect(page.data.leavePhone).toBe('');

    page.onPickStar!({ currentTarget: { dataset: { score: 2 } } });
    await page.onSubmitRating!();

    const rateReq = sent.find((s) => s.path === '/v1/support/rate');
    expect(rateReq).toBeTruthy();
    expect((rateReq!.data as { phone?: string }).phone).toBeUndefined();
    expect(page.data.showRateCard).toBe(true);
    expect(page.data.rated).toBe(true);
    expect(page.data.ratingCallback).toBe(true);
    page.onUnload!();
  });

  it('网关暂未同步或离线时自动平滑降级为本地智能问答与留言暂存', async () => {
    const { page, storage } = await mountPage('../src/pages/support/index', {
      '/v1/support/session': { status: 404, data: { error: { code: 'NOT_FOUND', message: '接口不存在' } } },
    });

    await page.loadSession!(true);
    expect(page.data.fallbackMode).toBe(true);
    expect((page.data.faqs as unknown[]).length).toBeGreaterThan(0);

    await page.sendMessage!('门票多少钱？');
    await new Promise((r) => setTimeout(r, 360));
    expect((page.data.messages as unknown[]).length).toBe(2);

    page.onLeavePhoneInput!({ detail: { value: '13800136219' } });
    page.onLeaveContentInput!({ detail: { value: '想预约周六派对房' } });
    await page.onSubmitLeaveMsg!();
    expect(Array.isArray(storage.tq_support_local_tickets_v1)).toBe(true);
    expect((storage.tq_support_local_tickets_v1 as unknown[]).length).toBe(1);
    page.onUnload!();
  });
});
