// 操作与配置探针的纯逻辑（进化线 E18，docs/EVOLUTION.md「探针」一节）：词表命中、来回修改、同名只差后缀、「其他」手填与打码、
// 内存计数（路由、最慢 5%、错误码、重提、页面报错）、没配凭据时推送不报错。不要数据库。
import { beforeEach, describe, expect, it } from 'vitest';
import { test } from './steps';
import { opsMemorySummary, recordClientError, recordResponse, resetOpsMetrics } from '../src/server/ops/probe-metrics';
import { probeRecord, pushProbeReport } from '../src/server/ops/probe-push';
import { configChangesOf, formatProbeReport, switchesOffIn, type ProbeReport } from '../src/server/ops/probe-report';
import { flipFlops, isLayoutSave, isSortSave, nameBase, nameKey, priceInName, SORT_MERGE_MS, otherNote, similarNameGroups, topWords, workaroundHits } from '../src/server/ops/probe-words';

const emptyReport = (): ProbeReport => ({
  generatedAt: '2026-12-13T02:00:00.000Z',
  hours: 24,
  instance: 'test',
  version: '0.0.0',
  operations: { memory: null, friction: [], otherNotes: { times: 0, words: [] }, fences: [] },
  config: { flipFlops: [], changes: [], switchesOff: [], workarounds: [], duplicates: [] },
  notes: [],
});

