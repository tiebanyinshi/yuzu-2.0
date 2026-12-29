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

async function mountPage(
  modulePath: string,
  routes: Record<string, Reply | null | ((body: unknown) => Reply | null)>,
  opts: { storage?: Record<string, unknown>; setStorageFails?: boolean; getStorageFails?: boolean } = {},
) {
  let options: Opts | null = null;
  vi.stubGlobal('Page', (o: Opts) => (options = o));
  const storage: Record<string, unknown> = opts.storage ? JSON.parse(JSON.stringify(opts.storage)) : {};
  const navs: string[] = [];
  const sent: { method: string; path: string; data: unknown }[] = [];
  const modals: { title: string; content: string; confirmText?: string; cancelText?: string; success?: (r: { confirm: boolean; cancel: boolean }) => void }[] = [];
  const toasts: string[] = [];

  vi.stubGlobal('wx', {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release', version: '0.6.0', appId: 'wx0' } }),
    getStorageSync: (k: string) => {
      if (opts.getStorageFails && k === 'tq_support_ticket_pending') throw new Error('getStorageSync:fail');
      return k in storage ? storage[k] : '';
    },
    setStorageSync: (k: string, v: unknown) => {
      if (opts.setStorageFails && k === 'tq_support_ticket_pending') throw new Error('setStorageSync:fail');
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
    showToast: (o: { title?: string }) => toasts.push(o.title || ''),
    showModal: (o: { title?: string; content?: string; confirmText?: string; cancelText?: string; success?: (r: { confirm: boolean; cancel: boolean }) => void }) =>
      modals.push({ title: o.title || '', content: o.content || '', confirmText: o.confirmText, cancelText: o.cancelText, success: o.success }),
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
    modals,
    toasts,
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
    await vi.waitFor(() => expect(page.data.supportUnread).toBe(2));
    expect(page.data.supportOpen).toBe(true);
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

  it('网关暂未开放接口（404）时不伪造本地假工单；断网/门店离线（STORE_OFFLINE）按结果待确认保留原编号并原样重提', async () => {
    // 1) 404 NOT_FOUND：网关明确无此接口，属于首次明确未提交，清理临时键、不伪造假工单
    const notFoundEnv = await mountPage('../src/pages/support/index', {
      '/v1/support/session': { status: 404, data: { error: { code: 'NOT_FOUND', message: '接口不存在' } } },
      '/v1/support/tickets': { status: 404, data: { error: { code: 'NOT_FOUND', message: '接口不存在' } } },
    });
    // 预置旧版遗留的本地明文留言，加载时应自动清理
    notFoundEnv.storage.tq_support_local_tickets_v1 = [{ ticketNo: 'CS-20261228-999', phone: '13800138000', content: 'old' }];

    notFoundEnv.page.onLoad!();
    expect(notFoundEnv.storage.tq_support_local_tickets_v1).toBeUndefined();

    await notFoundEnv.page.loadSession!(true);
    expect(notFoundEnv.page.data.fallbackMode).toBe(true);
    expect(notFoundEnv.page.data.openTicketsCount).toBe(0);
    expect((notFoundEnv.page.data.faqs as unknown[]).length).toBeGreaterThan(0);

    await notFoundEnv.page.sendMessage!('门票多少钱？');
    await new Promise((r) => setTimeout(r, 360));
    expect((notFoundEnv.page.data.messages as unknown[]).length).toBe(2);

    notFoundEnv.page.onLeavePhoneInput!({ detail: { value: '13800136219' } });
    notFoundEnv.page.onLeaveContentInput!({ detail: { value: '想预约周六派对房' } });
    await notFoundEnv.page.onSubmitLeaveMsg!();

    expect(notFoundEnv.storage.tq_support_local_tickets_v1).toBeUndefined();
    expect(notFoundEnv.storage.tq_support_ticket_pending).toBeUndefined();
    expect(notFoundEnv.page.data.openTicketsCount).toBe(0);
    expect(notFoundEnv.page.data.leaveContent).toBe('想预约周六派对房');
    expect(notFoundEnv.modals.some((m) => m.title.includes('暂未开放线上留言'))).toBe(true);
    notFoundEnv.page.onUnload!();

    // 2) 记录页离线时诚实提示连接中，不展示任何本地假工单
    const records = await mountPage('../src/pages/support-records/index', {
      '/v1/support/tickets': { status: 503, data: { error: { code: 'STORE_OFFLINE', message: '门店系统连接中' } } },
    });
    await records.page.load!();
    expect(records.page.data.offline).toBe(true);
    expect(records.page.data.tickets).toEqual([]);
  });

  it('留言提交遇到 STORE_OFFLINE 或断网超时：绝不断言未收到，保留原编号与原内容，重提必须复用同一 clientKey 并在确认后清理', async () => {
    let attempt = 0;
    const { page, sent, storage, modals, toasts } = await mountPage('../src/pages/support/index', {
      '/v1/support/session': { status: 200, data: makeSessionView() },
      '/v1/support/tickets': (body) => {
        attempt += 1;
        if (attempt === 1) {
          return { status: 503, data: { error: { code: 'STORE_OFFLINE', message: '门店系统连接中' } } };
        }
        if (attempt === 2) {
          return null; // 模拟 NETWORK 超时 / 断网
        }
        const b = body as { clientKey: string; phone: string; content: string; topic: string; source: string };
        return {
          status: 200,
          data: {
            ticket: {
              id: 42,
              ticketNo: 'CS-20261229-042',
              source: b.source,
              topic: b.topic,
              phone: '138****6219',
              content: b.content,
              status: 'open',
              handlerName: null,
              handleNote: '',
              handledAt: null,
              createdAt: '2026-12-29T06:00:00.000Z',
            },
            replayed: true,
          },
        };
      },
    });

    await page.loadSession!(true);
    page.onOpenLeaveMsg!();
    page.onLeavePhoneInput!({ detail: { value: '13800136219' } });
    page.onLeaveContentInput!({ detail: { value: '昨晚账单多扣了一笔果盘' } });

    // 首次提交遇到 STORE_OFFLINE：结果待确认，严禁宣称「门店不会收到」
    await page.onSubmitLeaveMsg!();
    const ticketReqs1 = sent.filter((s) => s.path === '/v1/support/tickets');
    expect(ticketReqs1.length).toBe(1);
    const firstPayload = ticketReqs1[0]!.data as { clientKey: string; phone: string; content: string; source: string; topic: string };
    expect(firstPayload.clientKey).toBeTruthy();
    expect(storage.tq_support_ticket_pending).toMatchObject({
      clientKey: firstPayload.clientKey,
      phone: '13800136219',
      content: '昨晚账单多扣了一笔果盘',
    });
    expect(page.data.pendingTicket).toBeTruthy();
    expect(modals[0]!.title).toBe('提交结果待确认');
    expect(modals[0]!.content).not.toContain('门店不会收到');
    expect(modals[0]!.content).toContain('无法确认');

    // 待确认期间尝试修改手机号或内容必须被忽略，防止偷偷改单
    page.onLeavePhoneInput!({ detail: { value: '13900009999' } });
    page.onLeaveContentInput!({ detail: { value: '改成另一件事' } });
    expect(page.data.leavePhone).toBe('13800136219');
    expect(page.data.leaveContent).toBe('昨晚账单多扣了一笔果盘');

    // 第 2 次重提遇到 NETWORK：仍复用同一 clientKey 且继续保持待确认
    await page.onSubmitLeaveMsg!();
    const ticketReqs2 = sent.filter((s) => s.path === '/v1/support/tickets');
    expect(ticketReqs2.length).toBe(2);
    expect(ticketReqs2[1]!.data).toEqual(firstPayload);
    expect(storage.tq_support_ticket_pending).toBeTruthy();
    expect(modals[1]!.title).toBe('提交结果待确认');

    // 第 3 次重提收到服务端幂等回放（replayed: true）：严格复用同一 clientKey，确认后立即清理待确认缓存
    await page.onSubmitLeaveMsg!();
    const ticketReqs3 = sent.filter((s) => s.path === '/v1/support/tickets');
    expect(ticketReqs3.length).toBe(3);
    expect(ticketReqs3[2]!.data).toEqual(firstPayload);
    expect(storage.tq_support_ticket_pending).toBeUndefined();
    expect(page.data.pendingTicket).toBeNull();
    expect(page.data.sheet).toBe('');
    expect(page.data.leaveContent).toBe('');
    expect(toasts.some((t) => t.includes('CS-20261229-042'))).toBe(true);
    page.onUnload!();
  });

  it('留言结果待确认边界：存不了不发、读不出不发也不删、重提遭拒仍按待确认处理、转人工超时按待确认提示', async () => {
    // 1) 存储空间不足写不进去：绝对不发网络请求
    const storeFail = await mountPage(
      '../src/pages/support/index',
      {
        '/v1/support/session': { status: 200, data: makeSessionView() },
        '/v1/support/tickets': { status: 201, data: {} },
      },
      { setStorageFails: true },
    );
    await storeFail.page.loadSession!(true);
    storeFail.page.onLeavePhoneInput!({ detail: { value: '13800136219' } });
    storeFail.page.onLeaveContentInput!({ detail: { value: '存储满时不该发出去' } });
    await storeFail.page.onSubmitLeaveMsg!();
    expect(storeFail.sent.some((s) => s.path === '/v1/support/tickets')).toBe(false);
    expect(storeFail.toasts.some((t) => t.includes('存储空间不够'))).toBe(true);
    storeFail.page.onUnload!();

    // 2) 已有待确认记录损坏/读不出来：不发新单、不删损坏记录、弹窗提醒核对记录
    const corruptEnv = await mountPage(
      '../src/pages/support/index',
      {
        '/v1/support/session': { status: 200, data: makeSessionView() },
        '/v1/support/tickets': { status: 201, data: {} },
      },
      { storage: { tq_support_ticket_pending: { broken: true } } },
    );
    corruptEnv.page.onLoad!();
    expect(corruptEnv.page.data.pendingTicketUnreadable).toBe(true);
    await corruptEnv.page.onSubmitLeaveMsg!();
    expect(corruptEnv.sent.some((s) => s.path === '/v1/support/tickets')).toBe(false);
    expect(corruptEnv.storage.tq_support_ticket_pending).toEqual({ broken: true });
    expect(corruptEnv.modals.some((m) => m.title.includes('读不出来'))).toBe(true);
    corruptEnv.page.onUnload!();

    // 3) 重提时被门店拒绝（如 403 SUPPORT_DISABLED）：仍不能断定首次未生效，继续保留待确认记录且不断言未收到
    let callCount = 0;
    const replayReject = await mountPage('../src/pages/support/index', {
      '/v1/support/session': { status: 200, data: makeSessionView() },
      '/v1/support/tickets': () => {
        callCount += 1;
        if (callCount === 1) return null; // 首次断网
        return { status: 403, data: { error: { code: 'SUPPORT_DISABLED', message: '在线客服暂未开放' } } };
      },
      '/v1/support/transfer': () => null, // 转人工断网超时
    });
    await replayReject.page.loadSession!(true);
    replayReject.page.onLeavePhoneInput!({ detail: { value: '13800136219' } });
    replayReject.page.onLeaveContentInput!({ detail: { value: '需要回访核实余额' } });
    await replayReject.page.onSubmitLeaveMsg!();
    expect(replayReject.storage.tq_support_ticket_pending).toBeTruthy();

    await replayReject.page.onSubmitLeaveMsg!();
    expect(replayReject.storage.tq_support_ticket_pending).toBeTruthy();
    expect(replayReject.page.data.pendingTicket).toBeTruthy();
    const lastModal = replayReject.modals[replayReject.modals.length - 1]!;
    expect(lastModal.title).toBe('提交结果待确认');
    expect(lastModal.content).toContain('不能断定首次提交是否已生效');
    expect(lastModal.content).not.toContain('门店不会收到');

    // 4) 转人工遇到断网/超时同样按「结果待确认」提示（在 replayReject 仍为当前 wx 环境时执行）
    await replayReject.page.onConfirmTransfer!();
    expect(replayReject.modals[replayReject.modals.length - 1]!.title).toBe('转接结果待确认');
    replayReject.page.onUnload!();

    // 5) 读存储抛异常（getStorageSync:fail）：同样不发新单、提示待确认记录读不出来
    const readFailEnv = await mountPage(
      '../src/pages/support/index',
      {
        '/v1/support/session': { status: 200, data: makeSessionView() },
        '/v1/support/tickets': { status: 201, data: {} },
      },
      { getStorageFails: true },
    );
    readFailEnv.page.onLoad!();
    expect(readFailEnv.page.data.pendingTicketUnreadable).toBe(true);
    await readFailEnv.page.onSubmitLeaveMsg!();
    expect(readFailEnv.sent.some((s) => s.path === '/v1/support/tickets')).toBe(false);
    expect(readFailEnv.modals.some((m) => m.title.includes('读不出来'))).toBe(true);
    readFailEnv.page.onUnload!();

    // 6) 页面重新打开且跨人工时段（humanOnline 变更）后重提：必须仍按原始 source/topic/phone/content 与原 clientKey 重放
    const savedKey = '11111111-2222-4333-8444-555555555555';
    const reopenEnv = await mountPage(
      '../src/pages/support/index',
      {
        '/v1/support/session': { status: 200, data: makeSessionView({ humanOnline: false }) },
        '/v1/support/tickets': (body) => ({
          status: 200,
          data: {
            ticket: {
              id: 88,
              ticketNo: 'CS-20261229-088',
              source: (body as { source: string }).source,
              topic: (body as { topic: string }).topic,
              phone: '138****6219',
              content: (body as { content: string }).content,
              status: 'open',
              handlerName: null,
              handleNote: '',
              handledAt: null,
              createdAt: '2026-12-29T06:10:00.000Z',
            },
            replayed: true,
          },
        }),
      },
      {
        storage: {
          tq_support_ticket_pending: {
            clientKey: savedKey,
            source: 'callback_request',
            topic: 'booking',
            phone: '13800136219',
            content: '跨时段重提原留言',
            at: 1766988000000,
          },
        },
      },
    );
    reopenEnv.page.onShow!();
    await vi.waitFor(() => expect(reopenEnv.page.data.humanOnline).toBe(false));
    expect(reopenEnv.page.data.pendingTicket).toBeTruthy();
    await reopenEnv.page.onSubmitLeaveMsg!();
    const replayedReq = reopenEnv.sent.find((s) => s.path === '/v1/support/tickets');
    expect(replayedReq!.data).toEqual({
      clientKey: savedKey,
      source: 'callback_request',
      topic: 'booking',
      phone: '13800136219',
      content: '跨时段重提原留言',
    });
    expect(reopenEnv.storage.tq_support_ticket_pending).toBeUndefined();
    reopenEnv.page.onUnload!();
  });
});
