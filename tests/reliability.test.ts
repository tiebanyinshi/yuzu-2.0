// 可靠性清单（scripts/reliability.mjs、scripts/reliability.config.mjs，docs/VERIFICATION.md 第 3 节）。不要数据库。
// 核对的是两件事：① 触发条件该命中的命中、不该命中的不命中（检查本身也要测）；② 清单不烂——每条有来源，提到的路径、函数、部件在仓库里还在。
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { test } from './steps';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import * as budgetModule from '../scripts/review-budget.mjs';
// @ts-expect-error 同上
import { RELIABILITY } from '../scripts/reliability.config.mjs';
// @ts-expect-error 同上
import * as reliabilityModule from '../scripts/reliability.mjs';
// @ts-expect-error 同上
import { matchGlob } from '../scripts/plan-rules.mjs';

interface Item {
  id: string;
  title: string;
  line: string;
  paths?: string[];
  except?: string[];
  added?: RegExp[];
  changed?: Record<string, RegExp>;
  newFile?: boolean;
  comments?: boolean;
  check: string;
  source: string;
}
interface Change {
  path: string;
  patch?: string;
  status?: string;
  untracked?: boolean;
}
interface Match {
  item: Item;
  hits: { path: string; line?: number }[];
  files: number;
}
const r = reliabilityModule as {
  MAX_HITS: number;
  addedLines: (patch?: string) => { n: number; text: string }[];
  isNewFile: (file: Change) => boolean;
  isCommentLine: (text: string) => boolean;
  matchItems: (files: Change[], items?: Item[]) => Match[];
  describeHits: (m: Match) => string;
  renderText: (m: Match[]) => string;
  renderMarkdown: (m: Match[]) => string;
};
const items = RELIABILITY as Item[];
const ROOT = resolve(__dirname, '..');

/** 一个文件加了这几行（没跟踪的新文件的样子：整份内容每行前面加 +） */
const plus = (path: string, ...lines: string[]): Change => ({ path, patch: lines.map((l) => `+${l}`).join('\n'), status: 'modified' });
const ids = (files: Change[]) => r.matchItems(files).map((m) => m.item.id);