test('词表', async ({ step }) => {
  await step('名字、备注里的绕路写法：临时、手动、测试、勿用、「按…算」都认；正常名字不报', () => {
    expect(workaroundHits('临时套餐（手动改价）')).toEqual(['临时', '手动']);
    expect(workaroundHits('测试票 勿用')).toEqual(['测试', '勿用']);
    expect(workaroundHits('夜场按小时算')).toEqual(['按…算']);
    expect(workaroundHits('双人按摩 90 分钟')).toEqual([]);
    expect(workaroundHits(null)).toEqual([]);
  });
  await step('同名只差后缀：带复制痕迹的（副本、copy、(1)、-2、新）和原名归一组；不同的名字不归', () => {
    expect(nameBase('足疗 60 分钟(2)')).toEqual({ base: '足疗60分钟', strong: true, marked: true });
    expect(nameBase('自助餐-副本')).toEqual({ base: '自助餐', strong: true, marked: true });
    expect(nameBase('自助餐 copy')).toEqual({ base: '自助餐', strong: true, marked: true });
    expect(nameBase('自助餐-2')).toEqual({ base: '自助餐', strong: false, marked: true });
    expect(nameBase('自助餐')).toEqual({ base: '自助餐', strong: false, marked: false });
    expect(similarNameGroups(['自助餐', '自助餐2', '自助餐（新）', '午市自助', '足疗A', '足疗B', '搓澡'])).toEqual([['自助餐', '自助餐2', '自助餐（新）']]);
    expect(similarNameGroups(['夜场票', '夜场票 copy', '夜场票(1)', '夜场票-2', '夜场票_副本'])).toEqual([['夜场票', '夜场票 copy', '夜场票(1)', '夜场票-2', '夜场票_副本']]);
    // 强痕迹：原名删了也报
    expect(similarNameGroups(['自助餐(1)', '自助餐(2)'])).toEqual([['自助餐(1)', '自助餐(2)']]);
    expect(similarNameGroups(['毛巾-副本', '毛巾 拷贝'])).toEqual([['毛巾 拷贝', '毛巾-副本']]);
    // 一个字的底名不算（「A1」「A2」这类桌号是正常编号）
    expect(similarNameGroups(['A1', 'A2'])).toEqual([]);
    // 弱痕迹（末尾编号）要原名也在：包厢、大厅的编号是正常编号
    expect(similarNameGroups(['包厢1', '包厢2', '包厢3', '大厅-3', '大厅-4', 'VIP 01', 'VIP 02'])).toEqual([]);
    expect(similarNameGroups(['包厢', '包厢1'])).toEqual([['包厢', '包厢1']]);
  });
  await step('同名只差后缀：去掉空格、全半角统一后完全一样的照报', () => {
    expect(nameKey('自助 餐')).toBe(nameKey('自助餐'));
    expect(nameKey('ＡＢ套餐')).toBe(nameKey('ab套餐'));
    expect(similarNameGroups(['自助 餐', '自助餐'])).toEqual([['自助 餐', '自助餐']]);
    expect(similarNameGroups(['ＡＢ套餐', 'AB套餐', 'ab 套餐'])).toEqual([['AB套餐', 'ab 套餐', 'ＡＢ套餐']]);
    expect(similarNameGroups(['可乐（330ml）', '可乐(330ml)'])).toEqual([['可乐(330ml)', '可乐（330ml）']]);
  });
  await step('同名只差后缀：「X」与「X（说明）」——产地、形态、餐段、包装、规格、颜色——不报（2026-12-21 去噪二）', () => {
    expect(similarNameGroups(['牛肉', '牛肉（澳洲）', '牛肉（国产）', '牛肉(冻品)', '牛肉（鲜切）'])).toEqual([]);
    expect(similarNameGroups(['自助餐', '自助餐（午市）', '自助餐（晚市）', '自助餐（周末）'])).toEqual([]);
    expect(similarNameGroups(['矿泉水', '矿泉水（整箱）', '矿泉水（单瓶）', '可乐（罐装）', '可乐（瓶装）'])).toEqual([]);
    expect(similarNameGroups(['电池（5号）', '电池（7号）', '灯泡 LED', '灯泡'])).toEqual([]);
    expect(similarNameGroups(['记号笔（红）', '记号笔（黑）', '记号笔(蓝色)', '记号笔'])).toEqual([]);
    expect(similarNameGroups(['T恤 L', 'T恤 XL', 'T恤-M', 'T恤 2XL', 'T恤'])).toEqual([]);
    expect(similarNameGroups(['可乐（330ml）', '可乐（500ml）', '可乐(1.5L)', '矿泉水（550ml×24瓶）', '矿泉水（380ml×24瓶）'])).toEqual([]);
    expect(similarNameGroups(['足疗（60分钟）', '足疗（90分钟）', '足疗 60 分钟', '足疗'])).toEqual([]);
    // 说明相同、再带复制痕迹的照报
    expect(similarNameGroups(['记号笔（红）', '记号笔（红）2', '记号笔（红）-副本'])).toEqual([['记号笔（红）', '记号笔（红）-副本', '记号笔（红）2']]);
    expect(similarNameGroups(['可乐（330ml）', '可乐（330ml）（新）'])).toEqual([['可乐（330ml）', '可乐（330ml）（新）']]);
    expect(similarNameGroups(['牛肉（澳洲）', '牛肉（澳洲）(1)'])).toEqual([['牛肉（澳洲）', '牛肉（澳洲）(1)']]);
  });
  await step('名字带单价：不算重名，记成绕路写法', () => {
    expect(priceInName('鸡蛋 1元')).toBe(true);
    expect(priceInName('牛肉38元/斤')).toBe(true);
    expect(priceInName('拖鞋（5块）')).toBe(true);
    expect(priceInName('门票￥10')).toBe(true);
    expect(priceInName('门票¥10')).toBe(true);
    expect(priceInName('１０元')).toBe(true);
    expect(priceInName('10元代金券')).toBe(false);
    expect(priceInName('100元储值卡')).toBe(false);
    expect(priceInName('元宵')).toBe(false);
    expect(priceInName('足疗 60 分钟')).toBe(false);
    expect(priceInName(null)).toBe(false);
    expect(similarNameGroups(['鸡蛋', '鸡蛋 1元', '鸡蛋(0.8元)', '鸡蛋 2'])).toEqual([['鸡蛋', '鸡蛋 2']]);
    expect(similarNameGroups(['大米 3元', '大米 3元 副本'])).toEqual([]);
  });
  await step('名字带单价（去噪三）：「块」后面跟规格的是量词不是单价；「元」「块钱」照报', () => {
    expect(priceInName('香皂 3块/件')).toBe(false);
    expect(priceInName('香皂 3块／件')).toBe(false);
    expect(priceInName('抹布 10块/包')).toBe(false);
    expect(priceInName('砧板 2块装')).toBe(false);
    expect(priceInName('豆腐 4块每盒')).toBe(false);
    expect(priceInName('瓷砖 6块一箱')).toBe(false);
    // 反例：单价照报
    expect(priceInName('拖鞋 5块')).toBe(true);
    expect(priceInName('香皂 3块钱/件')).toBe(true);
    expect(priceInName('香皂 3元/件')).toBe(true);
    expect(priceInName('门票 10块 一位')).toBe(true);
  });
  await step('品名里的「手工」（去噪三）：物料、菜品的名字不报；备注、别的档案照报', () => {
    expect(workaroundHits('手工皂', { productName: true })).toEqual([]);
    expect(workaroundHits('手工水饺（冻品）', { productName: true })).toEqual([]);
    // 品名里别的绕路词照报
    expect(workaroundHits('手工皂 临时', { productName: true })).toEqual(['临时']);
    // 不是品名：照报
    expect(workaroundHits('手工改价套餐')).toEqual(['手工']);
    expect(workaroundHits('手工录入，月底再改')).toEqual(['手工']);
    expect(similarNameGroups(['手工皂', '香皂'])).toEqual([]);
  });
  await step('「其他」手填：认出手填的那段；不是「其他」返回 null', () => {
    expect(otherNote('其他：客人说不要了')).toBe('客人说不要了');
    expect(otherNote('其它 点错了')).toBe('点错了');
    expect(otherNote('其他')).toBe('');
    expect(otherNote('顾客取消消费')).toBeNull();
  });
  await step('常见词：一条备注里同一个词只算一次，一个字、纯数字、打码留下的不算', () => {
    const words = topWords(['点错了 点错了', '客人点错了', '张* 价格不对', '价格不对 123'], 5);
    expect(words).toContainEqual({ word: '价格', times: 2 });
    // 「点错了 点错了」一条里出现两次只算一次：带「错」的词最多 2 条备注
    expect(Math.max(...words.filter((w) => w.word.includes('错')).map((w) => w.times))).toBeLessThanOrEqual(2);
    expect(words.map((w) => w.word)).not.toContain('123');
    expect(words.some((w) => w.word.includes('*'))).toBe(false);
  });
});

describe('来回修改', () => {
  const now = new Date('2026-12-13T00:00:00Z');
  const at = (daysAgo: number) => new Date(now.getTime() - daysAgo * 86_400_000);
  test('重复修改、设置项与关闭的开关', async ({ step }) => {
    await step('7 天内同一项改了 3 次以上才算；超过 7 天的不算；不同项分开数', () => {
      const changes = [
        { action: 'settings_updated', target: '设置 storeName', at: at(1) },
        { action: 'settings_updated', target: '设置 storeName', at: at(2) },
        { action: 'settings_updated', target: '设置 storeName', at: at(3) },
        { action: 'settings_updated', target: '设置 maxRechargeCents', at: at(1) },
        { action: 'settings_updated', target: '设置 maxRechargeCents', at: at(2) },
        { action: 'settings_updated', target: '设置 maxRechargeCents', at: at(9) },
      ];
      expect(flipFlops(changes, now)).toEqual([{ action: 'settings_updated', target: '设置 storeName', times: 3, last: at(1).toISOString() }]);
    });
    await step('settings_updated 一次改几项按每一项拆开；只记真的变了的项；有 key 的按 key', () => {
      const t = new Date();
      expect(
        configChangesOf({ action: 'settings_updated', targetType: 'settings', targetId: null, detail: { before: { a: 1, b: 2 }, after: { a: 1, b: 3, c: true } }, at: t }).map((c) => c.target),
      ).toEqual(['设置 b', '设置 c']);
      expect(configChangesOf({ action: 'settings_updated', targetType: 'settings', targetId: null, detail: { key: 'room_rules' }, at: t })[0]!.target).toBe('设置 room_rules');
      expect(configChangesOf({ action: 'ticket_type_saved', targetType: 'ticket_type', targetId: '7', detail: {}, at: t })[0]!.target).toBe('ticket_type #7');
    });
    await step('排序类保存：连着点 ↑/↓ 挪 5 格只算一次；隔开超过合并间隔的才各算一次；普通保存不合并', () => {
      const base = at(1).getTime();
      const sec = (n: number) => new Date(base + n * 1000);
      const audit = (n: number) => configChangesOf({ action: 'dining_zone_saved', targetType: 'dining_zone', targetId: null, detail: { summary: '分区排序：大厅、2 楼' }, at: sec(n) })[0]!;
      expect(audit(0)).toEqual({ action: 'dining_zone_saved', target: 'dining_zone 排序', at: sec(0), sort: true });
      // 一次挪 5 格：5 条审计，几秒一条 → 1 次，不报
      const oneMove = [0, 3, 5, 8, 12].map(audit);
      expect(flipFlops(oneMove, now)).toEqual([]);
      // 三次分开的调整（中间隔得比合并间隔久），每次点好几下 → 3 次，照报
      const gap = SORT_MERGE_MS / 1000 + 60;
      const three = [0, 2, 4, gap, gap + 3, 2 * gap, 2 * gap + 5].map(audit);
      expect(flipFlops(three, now)).toEqual([{ action: 'dining_zone_saved', target: 'dining_zone 排序', times: 3, last: sec(2 * gap + 5).toISOString() }]);
      // 普通保存（带编号的分区改名）几秒内连存三次照样算三次：只合并排序类
      const rename = [0, 2, 4].map((n) => configChangesOf({ action: 'dining_zone_saved', targetType: 'dining_zone', targetId: '3', detail: { summary: '分区改名' }, at: sec(n) })[0]!);
      expect(flipFlops(rename, now)).toEqual([{ action: 'dining_zone_saved', target: 'dining_zone #3', times: 3, last: sec(4).toISOString() }]);
      // 次序乱着给也一样
      expect(flipFlops([...oneMove].reverse(), now)).toEqual([]);
      expect(isSortSave({ summary: '项目分类排先后：甲、乙' })).toBe(true);
      expect(isSortSave({ change: 'tab_order', summary: '调整房态页签的先后：甲、乙' })).toBe(true);
      expect(isSortSave({ summary: '培训文件「甲」改了说明或排序' })).toBe(false);
      expect(isSortSave(null)).toBe(false);
    });
    await step('电子菜单「保存版面」（去噪三）：排菜一次次存不进来回修改；同一分类的改名照算', () => {
      const t = new Date(at(1).getTime());
      const layout = (n: number) =>
        configChangesOf({ action: 'emenu_saved', targetType: 'emenu_category', targetId: '4', detail: { summary: `保存电子菜单「热菜」的版面：${n} 页` }, at: new Date(t.getTime() + n * 3_600_000) });
      expect(isLayoutSave({ summary: '保存电子菜单「热菜」的版面：3 页' })).toBe(true);
      expect(isLayoutSave({ summary: '修改电子菜单分类「热菜」' })).toBe(false);
      expect(isLayoutSave(null)).toBe(false);
      expect([1, 2, 3, 4, 5].flatMap(layout)).toEqual([]);
      const rename = [0, 1, 2].map(
        (n) => configChangesOf({ action: 'emenu_saved', targetType: 'emenu_category', targetId: '4', detail: { summary: '修改电子菜单分类「热菜」' }, at: new Date(t.getTime() + n * 3_600_000) })[0]!,
      );
      expect(flipFlops([...[1, 2, 3].flatMap(layout), ...rename], now)).toEqual([{ action: 'emenu_saved', target: 'emenu_category #4', times: 3, last: rename[2]!.at.toISOString() }]);
    });
    await step('关着的开关：enabled、xxxEnabled、erp_modules 里关的模块', () => {
      expect(
        switchesOffIn([
          { key: 'room_rules', value: { enabled: false, defaultDeposit: 0 } },
          { key: 'purchase_rules', value: { stockCheckEnabled: false, cutoffEnabled: true } },
          { key: 'erp_modules', value: { canteen: false, patrol: true } },
          { key: 'dining_rules', value: { enabled: true } },
          { key: 'emenu_rules', value: { enabled: false }, store: 2 },
        ]),
      ).toEqual(['emenu_rules（门店 2）', 'erp_modules.canteen', 'purchase_rules.stockCheckEnabled', 'room_rules']);
    });
  });
});