test('读改动', async ({ step }) => {
  await step('git diff（带文件头与 @@）：只要新增的行，行号是新文件里的', () => {
    const patch = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 111..222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -10,2 +10,3 @@ function x() {',
      '-const a = 1;',
      '+const a = 2;',
      '+const b = 3;',
      '@@ -40,0 +42 @@',
      '+const c = 4;',
    ].join('\n');
    expect(r.addedLines(patch)).toEqual([
      { n: 10, text: 'const a = 2;' },
      { n: 11, text: 'const b = 3;' },
      { n: 42, text: 'const c = 4;' },
    ]);
  });
  await step('GitHub 接口的 patch（带上下文行）：上下文行占行号、不算新增', () => {
    const patch = ['@@ -1,3 +1,4 @@', ' line1', '+added', ' line2', '-gone', '+again'].join('\n');
    expect(r.addedLines(patch)).toEqual([
      { n: 2, text: 'added' },
      { n: 4, text: 'again' },
    ]);
  });
  await step('没跟踪的新文件（整份内容每行前面加 +）：从第 1 行数；没有 patch（太大的文件）不出错', () => {
    expect(r.addedLines('+a\n+b')).toEqual([
      { n: 1, text: 'a' },
      { n: 2, text: 'b' },
    ]);
    expect(r.addedLines(undefined)).toEqual([]);
  });
  await step('认得出新文件：接口的 status、git 的文件头、没跟踪的', () => {
    expect(r.isNewFile({ path: 'a', status: 'added' })).toBe(true);
    expect(r.isNewFile({ path: 'a', status: 'modified', patch: '+x' })).toBe(false);
    expect(r.isNewFile({ path: 'a', patch: 'diff --git a/a b/a\nnew file mode 100644\n--- /dev/null\n+++ b/a\n@@ -0,0 +1 @@\n+x' })).toBe(true);
    expect(r.isNewFile({ path: 'a', patch: 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n+y' })).toBe(false);
    expect(r.isNewFile({ path: 'a', patch: '+整份内容\n+第二行' })).toBe(true);
  });
});

describe('命中规则', () => {
  const only = (item: Partial<Item>): Item[] => [{ id: 'T01', title: '测', line: '主线', check: '核对', source: '来源', ...item }];

  test('按路径与例外匹配规则', async ({ step }) => {
    await step('路径要对上、例外的不算；只写了路径的改到就算', () => {
      const list = only({ paths: ['src/server/**'], except: ['src/server/migrations/**'] });
      expect(r.matchItems([plus('src/server/modules/a.ts', 'x')], list)).toHaveLength(1);
      expect(r.matchItems([plus('src/server/migrations/900_a.sql', 'x')], list)).toHaveLength(0);
      expect(r.matchItems([plus('src/client/a.tsx', 'x')], list)).toHaveLength(0);
    });

    await step('写了 added 的：新增的行里有才算，删掉的行、整行注释不算；位置带行号', () => {
      const list = only({ paths: ['src/**'], added: [/危险写法\(/] });
      const patch = ['@@ -5,2 +5,3 @@', '-危险写法(1)', '+// 以前这里是 危险写法(1)', '+安全写法(1)', '+  危险写法(2)'].join('\n');
      const [m] = r.matchItems([{ path: 'src/a.ts', patch }], list);
      expect(m!.hits).toEqual([{ path: 'src/a.ts', line: 7 }]);
      expect(r.matchItems([{ path: 'src/a.ts', patch: '@@ -5 +5 @@\n-危险写法(1)\n+// 危险写法(1)' }], list)).toHaveLength(0);
      // comments: true 的条目连注释也看（密钥、待确认的规则）
      expect(r.matchItems([{ path: 'src/a.ts', patch: '+// 危险写法(1)' }], only({ comments: true, added: [/危险写法\(/] }))).toHaveLength(1);
      for (const line of ['// a', '  /* a', ' * a', '-- a', '# a']) expect(r.isCommentLine(line)).toBe(true);
      for (const line of ['const a = 1; // 行尾注释不算整行注释', 'a-- ', 'x * y']) expect(r.isCommentLine(line)).toBe(false);
    });
  });

  it('newFile 的只认新加的文件；删掉的文件什么都不命中', () => {
    const list = only({ paths: ['tests/**/*.test.ts'], newFile: true });
    expect(r.matchItems([{ path: 'tests/a.test.ts', status: 'added', patch: '@@ -0,0 +1 @@\n+x' }], list)).toHaveLength(1);
    expect(r.matchItems([{ path: 'tests/a.test.ts', status: 'modified', patch: '@@ -1 +1 @@\n-x\n+y' }], list)).toHaveLength(0);
    expect(r.matchItems([{ path: 'tests/a.test.ts', status: 'removed', patch: '@@ -1 +0,0 @@\n-x' }], only({ paths: ['tests/**'] }))).toHaveLength(0);
  });

  it('位置最多列几处，多的写个数；一个文件都没命中就没有这一条', () => {
    const list = only({ added: [/x/] });
    const [m] = r.matchItems([plus('a.ts', 'x', 'x', 'x', 'x', 'x'), plus('b.ts', 'y')], list);
    expect(m!.files).toBe(1);
    expect(r.describeHits(m!)).toBe('a.ts:1、a.ts:2、a.ts:3 等 5 处');
    expect(r.matchItems([plus('b.ts', 'y')], list)).toEqual([]);
  });
});

describe('清单里的触发条件（该命中的命中，不该命中的不命中）', () => {
  const cases: [string, string, string, boolean][] = [
    // 写接口
    ['R01', 'src/server/modules/dishes.ts', "  app.post('/api/dishes', { preHandler: guard('dish.manage') }, async (req) => {", true],
    ['R01', 'src/server/modules/dishes.ts', "  app.get('/api/dishes', { preHandler: guard() }, async (req) => {", false],
    ['R01', 'src/server/migrations/900_a.sql', "app.post('/api/x'", false],
    // 加锁
    ['R03', 'src/server/modules/wallet.ts', '    const [m] = await tx`SELECT * FROM members WHERE id = ${id} FOR UPDATE`;', true],
    ['R03', 'src/server/modules/frontdesk/checkout.ts', '    await lockVisit(tx, visitId);', true],
    ['R03', 'src/server/modules/wallet.ts', '    const blocked = isLocked(member);', false],
    ['R04', 'src/server/modules/frontdesk/checkout.ts', '    await lockPaymentShift(tx, actor.id);', true],
    // 账本只追加
    ['R05', 'src/server/modules/wallet.ts', '    await tx`UPDATE ledger_entries SET amount_cents = ${n} WHERE id = ${id}`;', true],
    ['R05', 'src/server/modules/wallet.ts', '    await tx`INSERT INTO ledger_entries ${tx(row)}`;', false],
    // 钱
    ['R06', 'src/server/modules/inventory/material-import.ts', '  const cents = Number(m[1]) * 100 + Number(frac.slice(0, 2));', true],
    ['R06', 'src/shared/bill-adjust.ts', 'export const discountAmountOf = (base: number, rateBp: number): number => base - Math.round((base * rateBp) / 10000);', true],
    ['R06', 'src/client/features/x/A.tsx', '  const width = Math.round(el.clientWidth / 2);', false],
    // 事务里的对外调用：调用方才算，客户端本身不算；共用常量不算
    ['R08', 'src/server/modules/vouchers.ts', "import { verifyVoucher } from '../integrations/platform-voucher';", true],
    ['R08', 'src/server/modules/notice.ts', "import { WECOM_DELAY } from '@shared/wecom';", false],
    ['R08', 'src/server/integrations/platform-voucher.ts', '  const res = await fetch(url);', false],
    // 页面的写请求
    ['R14', 'src/client/features/dining/DiningPage.tsx', "    await api.post('/api/dining/orders', body);", true],
    ['R14', 'src/client/features/dining/DiningPage.tsx', "    const rows = await api.get('/api/dining/orders');", false],
    // #1186 请求层等待期间也占用写入，重试前复核时限。普通读取与页面里的同名计数不算。
    ['R14', 'src/client/lib/api.ts', 'if (write) writesInFlight += 1;', true],
    ['R14', 'src/client/lib/api.ts', 'if (rejection && elapsed() > RESEND_BUDGET_MS) throw rejection;', true],
    ['R14', 'src/client/lib/api.ts', 'const rtt = Math.round(performance.now() - started);', false],
    ['R14', 'src/client/lib/autoRefresh.ts', 'writesInFlight: pendingWrites(),', false],
    // #1058 查回期间本机原单可能已变。只改引导文案的 #1191 不算。
    ['R15', 'src/client/features/frontdesk/pending.tsx', 'const retry = current && current.createdAt === op.createdAt && checkinRetry(current);', true],
    ['R15', 'src/client/lib/pendingStorage.ts', 'if (!writable) return false;', true],
    ['R15', 'src/client/lib/pendingStorage.ts', 'const saved = match(op);', true],
    ['R15', 'src/client/lib/pendingStorage.ts', "export const PENDING_STORAGE_HELP = '本机无法保存记录。';", false],
    ['R15', 'src/client/features/dining/DiningPage.tsx', 'const saved = match(op);', false],
    // #1195 的旧恢复路径与修复，另外覆盖旧回应、在途检查。校时、一般订阅和注释不算。
    ['R45', 'src/client/lib/connection.ts', 'rqSetOnline?.(true);', true],
    ['R45', 'src/client/lib/connection.ts', 'pending.timer = null;', true],
    ['R45', 'src/client/lib/connection.ts', "if (pendingReconnect !== pending || snap.state !== 'online') return;", true],
    ['R45', 'src/client/lib/connection.ts', 'if (sentSeq !== undefined && sentSeq !== signalSeq) return;', true],
    ['R45', 'src/client/lib/connection.ts', 'if (probing) return opts.fresh ? probing.then(() => probe()) : probing;', true],
    ['R45', 'src/client/lib/connection.ts', "if (snap.state === 'online') void probe({ fresh: true });", false],
    ['R45', 'src/client/lib/connection.ts', 'markReachable(reply, rtt);', false],
    ['R45', 'src/client/lib/connection.ts', 'return useSyncExternalStore(subscribeConnection, () => snap);', false],
    ['R45', 'src/client/lib/connection.ts', '// scheduleReconnect();', false],
    ['R45', 'src/client/lib/livePoll.ts', 'scheduleReconnect();', false],
    // 部件：打印页是纸，不算屏幕
    ['R16', 'src/client/features/dining/DiningPage.tsx', '      <input type="number" value={qty} />', true],
    ['R16', 'src/client/features/print/CheckoutPrintPage.tsx', '      <p className="text-[11px]">', false],
    ['R17', 'src/client/features/dining/KitchenTab.tsx', '    const t = setInterval(load, 5000);', true],
    ['R18', 'src/client/features/dining/DiningPage.tsx', '    <div className="h-screen overflow-hidden">', true],
    ['R18', 'src/client/features/dining/DiningPage.tsx', '    <div className="h-dvh overflow-hidden">', false],
    // 读卡：只认读卡速度的打字，人手打字与普通按键不算
    ['R28', 'e2e/frontline-frontdesk.spec.ts', '    await page.keyboard.type(uid, { delay: 8 });', true],
    ['R28', 'e2e/frontline-frontdesk.spec.ts', '    await page.keyboard.type(uid, { delay });', true],
    ['R28', 'e2e/frontline-frontdesk.spec.ts', '    await page.keyboard.type(text, { delay: HAND_DELAY });', false],
    ['R28', 'e2e/frontline-frontdesk.spec.ts', '    await page.keyboard.type(code, { delay: 40 });', false],
    ['R28', 'e2e/frontline-frontdesk.spec.ts', "    await page.keyboard.press('Enter');", false],
    ['R28', 'e2e/card-reader.ts', '    await page.keyboard.type(uid, { delay: 8 });', false],
    ['R27', 'e2e/dining.spec.ts', '    await page.waitForTimeout(500);', true],
    // 按「今天」查：取营业日、拿 today 当起止的才算；只用来显示的 today 不算，src 里的不算
    ['R40', 'tests/room-desk.test.ts', "  const today = (await api(ctx.app, ctx.clerk, 'GET', '/api/business-day')).body.today as string;", true],
    ['R40', 'tests/dining-ledger.test.ts', "    const r = await api(ctx.app, ctx.owner, 'GET', `/api/dining/ledger?from=${today}&to=${today}`);", true],
    ['R40', 'tests/room-desk.test.ts', '  const q = new URLSearchParams({ kind, from: today, to: today });', true],
    ['R40', 'tests/cashier-cx73-74.test.ts', "    const r = await api(ctx.app, ctx.owner, 'GET', `/api/reports/manual-epay/export?date=${today}`);", true],
    ['R40', 'tests/shift-report.test.ts', '    const r = await report({ date: today });', true],
    ['R40', 'e2e/room-center.spec.ts', "  await page.goto('/api/business-day');", true],
    ['R40', 'tests/platform-redemptions.test.ts', '  expect(r).toMatchObject({ businessDate: today });', true],
    ['R40', 'tests/mp-recharge-quota.test.ts', '  const today = await mpToday(ctx.sql, ctx.config.timezone);', true],
    ['R40', 'tests/ai.test.ts', '  today = businessDateOf(new Date(), ctx.config.timezone, s.businessDayStartHour);', true],
    ['R40', 'tests/ai.test.ts', '    const at = businessDateOf(new Date(Date.parse(`${date}T12:00:00+08:00`)), tz, 6);', false],
    ['R40', 'tests/room-desk.test.ts', '  expect(row.day).toBe(today);', false],
    ['R40', 'src/server/auth/routes.ts', "  app.get('/api/business-day', { preHandler: sessionOnly }, async () => {", false],
    // 预约定在「现在 + 几小时」：夜里跑落到营业时段外；定在明天固定时刻的不算
    ['R40', 'tests/tech-mobile.test.ts', '    const startsAt = new Date(Date.now() + 2 * 3600_000).toISOString();', true],
    ['R40', 'e2e/target-devices.spec.ts', '      startsAt: new Date(Date.now() + 3_600_000).toISOString(),', true],
    ['R40', 'tests/tech-mobile.test.ts', '    const startsAt = new Date(businessDayStart(tomorrow, ctx.config.timezone, 0).getTime() + 14 * 3600_000).toISOString();', false],
    ['R40', 'e2e-canteen/terminal.spec.ts', "      m.meal === 'lunch' ? { ...m, enabled: true, start: '00:00', end: '23:59' } : { ...m, enabled: false },", true],
    ['R40', 'tests/pinyin-initials.test.ts', "    expect(parseClock('23:59')).toBe(1439);", false],
    // 给技师上牌：后面派钟时碰上营业日切换就算「今天还没上牌」（#925）；src 里的上牌不算
    ['R40', 'e2e/frontline-rooms.spec.ts', "  if (t.state !== 'on') await send(page, 'post', `/api/clockroom/technicians/${t.id}/state`, { action: 'sign_in' });", true],
    ['R40', 'tests/clockroom.test.ts', '    await api(ctx.app, ctx.owner, \'POST\', `/api/clockroom/technicians/${id}/state`, { action: "sign_in" });', true],
    ['R40', 'src/client/features/clockroom/actions.ts', "  return post(`/api/clockroom/technicians/${id}/state`, { action: 'sign_in' });", false],
    // 按钟点跳过的用例（#888）：CI 汇总不认跳过；按设备尺寸、按环境跳过的不算
    ['R40', 'tests/mp-allinpay-recharge.test.ts', "  it.skipIf(nearMidnight)('当天整笔：走撤销，不用等 5 分钟', async () => {", true],
    ['R40', 'e2e/oa-attendance.spec.ts', "    test.skip(minute < 31, '零点半以前今天还没有已经结束的班');", true],
    ['R40', 'e2e/item-room-groups.spec.ts', "  test.skip(info.project.name !== '门店电脑', '会改项目分类（做完还原），只在门店电脑尺寸跑一次');", false],
    ['R40', 'e2e/price-catalog.spec.ts', "  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会改价目表，只在门店电脑尺寸执行一次');", false],
    ['R40', 'tests/blob-store.test.ts', "  it.skipIf(process.getuid?.() === 0)('YUZU_BLOB_DIR 没有写权限：启动报错', async () => {", false],
    // 还没定的经营规则：不认「结果待确认」
    ['R32', 'src/shared/tunables.ts', '  // 待店主确认：超时费按 30 分钟一档', true],
    ['R32', 'src/client/lib/api.ts', '  /** 本机的待确认记录可以删，表单留着 */', false],
    // 从审查记录里归出来的
    ['R33', 'src/server/modules/room-center-ops.ts', '  return sql.begin(async (tx) => {', true],
    ['R34', 'src/server/modules/dining.ts', "    if (served > 0) throw conflict('ALREADY_SERVED', '已上的不能撤');", true],
    ['R35', 'src/server/modules/canteen/terminals.ts', '      SELECT COUNT(*) AS n FROM canteen_checkins WHERE day = ${day}', true],
    ['R36', 'src/client/features/frontline/cashierDeskPrepay.ts', '  const payable = total - prepaidCents;', true],
    ['R36', 'src/client/features/dining/DiningPage.tsx', '  const payable = total - prepaidCents;', false],
    ['R37', 'src/client/features/frontline/orderDeskCart.ts', '    setDraft(empty);', true],
    // 挂账时折成 0、结账时再定收不收：新的自动折扣、读规则与明细的入口
    ['R39', 'src/server/modules/dining-meals.ts', "    await insertAutoDiscount(tx, { lineId, billId, amount, rule: 'buffet' });", true],
    ['R39', 'src/server/modules/frontdesk/checkout.ts', '    const pickCtx = await loadTicketPick(tx, ids, deps.config.timezone);', true],
    ['R39', 'src/server/modules/dining-meals.ts', '  const rules = await loadDiningRules(db);', false],
    // 每分钟的任务：新写的按店跑、新的扫描函数
    ['R38', 'src/server/modules/frontdesk/overtime.ts', '  await forEachStore(deps.sql, async () => {', true],
    ['R38', 'src/server/modules/bonus.ts', 'export async function sweepExpiredBonus(deps: Deps, at: Date = new Date()): Promise<number> {', true],
    ['R38', 'src/server/modules/bonus.ts', '  const due = await dueMembers(deps);', false],
    // 列表只列在用的：页面上新加「显示已删除」的勾、默认列出停用的
    ['R41', 'src/client/features/admin/CatalogTab.tsx', '  const [showDeleted, setShowDeleted] = useState(false);', true],
    ['R41', 'src/client/features/admin/PriceCatalogPane.tsx', '              {!e.active && <Badge>已停用</Badge>}', true],
    ['R41', 'src/server/modules/catalog.ts', "  const showDeleted = q.all === '1';", false],
    // 交给门店系统核对的时刻：本机记下的时刻转成 ISO 交上去（饭堂终端的扫到时间、平台核销时间）；本机存待核对的创建时间不算
    [
      'R42',
      'src/client/features/canteen-terminal/CanteenTerminalPage.tsx',
      "      const result = await api.post<CheckinResult>('/api/canteen-terminal/checkins', { clientKey: p.clientKey, code: p.code, scannedAt: new Date(p.at).toISOString() });",
      true,
    ],
    ['R42', 'src/client/features/platform/PlatformPage.tsx', '        body: { clientKey: key, platform, code, redeemedAt: new Date(at).toISOString() },', true],
    ['R42', 'src/client/features/flows/useOperation.ts', '    const op: PendingOp = { ...meta, key, type: spec.type, url: spec.url, body, createdAt: new Date().toISOString() };', false],
    ['R42', 'src/server/modules/canteen/terminals.ts', '  return { terminal, scannedAt: new Date(nowMs).toISOString() };', false],
    // 算哪一天、几点：营业日 / 自然日、门店时区、SQL 截日子、UTC 零点的日期加减；迁移不算，只取时刻不算
    ['R43', 'src/server/modules/benefits.ts', '  const day = businessDateOf(at, deps.config.timezone, startHour);', true],
    ['R43', 'src/server/modules/ledger.ts', '    WHERE (created_at AT TIME ZONE ${tz})::date = ${day}', true],
    ['R43', 'src/client/features/govflow/ExpensePages.tsx', '  const today = storeToday();', true],
    ['R43', 'src/shared/labels.ts', '  return date.toISOString().slice(0, 10);', true],
    ['R43', 'src/server/migrations/901_x.sql', "  WHERE (created_at AT TIME ZONE 'Asia/Shanghai')::date = d", false],
    ['R43', 'src/server/modules/ledger.ts', '  const at = new Date().toISOString();', false],
    // 价格、名称、上下架的读写登记：改了登记表、领域表就要逐个核对；只改用它们的页面不算
    ['R44', 'scripts/data-consumers.config.mjs', "      'src/server/modules/dishes.ts': 'UPDATE name price',", true],
    ['R44', 'src/client/lib/queryDomains.ts', "    ['admin', 'new-prices'],", true],
    ['R44', 'src/client/features/admin/CatalogTab.tsx', "    invalidateDomain(qc, 'prices');", false],
  ];
  // 同一条规则的正反例一起跑，保留每行原名，按编号仍能单独复现。规则本身消失时，反例也不能误过。
  const byRule = new Map<string, typeof cases>();
  for (const row of cases) {
    const [id] = row;
    if (!byRule.has(id)) byRule.set(id, []);
    byRule.get(id)!.push(row);
  }
  for (const [id, samples] of byRule) {
    const rule = items.find((item) => item.id === id);
    test(`${id} ${rule?.title ?? '找不到规则'}`, async ({ step }) => {
      expect(rule, id).toBeDefined();
      for (const [, path, line, expected] of samples) {
        await step(`${id} ${path}：${line}`, () => {
          expect(ids([plus(path, line)]).includes(id)).toBe(expected);
        });
      }
    });
  }

  it('只删保护也提醒，替换时优先定位新行，忽略上下文与整行注释', () => {
    const path = 'src/client/lib/connection.ts';
    const api = 'src/client/lib/api.ts';
    const files = [
      { path, patch: '@@ -95 +116 @@ function markUpgrading(remaining: number) {\n-    rqSetOnline?.(false);\n+    pauseQueries();' },
      { path: api, patch: '@@ -140 +139,0 @@\n-  if (rejection && elapsed() > RESEND_BUDGET_MS) throw rejection;' },
    ];
    expect(r.matchItems(files).map((m) => [m.item.id, m.hits])).toEqual([
      ['R14', [{ path: api }]],
      ['R45', [{ path, line: 116 }]],
    ]);
    expect(ids([{ path, patch: '@@ -146 +145,0 @@\n-  scheduleReconnect();' }])).toEqual(['R45']);
    expect(ids([{ path, patch: '@@ -4,2 +4 @@\n-// pauseQueries();\n   scheduleReconnect();' }])).toEqual([]);
  });

  it('新文件类的条目', () => {
    const added = (path: string): Change => ({ path, status: 'added', patch: '@@ -0,0 +1 @@\n+x' });
    expect(ids([added('src/server/migrations/901_x.sql')])).toContain('R10');
    expect(ids([added('e2e/new-module.spec.ts')])).toContain('R29');
    expect(ids([added('tests/new-rule.test.ts')])).toContain('R30');
    expect(ids([plus('tests/old.test.ts', 'x')])).not.toContain('R30');
    // 验证体系自己：改到测试计划、清单、verify、CI 都要过「CI 本身」这一条
    for (const path of ['.github/workflows/ci.yml', 'scripts/test-plan.config.mjs', 'scripts/reliability.config.mjs', 'scripts/verify.mjs', 'scripts/ci/e2e-lanes.mjs'])
      expect(ids([plus(path, 'x')])).toContain('R31');
    expect(ids([plus('.github/pull_request_template.md', 'x')])).not.toContain('R31');
  });

  it('只改文档、只改文案：一条都不命中', () => {
    expect(ids([plus('docs/ROADMAP.md', '新的一行'), plus('CHANGELOG.md', '## 8.3.90')])).toEqual([]);
    expect(ids([plus('src/client/features/dining/DiningPage.tsx', '      <p>已下单</p>')])).toEqual([]);
  });
});

describe('清单本身不烂', () => {
  const LINES = ['主线', '小程序线', '员工小程序线', '前端线', '附件库外线', '测试会话'];
  const repoFiles: string[] = [];
  for (const dir of ['.github', 'scripts', 'src', 'e2e', 'e2e-canteen', 'tests', 'docs']) {
    for (const f of readdirSync(resolve(ROOT, dir), { recursive: true })) repoFiles.push(`${dir}/${String(f).split('\\').join('/')}`);
  }
  for (const f of readdirSync(ROOT)) repoFiles.push(String(f));
  const pathExists = (token: string) => {
    const bare = token.replace(/\/$/, '');
    return repoFiles.some((f) => f === bare || f.endsWith(`/${bare}`) || f.startsWith(`${bare}/`) || ['.ts', '.tsx', '.mjs'].some((ext) => f === bare + ext || f.endsWith(`/${bare}${ext}`)));
  };
  /** 反引号里的词：像路径的、像名字的；带省略号、通配符、空格、符号的（示例写法）不查 */
  const tokens = (text: string) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]!).filter((t) => !/[…*<>\s=[\]]/.test(t));
  const isPath = (t: string) => t.includes('/') || /^[\w-]+\.(ts|tsx|sql|mjs|md|json|sh)$/.test(t);

  test('编号、触发路径和核对依据', async ({ step }) => {
    await step('编号不重复、每条都有标题、归属、要核对什么、来源；触发条件至少有一样', () => {
      expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
      for (const item of items) {
        expect(item.id, item.id).toMatch(/^R\d{2}$/);
        expect(item.title.length, item.id).toBeGreaterThan(2);
        expect(LINES, item.id).toContain(item.line);
        expect(item.check.length, item.id).toBeGreaterThan(20);
        // 没有来源的不收：规则、事故或 PR
        expect(item.source, item.id).toMatch(/AGENTS\.md|docs\/|#\d+|店主/);
        expect(Boolean(item.paths || item.added || item.changed), item.id).toBe(true);
        const patterns = [...(item.added ?? []), ...Object.values(item.changed ?? {})];
        for (const re of patterns) expect(re, item.id).toBeInstanceOf(RegExp);
        // 带 g / y 的正则 test 有状态，同一行测两次结果不一样
        for (const re of patterns) expect(re.flags, item.id).not.toMatch(/[gy]/);
      }
    });
    await step('触发条件指的路径在仓库里还在（文件搬走、改名以后这里会红）', () => {
      for (const item of items) {
        for (const path of Object.keys(item.changed ?? {})) expect(repoFiles, item.id).toContain(path);
        for (const glob of item.paths ?? []) {
          // 新文件类的条目指的是目录
          const hit = repoFiles.some((f) => matchGlob(f, glob));
          expect(hit, `${item.id} 的路径 ${glob} 一个文件都对不上`).toBe(true);
        }
      }
    });
    await step('要核对的内容里提到的文件、函数、部件在仓库里搜得到（改名以后这里会红）', () => {
      const names: { word: string; reference: string }[] = [];
      const missing: string[] = [];
      for (const item of items) {
        for (const t of tokens(item.check)) {
          if (isPath(t)) {
            if (!pathExists(t)) missing.push(`${item.id} 路径 ${t}`);
          } else {
            const word = t.replace(/\(.*$/, '');
            if (/^[A-Za-z_][\w.-]*$/.test(word)) names.push({ word, reference: `${item.id} 名字 ${t}` });
          }
        }
        for (const t of tokens(item.source)) if (isPath(t) && !pathExists(t)) missing.push(`${item.id} 来源里的路径 ${t}`);
      }
      // 只查还没找到的名字。词里没有换行，逐个文件查与拼起来查等价，也不用常驻整仓源码。
      const pending = new Set(names.map((n) => n.word));
      for (const f of repoFiles) {
        if (!pending.size) break;
        if (!/\.(ts|tsx|mjs|sql|sh|yml|yaml)$/.test(f) || /(^|\/)reliability[.\w-]*$/.test(f)) continue;
        const source = readFileSync(resolve(ROOT, f), 'utf8');
        for (const word of pending) if (source.includes(word)) pending.delete(word);
      }
      for (const { word, reference } of names) if (pending.has(word)) missing.push(reference);
      expect(missing).toEqual([]);
    });
  });
});

describe('输出', () => {
  const matches = r.matchItems([plus('src/server/modules/dishes.ts', "  app.post('/api/dishes', { preHandler: guard('dish.manage') }, async (req) => {")]);

  test('终端结果与 PR 说明', async ({ step }) => {
    await step('终端：命中几条、每条在哪、要核对什么；没命中写明没命中', () => {
      const text = r.renderText(matches);
      expect(text).toContain(`命中 ${matches.length} 条`);
      expect(text).toContain('R01 新的写接口带操作编号');
      expect(text).toContain('src/server/modules/dishes.ts:1');
      expect(r.renderText([])).toContain('没有命中');
    });
    await step('PR 评论：没命中不占地方；有命中的接在名额评论后面，自己不含半角的审查口令', () => {
      expect(r.renderMarkdown([])).toBe('');
      const md = r.renderMarkdown(matches);
      expect(md).toContain('**R01 新的写接口带操作编号**');
      const b = budgetModule as { MARKER: string; renderBudget: (input: unknown) => string };
      const tier = { tier: 'standard', label: '标准', rounds: 2, maxRounds: 3, reasons: ['一般代码'] };
      const rounds = { outcomes: [], pending: false, reservedNative: true, used: 1 };
      const body = b.renderBudget({ tier, rounds, head: 'c'.repeat(40), checklist: md });
      expect(body.startsWith(b.MARKER)).toBe(true);
      expect(body).toContain('### 可靠性清单：这次改动命中');
      expect(body).not.toMatch(/@codex\s+review/i);
      // 没有清单时和原来一样
      expect(b.renderBudget({ tier, rounds, head: 'c'.repeat(40) })).not.toContain('可靠性清单');
    });
  });
});