describe('内存计数', () => {
  beforeEach(() => resetOpsMetrics());
  const now = Date.parse('2026-12-13T02:30:00Z');

  it('按路由记次数、最慢 5%、4xx 按错误码、5xx；配置接口的保存失败单列；查回结果单列', () => {
    for (let i = 0; i < 19; i++) recordResponse({ method: 'GET', route: '/api/members/:id', status: 200, ms: 20 }, now);
    recordResponse({ method: 'GET', route: '/api/members/:id', status: 200, ms: 3000 }, now);
    recordResponse({ method: 'PUT', route: '/api/settings', status: 422, ms: 5, code: 'VALIDATION' }, now);
    recordResponse({ method: 'POST', route: '/api/admin/rooms', status: 500, ms: 5 }, now);
    recordResponse({ method: 'POST', route: '/api/recharges', status: 409, ms: 5 }, now);
    recordResponse({ method: 'GET', route: '/api/frontdesk/ops/:key', status: 200, ms: 5 }, now);
    const s = opsMemorySummary(24, now);
    expect(s.totals).toEqual({ requests: 24, errors4xx: 2, errors5xx: 1, resubmits: 0 });
    const members = s.busiest.find((r) => r.route === 'GET /api/members/:id')!;
    expect(members.count).toBe(20);
    expect(members.p95Ms).toBe(25);
    expect(s.codes4xx.map((c) => c.code).sort()).toEqual(['BUSY', 'VALIDATION']);
    expect(s.routes5xx).toEqual([{ route: 'POST /api/admin/rooms', count: 1 }]);
    expect(s.configSaveFailures).toEqual(
      expect.arrayContaining([
        { route: 'PUT /api/settings', code: 'VALIDATION', count: 1 },
        { route: 'POST /api/admin/rooms', code: 'INTERNAL', count: 1 },
      ]),
    );
    expect(s.pendingLookups).toEqual([{ route: 'GET /api/frontdesk/ops/:key', count: 1 }]);
  });

  it('房态账单、礼宾、万能卡、按出品口点单的查回都计数，确认作废、普通详情不算查回', () => {
    const paths = ['/api/room-center/bill-ops/:key', '/api/concierge/ops/:id', '/api/frontdesk/master-tags/ops/:eventKey', '/api/room-center/order-ops/:outlet/:key'];
    for (const route of paths) {
      recordResponse({ method: 'GET', route, status: 200, ms: 8 }, now);
      recordResponse({ method: 'POST', route: route + '/abandon', status: 200, ms: 7 }, now);
    }
    recordResponse({ method: 'GET', route: '/api/orders/:id', status: 200, ms: 9 }, now);
    expect(opsMemorySummary(24, now).pendingLookups).toEqual(paths.map((route) => ({ route: 'GET ' + route, count: 1 })));
  });

  it('P95 超过最后一档时不能把没有上限的等待写成最多 20 秒', () => {
    for (let i = 0; i < 20; i++) recordResponse({ method: 'GET', route: '/api/report', status: 200, ms: i < 18 ? 25 : 45000 }, now);
    const report = emptyReport();
    report.operations.memory = opsMemorySummary(24, now);
    const summary = formatProbeReport(report);
    expect(summary).toContain('P95 >10000 毫秒（20 次）');
    expect(summary).not.toContain('≤20000');
  });

  it('单列服务暂时不可用，避免把所有 5xx 都归因于同一种故障', () => {
    for (const ms of [now - 3600000, now]) {
      recordResponse({ method: 'POST', route: '/api/tables', status: 503, ms: 10, code: 'DB_BUSY' }, ms);
      recordResponse({ method: 'POST', route: '/api/tables', status: 503, ms: 10 }, ms);
      recordResponse({ method: 'POST', route: '/api/tables', status: 500, ms: 10 }, ms);
    }
    const report = emptyReport();
    report.operations.memory = opsMemorySummary(24, now);
    expect(report.operations.memory.routes5xx).toEqual([{ route: 'POST /api/tables', count: 6 }]);
    expect(report.operations.memory.unavailable).toEqual([
      { route: 'POST /api/tables', code: 'DB_BUSY', count: 2 },
      { route: 'POST /api/tables', code: 'HTTP_503', count: 2 },
    ]);
    expect(formatProbeReport(report)).toContain('503 DB_BUSY × 2');
  });

  it('同一操作编号重提：第二次起按路由记；编号本身不出现在汇总里', () => {
    const key = '0b6c2d0e-5d55-4b8e-9a39-1f7c0f6f1a11';
    for (let i = 0; i < 3; i++) recordResponse({ method: 'POST', route: '/api/recharges', status: 200, ms: 5, body: { idempotencyKey: key } }, now);
    recordResponse({ method: 'POST', route: '/api/recharges', status: 200, ms: 5, body: { clientKey: 'another-key-1234' } }, now);
    const s = opsMemorySummary(24, now);
    expect(s.resubmitRoutes).toEqual([{ route: 'POST /api/recharges', count: 2 }]);
    expect(JSON.stringify(s)).not.toContain(key);
  });

  it('只算窗口里的小时；超过 48 小时的丢掉', () => {
    recordResponse({ method: 'GET', route: '/api/a', status: 200, ms: 1 }, now - 50 * 3_600_000);
    recordResponse({ method: 'GET', route: '/api/a', status: 200, ms: 1 }, now - 5 * 3_600_000);
    recordResponse({ method: 'GET', route: '/api/a', status: 200, ms: 1 }, now);
    expect(opsMemorySummary(1, now).totals.requests).toBe(1);
    expect(opsMemorySummary(24, now).totals.requests).toBe(2);
    expect(opsMemorySummary(48, now).totals.requests).toBe(2);
  });

  it('页面报错按「报错信息 + 页面」聚合，手机号打码、去掉查询参数', () => {
    recordClientError('找不到会员 13912345678', '/frontdesk?member=1', now);
    recordClientError('找不到会员 13912345678', '/frontdesk', now);
    recordClientError('Cannot read properties of undefined', '/admin/rooms', now);
    const s = opsMemorySummary(24, now);
    expect(s.clientErrors[0]).toEqual({ message: '找不到会员 139****5678', path: '/frontdesk', count: 2 });
    expect(JSON.stringify(s)).not.toContain('13912345678');
  });
});

test('推送', async ({ step }) => {
  await step('没配凭据：不查库、不报错、不发请求，返回未推送的原因', async () => {
    let called = 0;
    const res = await pushProbeReport(
      async () => {
        throw new Error('不应当生成报表');
      },
      {},
      async () => {
        called += 1;
        return { json: async () => ({}) };
      },
    );
    expect(res).toEqual({ pushed: false, reason: '没配 FEISHU_APP_ID、FEISHU_APP_SECRET、YUZU_PROBE_BITABLE、YUZU_PROBE_TABLE' });
    expect(called).toBe(0);
  });
  await step('配齐了：先取 tenant_access_token 再写一行；字段都是次数与文字', async () => {
    const report = emptyReport();
    let built = 0;
    const calls: { url: string; body: any }[] = [];
    const res = await pushProbeReport(
      async () => {
        built++;
        return report;
      },
      { FEISHU_APP_ID: 'a', FEISHU_APP_SECRET: 'b', YUZU_PROBE_BITABLE: 'app1', YUZU_PROBE_TABLE: 'tbl1' },
      async (url, init) => {
        calls.push({ url, body: JSON.parse(String(init.body)) });
        return { json: async () => (url.includes('tenant_access_token') ? { code: 0, tenant_access_token: 't' } : { code: 0, data: {} }) };
      },
    );
    expect(res).toEqual({ pushed: true });
    expect(built).toBe(1);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.url).toContain('/bitable/v1/apps/app1/tables/tbl1/records');
    expect(calls[1]!.body.fields).toEqual(probeRecord(report, formatProbeReport(report)));
  });
  await step('飞书报错：抛出来（由调用方记日志），消息里不带凭据', async () => {
    await expect(
      pushProbeReport(
        async () => emptyReport(),
        { FEISHU_APP_ID: 'id-secret', FEISHU_APP_SECRET: 'sec-secret', YUZU_PROBE_BITABLE: 'a', YUZU_PROBE_TABLE: 't' },
        async () => ({
          json: async () => ({ code: 99991663, msg: 'invalid' }),
        }),
      ),
    ).rejects.toThrow(/飞书接口.*99991663/);
  });
});
