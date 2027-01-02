// 代码整洁检查（8.1.3，scripts/check-code.mjs）：三条规则各自认得出该认的、放得过该放的；小程序线的文件不查；
// 编译器没跑完（被信号终止、没有诊断却失败）不当成通过（Codex 验收 v8.1.12 报的那一条）
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import {
  apiLogoutInSpec,
  bareShellVarBeforeNonAscii,
  boardPutWithoutCancel,
  compilerIncomplete,
  compilerProblems,
  floatingQueries,
  inlineTypeImports,
  keyHitsWithoutCompare,
  lightButtonWithoutFill,
  nativeSelectWithBorder,
  runNode,
  scrollAreaWithoutPosition,
  selectionFallsToFirst,
  staleTechGrades,
  storeTimeProblems,
  tapWithoutPosition,
  unusedFindings,
  wrongTerms,
  // @ts-expect-error 脚本是 .mjs，没有类型声明（导入跨几行时写在 from 那一行的上面）
} from '../scripts/check-code.mjs';

describe('事务里没等结果的查询', () => {
  it('单独一句 tx`…`、tx.unsafe(…)、void tx`…` 都认出来；await、return、赋值、交给 Promise.all 的放过', () => {
    const code = `
      async function run(sql) {
        await sql.begin(async (tx) => {
          tx\`UPDATE a SET b = 1\`;
          void tx\`UPDATE a SET b = 2\`;
          tx.unsafe('SET LOCAL lock_timeout = 1');
          await tx\`UPDATE a SET b = 3\`;
          const rows = await tx\`SELECT 1\`;
          await Promise.all([tx\`SELECT 2\`, tx\`SELECT 3\`]);
          return tx\`SELECT 4\`;
        });
      }`;
    const found = floatingQueries('x.ts', code) as { line: number; text: string }[];
    expect(found.map((f) => f.text)).toEqual(['tx`…`', 'void tx`…`', 'tx.unsafe(…)']);
    expect(found.map((f) => f.line)).toEqual([4, 5, 6]);
  });
});

describe('只用到类型的导入', () => {
  it('import { type A, type B } 认出来（跨几行的也算）；import type、混着值的导入放过', () => {
    const code = [
      "import { type A, type B } from './x';",
      "import type { C } from './y';",
      "import { d, type E } from './z';",
      "import { type F } from '@shared/f';",
      'import {',
      '  type G,',
      '  type H,',
      "} from './g';",
    ].join('\n');
    expect((inlineTypeImports(code) as { line: number }[]).map((f) => f.line)).toEqual([1, 4, 5]);
  });
});

test('名词统一（8.1.15）', async ({ step }) => {
  await step('菜卖完写「沽清」：旧写法逐行报出来，新写法不报', () => {
    // 旧写法用转义拼出来，这份用例自己不被查到
    const old = '\u4f30\u6e05';
    const code = [`const a = '已${old}';`, "const b = '已沽清';", `// ${old}只管今天`].join('\n');
    const found = wrongTerms(code) as { line: number; text: string }[];
    expect(found.map((f) => f.line)).toEqual([1, 3]);
    expect(found[0]!.text).toContain('沽清');
  });
  await step('库存长期不动的写「久未出库」（店主 2026-12-13）：两种旧写法都逐行报出来，新写法不报', () => {
    // 两种旧写法（最早的、2026-12-09 定的）都用转义拼出来，这份用例自己不被查到
    const older = '\u5446\u6ede';
    const old = '\u5f85\u6ede';
    const code = [`const a = '${older}与周转';`, "const b = '久未出库与快过期';", `// 只看${old}的`, `const c = '${old}与效期';`].join('\n');
    const found = wrongTerms(code) as { line: number; text: string }[];
    expect(found.map((f) => f.line)).toEqual([1, 3, 4]);
    for (const f of found) expect(f.text).toContain('久未出库');
  });
  await step('供应链术语（店主 2026-12-13）：纳入库存的物料写「库存物料」、没录过的写「未录初始库存」；财务的期初、「接受管理」不误报', () => {
    const tracked = '\u53d7\u7ba1\u7269\u6599';
    const noOpening = '\u672a\u5efa\u671f\u521d';
    const code = [
      `const a = '还没有${tracked}';`,
      "const b = '还没有库存物料';",
      `const c = '3 项${noOpening}';`,
      "const d = '3 项未录初始库存';",
      "const e = '登记期初未付、会员期初导入';",
      "const f = '不接受管理员代办';",
    ].join('\n');
    const found = wrongTerms(code) as { line: number; text: string }[];
    expect(found.map((f) => f.line)).toEqual([1, 3]);
    expect(found[0]!.text).toContain('库存物料');
    expect(found[1]!.text).toContain('未录初始库存');
  });
});

describe('没用到的导入、变量、参数', () => {
  it('只留主线的；小程序线自己的目录、用例不算', () => {
    const out = [
      "src/client/a.tsx(1,10): error TS6133: 'x' is declared but its value is never read.",
      "src/server/modules/mp/coupon-center.ts(51,9): error TS6133: 'boundMember' is declared but its value is never read.",
      "tests/mp-member.test.ts(162,11): error TS6133: 'memberId' is declared but its value is never read.",
      'src/server/b.ts(3,1): error TS6192: All imports in import declaration are unused.',
      "src/server/c.ts(9,9): error TS2322: Type 'string' is not assignable to type 'number'.",
    ].join('\n');
    expect(unusedFindings(out)).toEqual([
      "src/client/a.tsx(1,10): error TS6133: 'x' is declared but its value is never read.",
      'src/server/b.ts(3,1): error TS6192: All imports in import declaration are unused.',
    ]);
  });
});

test('编译器没跑完不算通过', async ({ step }) => {
  type Result = { status: number | null; signal: string | null; code: string | null; output: string };
  const incomplete = compilerIncomplete as (r: Result) => string | null;
  const problems = compilerProblems as (r: Result) => string[];
  const run = runNode as (args: string[]) => Result;
  const UNUSED = "src/client/a.tsx(1,10): error TS6133: 'x' is declared but its value is never read.";
  const TYPE_ERROR = "src/server/c.ts(9,9): error TS2322: Type 'string' is not assignable to type 'number'.";

  await step('正常结束、或者带着诊断失败，都算跑完', () => {
    expect(incomplete({ status: 0, signal: null, code: null, output: '' })).toBeNull();
    expect(incomplete({ status: 2, signal: null, code: null, output: `${UNUSED}\n` })).toBeNull();
    expect(incomplete({ status: 1, signal: null, code: null, output: `${TYPE_ERROR}\n` })).toBeNull();
  });
  await step('被信号终止：没有输出、或者已经吐出一部分诊断，都算没跑完', () => {
    expect(incomplete({ status: null, signal: 'SIGKILL', code: null, output: '' })).toContain('SIGKILL');
    expect(incomplete({ status: null, signal: 'SIGABRT', code: null, output: 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory' })).toContain('SIGABRT');
    expect(incomplete({ status: null, signal: 'SIGTERM', code: null, output: `${UNUSED}\n` })).toContain('SIGTERM');
  });
  await step('输出超出缓冲被截断：说的是截断，不说成内存不够', () => {
    const cut = incomplete({ status: null, signal: 'SIGTERM', code: 'ENOBUFS', output: `${UNUSED}\n` });
    expect(cut).toContain('截断');
    expect(cut).not.toContain('内存');
  });
  await step('退出码不是 0 却没有诊断、根本没起来，都算没跑完', () => {
    expect(incomplete({ status: 137, signal: null, code: null, output: '' })).toContain('137');
    expect(incomplete({ status: 1, signal: null, code: null, output: "Error: Cannot find module 'typescript'" })).toContain('没有任何诊断');
    expect(incomplete({ status: null, signal: null, code: 'ENOENT', output: '' })).toContain('ENOENT');
  });
  await step('没跑完只报这一条；跑完了照常分成类型的错与没用到的，都没有就是空', () => {
    const killed = problems({ status: null, signal: 'SIGKILL', code: null, output: `${UNUSED}\n` });
    expect(killed).toHaveLength(1);
    expect(killed[0]).toContain('SIGKILL');
    expect(killed[0]).not.toContain('没用到的导入');

    const both = problems({ status: 2, signal: null, code: null, output: [UNUSED, TYPE_ERROR].join('\n') });
    expect(both).toHaveLength(2);
    expect(both[0]).toContain('TS2322');
    expect(both[1]).toContain('TS6133');

    expect(problems({ status: 0, signal: null, code: null, output: '' })).toEqual([]);
    // 小程序线的文件里有没用到的：编译器带着诊断失败（算跑完），主线这边没有要报的
    expect(problems({ status: 2, signal: null, code: null, output: "src/server/modules/mp/coupon-center.ts(51,9): error TS6133: 'boundMember' is declared but its value is never read." })).toEqual([]);
  });
  await step('真起一个子进程：被 SIGKILL 杀掉的、不带诊断就失败的，一路传到「有问题」', () => {
    const killed = run(['-e', "process.kill(process.pid, 'SIGKILL')"]);
    expect(killed.signal).toBe('SIGKILL');
    expect(killed.status).toBeNull();
    expect(problems(killed)).toHaveLength(1);

    const failed = run(['-e', 'process.exit(3)']);
    expect(failed).toMatchObject({ status: 3, signal: null });
    expect(problems(failed)[0]).toContain('退出码 3');

    const diagnosed = run(['-e', `console.log(${JSON.stringify(TYPE_ERROR)}); process.exit(2)`]);
    expect(diagnosed.status).toBe(2);
    expect(problems(diagnosed)[0]).toContain('类型检查本身有错');

    expect(problems(run(['-e', '']))).toEqual([]);
  });
});

describe('点按热区 .tap 带定位', () => {
  it('样式里有 tap 没有 relative / absolute / sticky / fixed 的认出来；带了的、英文句子里的 tap、em-tap 放过', () => {
    const code = [
      `<button className="tap flex min-h-[88px] w-full" />`,
      `<button className={cn('tap relative flex w-full', on && 'bg-pine')} />`,
      `<button className="tap sticky top-0 h-8" />`,
      `<button className="em-tap" />`,
      `const t = 'Browse the menu and tap + next to a dish';`,
      `<span className={\`tap grid size-9 \${x}\`} />`,
    ].join('\n');
    const found = tapWithoutPosition(code) as { line: number }[];
    expect(found.map((f) => f.line)).toEqual([1, 6]);
  });
});

describe('会滚动的内容区带定位（2026-12-20 后台「房间」滚到底外壳被推走、屏幕下面只剩底色）', () => {
  it('<main>、app-content 样式里会滚却没有 relative / absolute / sticky / fixed / @container 的认出来；带了的、不滚的、别的 div、只在宽屏带定位的照规则分开', () => {
    const code = [
      `<main className="scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto">`,
      `<main className="scroll-thin relative min-h-0 min-w-0 flex-1 overflow-y-auto">`,
      `<main className="@container flex min-h-0 flex-1 overflow-y-auto p-4 lg:overflow-hidden">`,
      `<div ref={content} className="scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto" data-testid="app-content">`,
      `<div className="max-h-96 overflow-y-auto">`,
      `<main className="min-h-dvh bg-paper px-5 py-10">`,
      `<main`,
      `  ref={area}`,
      `  className={cn('flex lg:relative lg:overflow-auto p-6', phone && 'items-start')}`,
      `>`,
      `<main className={cn('relative flex overflow-auto p-6', phone ? 'items-start' : 'items-center')}>`,
      `<div className="relative overflow-y-auto" data-testid="app-content">`,
    ].join('\n');
    const found = scrollAreaWithoutPosition(code) as { line: number }[];
    expect(found.map((f) => f.line)).toEqual([1, 4, 7]);
  });
});

describe('用例换账号先离开页面（2026-12-20 #894 全量 CI：warehouses 的下一个账号被送回上一个账号的页面）', () => {
  it("浏览器用例里直接写 '/api/auth/logout' 的行认出来（引号不论）；别的接口、只在注释里提到退出的放过", () => {
    const code = [
      `const logout = (page: Page) => page.request.post('/api/auth/logout');`,
      `await logoutByApi(page);`,
      `await api.post("/api/auth/logout");`,
      `await page.request.post('/api/auth/login', { data });`,
      `// 换账号前先退出（见 ./session）`,
      'await page.request.post(`/api/auth/logout`);',
      `await s('POST', '/api/staffmp/auth/logout', token, {});`,
    ].join('\n');
    const found = apiLogoutInSpec(code) as { line: number }[];
    expect(found.map((f) => f.line)).toEqual([1, 3, 6]);
  });
});

describe('浅色字、浅色描边的按钮写明底色（2026-12-09 饭堂终端「重新打开摄像头」在 QQ 浏览器上是白块）', () => {
  it('<button> 开标签里有 text-paper / border-paper / …-white 却没有 bg- 的认出来；写了底色（含条件里的、bg-transparent）、深色字、不是按钮的放过', () => {
    const code = [
      `<button className="tap relative h-14 rounded-xl border-2 border-paper/80 px-6 text-[20px] font-bold" data-testid="terminal-face-cam-retry">`,
      `<button className="tap relative h-14 rounded-xl bg-paper px-8 text-[20px] font-bold text-ink">`,
      `<button`,
      `  type="button"`,
      `  onClick={() => setOpen((n) => !n)}`,
      `  className={cn('flex items-center text-paper/60 hover:bg-white/6', on ? 'h-11' : 'size-11')}`,
      `>`,
      `<button className={cn('tap relative text-paper', on ? 'bg-pine' : 'bg-clay')}>`,
      `<button className="text-paper bg-transparent hover:text-white">`,
      `<button className="tap relative border border-line text-ink-2">`,
      `<Link className="tap relative text-paper/60" to="/x">`,
      `<span className="text-white">`,
    ].join('\n');
    const found = lightButtonWithoutFill(code) as { line: number }[];
    expect(found.map((f) => f.line)).toEqual([1, 3]);
  });
});

describe('自带边框的原生下拉（2026-12-11 店主截图库存页箭头错位）', () => {
  it('className 里有 border、没有 appearance-none 的 <select> 报出来；没写样式的、自己画箭头的、Select 部件放过', () => {
    const code = [
      '<select value={a} onChange={(e) => set(e.target.value)} className="h-9 rounded-md border border-line-strong bg-card">',
      '<select aria-label="凭证状态" value={v}>',
      '<select className="h-9 appearance-none rounded-full border bg-transparent">',
      '<Select className="h-9 w-36" value={b}>',
      "<select className={cn('h-9 rounded-md border', open && 'border-pine')}>",
    ].join('\n');
    const found = nativeSelectWithBorder(code) as { line: number }[];
    expect(found.map((f) => f.line)).toEqual([1, 5]);
  });
});

describe('用例里的技师等级（2026-12-08 main 红过一次）', () => {
  it('调 /api/admin/technicians 带的 grade 不在现在的等级里的报出来；现有的等级、别的接口里的 grade 放过', () => {
    const code = [
      "await api(app, owner, 'POST', '/api/admin/technicians', { techNo: '1', grade: 'standard' });", // 旧等级：这一行是要被认出来的样例
      "await api(app, owner, 'POST', '/api/admin/technicians', { techNo: '2', grade: 'professional' });",
      "await send(page, 'put', `/api/admin/technicians/${id}`, { grade: 'premium' });",
      "await api(app, owner, 'POST', '/api/other', { grade: 'standard' });",
    ].join('\n');
    const found = staleTechGrades(code, ['professional', 'premium']) as { line: number; text: string }[];
    expect(found.map((f) => f.line)).toEqual([1]);
    expect(found[0]!.text).toContain('standard');
    // 故意用旧等级的那一行写了「旧等级」的放过
    expect(staleTechGrades("await api(app, owner, 'POST', '/api/admin/technicians', { grade: 'standard' }); // 旧等级：核对被拒", ['professional'])).toEqual([]);
  });
});

describe('锁里按操作编号查到就返回、不核对内容（2026-12-09 验收 commission-confirm-concurrent-replay-different-amount）', () => {
  it('事务里只取一列、查到就 return 的报出来（数组下标与解构两种写法）；取了内容再比的、锁外的、没直接返回的放过', () => {
    const code = [
      'await sql.begin(async (tx) => {',
      '  const again = await tx<{ id: number }[]>`SELECT id FROM commission_call_reviews WHERE client_key = ${key}`;', // 原来的写法：要认出来
      '  if (again[0]) return Number(again[0].id);',
      '  const [done] = await tx<{ docId: number }[]>`SELECT doc_id FROM gf_payouts WHERE client_key = ${key}`;', // 要认出来
      '  if (done) {',
      '    return;',
      '  }',
      '  const [dup] = await tx<{ id: number; requestHash: string }[]>`SELECT id, request_hash FROM gf_docs WHERE client_key = ${key}`;',
      '  if (dup) return Number(dup.id);',
      '  const [p] = await tx<{ id: number }[]>`SELECT id FROM gf_docs WHERE client_key = ${key}`;',
      '  if (p && p.id !== 1) throw new Error();',
      '});',
      'const [o] = await sql<{ id: number }[]>`SELECT id FROM gf_docs WHERE client_key = ${key}`;',
      'if (o) return Number(o.id);',
    ].join('\n');
    const found = keyHitsWithoutCompare('x.ts', code) as { line: number; text: string }[];
    expect(found.map((f) => f.line)).toEqual([2, 4]);
    expect(found[0]!.text).toContain('commission_call_reviews');
    expect(found[1]!.text).toContain('doc_id');
  });
});

describe('门店的日期、钟点按门店时区与门店系统的钟（店主 2026-12-15「饭卡码一个都刷不上」，docs/CONVENTIONS.md 第 7 节）', () => {
  const lines = (rel: string, code: string) => storeTimeProblems(rel, code).map((f: { line: number }) => f.line);
  test('页面、服务端和 SQL 的时区规则', async ({ step }) => {
    await step('按进程、设备时区取钟点日子的拦下：服务端、共用、页面都一样', () => {
      expect(lines('src/server/modules/frontdesk/away-lock.ts', "const when = `到 ${String(until.getHours()).padStart(2, '0')}`;")).toEqual([1]);
      expect(lines('src/shared/room-center-1211.ts', 'const d = new Date(nowMs);\nd.setHours(h, m, 0, 0);')).toEqual([2]);
      expect(lines('src/client/components/RangeExport.tsx', 'return `${d.getFullYear()}-${d.getMonth() + 1}`;')).toEqual([1]);
      expect(lines('src/client/features/platform/PlatformPage.tsx', 'const x = d.getTime() - d.getTimezoneOffset() * 60_000;')).toEqual([1]);
      // UTC 的 getUTC… 与 getTime 不拦
      expect(lines('src/shared/labels.ts', 'd.setUTCDate(d.getUTCDate() + n);\nconst t = d.getTime();')).toEqual([]);
    });
    await step('拿 UTC 的日子当今天拦下；UTC 零点的日期加减放过', () => {
      expect(lines('src/server/modules/design.ts', 'const name = `字体 ${new Date().toISOString().slice(0, 10)}`;')).toEqual([1]);
      expect(lines('src/client/features/govflow/ExpensePages.tsx', 'const today = new Date(serverNowMs()).toISOString().slice(0, 10);')).toEqual([1]);
      expect(lines('src/shared/labels.ts', 'return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);')).toEqual([]);
      // UTC 的钟点写给人看（发给技师的「预计几点」差 8 小时，2026-12-31 试营业前排查）
      expect(lines('src/server/modules/bookings.ts', 'const startLabel = startsAt.toISOString().slice(11, 16);')).toEqual([1]);
      expect(lines('src/server/modules/bookings.ts', 'const at = startsAt.toISOString().slice(0, 19);')).toEqual([]);
    });
    await step('写死时区名、写死 +08:00 拼时刻拦下；缺省值所在的那一份放过', () => {
      expect(lines('src/server/modules/floorplans.ts', "export function f(timeZone = 'Asia/Shanghai') {}")).toEqual([1]);
      expect(lines('src/shared/business-date.ts', "export const DEFAULT_STORE_TIMEZONE = 'Asia/Shanghai';")).toEqual([]);
      expect(lines('src/server/modules/concierge/routes.ts', "const start = new Date(from + 'T00:00:00+08:00').toISOString();")).toEqual([1]);
      expect(lines('src/client/features/concierge/WorkspaceParts.tsx', 'return new Date(`${value}:00+08:00`).toISOString();')).toEqual([1]);
      // 提示文字里举的例子不拦
      expect(lines('src/server/modules/studio/index.ts', "z.iso.datetime({ message: '生效时间写成 2026-11-20T10:00:00+08:00 这样' })")).toEqual([]);
    });
    await step('日期钟点自己格式化的拦下，写没写 timeZone 都一样：Intl.DateTimeFormat、toLocale…String；公共函数所在的那一份放过', () => {
      const page = 'src/client/features/x/Page.tsx';
      expect(lines('src/client/features/concierge/Workspace.tsx', "new Intl.DateTimeFormat('zh-CN', {\n  month: 'long',\n  day: 'numeric',\n}).format(d)")).toEqual([1]);
      expect(lines('src/server/modules/devices.ts', "const f = new Intl.DateTimeFormat('zh-CN', { timeZone, hour: '2-digit' });")).toEqual([1]);
      expect(lines('src/shared/business-date.ts', 'f = new Intl.DateTimeFormat(locale, { ...options, timeZone });')).toEqual([]);
      expect(lines('src/server/cli.ts', 'console.log(`${new Date().toLocaleTimeString()} ${line}`);')).toEqual([1]);
      expect(lines('src/server/modules/orders.ts', "const t = new Date(iso).toLocaleString('zh-CN', { timeZone, hour12: false });")).toEqual([1]);
      expect(lines(page, "const day = d.toLocaleDateString('zh-CN');")).toEqual([1]);
      // 选项跨几行、对存在变量里的时刻调用，照样认
      expect(lines(page, "const t = d.toLocaleString('zh-CN', {\n  timeZone: tz,\n  hour12: false,\n});")).toEqual([1]);
      // 不带选项直接对 Date 调用：默认就是年月日加钟点
      expect(lines(page, 'const bare = new Date(v.publishedAt).toLocaleString();')).toEqual([1]);
    });
    await step('写数字的 toLocaleString、类型里的 Intl.DateTimeFormat 放过', () => {
      expect(lines('src/shared/money.ts', "const n = yuan.toLocaleString('en-US');\nconst m = (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });")).toEqual([]);
      expect(lines('src/client/lib/utils.ts', 'let f: Intl.DateTimeFormat;')).toEqual([]);
    });
    await step('服务端 SQL 的 current_date / now()::date 拦下（按数据库会话的时区）；页面里同名的字不算', () => {
      expect(lines('src/server/modules/inventory/docs.ts', '      AND d.doc_date >= current_date - 60')).toEqual([1]);
      expect(lines('src/server/modules/govflow/routes.ts', 'SELECT * FROM t WHERE day = now()::date')).toEqual([1]);
      expect(lines('src/server/modules/inventory/docs.ts', '      AND d.doc_date >= ${todayIn(tz)}::date - 60')).toEqual([]);
      expect(lines('src/client/features/x.tsx', "const label = 'current_date';")).toEqual([]);
    });
    await step('页面里把日子和钟点拼成一串直接 new Date 的拦下（按这台设备的时区，电脑时区不对预约就差几个钟头）；带 Z 的放过', () => {
      const page = 'src/client/features/bookings/TechBookingDialogs.tsx';
      expect(lines(page, 'const startsAt = new Date(`${day}T${time}:00`).toISOString();')).toEqual([1]);
      expect(lines(page, 'return new Date(`${date}T08:30`).getTime();')).toEqual([1]);
      expect(lines(page, 'const d = new Date(`${date}T00:00:00Z`);')).toEqual([]);
      expect(lines(page, 'const a = parseStoreWall(`${day}T${time}`);')).toEqual([]);
    });
    await step('页面拿本机的钟核对授权过没过期的拦下（电脑快 5 分钟，刚批下来的授权一律当成过期）；用门店系统的钟放过', () => {
      const page = 'src/client/features/frontline/CashierLineOps.tsx';
      expect(lines(page, 'const ok = !!grant && new Date(grant.expiresAt).getTime() > Date.now();')).toEqual([1]);
      expect(lines(page, 'const ok = !!grant && new Date(grant.expiresAt).getTime() > serverNowMs();')).toEqual([]);
      expect(lines('src/server/auth/grants.ts', 'if (new Date(g.expiresAt).getTime() < Date.now()) throw gone();')).toEqual([]);
    });
    await step('注释里提到的不算', () => {
      expect(lines('src/server/lib/dates.ts', '// 不用 getHours()、toISOString().slice(0, 10)\n * 写死 +08:00 的 new Date(x + "+08:00") 不行')).toEqual([]);
      expect(lines('src/server/lib/dates.ts', 'const a = 1; // new Date().toISOString().slice(0, 10) 是 UTC 的日子')).toEqual([]);
      expect(lines('src/server/lib/dates.ts', '// new Intl.DateTimeFormat() 每次新建一份\nconst b = 2; // d.toLocaleTimeString()')).toEqual([]);
    });
  });
});

describe('shell 脚本里 $变量名 紧挨非 ASCII 字符（2026-12-20 macOS bash 3.2 打门店安卓包报 unbound variable）', () => {
  it('「$KEYSTORE。」「$VERSION_NAME（」认出来；${KEYSTORE}、后面是空格或 ASCII 标点、注释行、\\$ 转义、$1 位置参数放过', () => {
    const code = [
      'echo "找不到发布密钥 $KEYSTORE。第一次出正式包才新建" >&2',
      'echo "=== 柚子门店 APK $VERSION_NAME（$VERSION_CODE · $ABI）==="',
      'echo "找不到发布密钥 ${KEYSTORE}。" >&2',
      'echo "=== APK ${VERSION_NAME}（$VERSION_CODE · ${ABI}）==="',
      '# 注释里写 $KEYSTORE。不展开',
      'echo "价格 \\$PRICE元"',
      'echo "第一个参数 $1（必填）"',
      'echo "$ENV_MODE: unknown"',
    ].join('\n');
    const found = bareShellVarBeforeNonAscii(code) as { line: number; text: string }[];
    expect(found.map((f) => f.line)).toEqual([1, 2, 2]);
    expect(found.map((f) => f.text)).toEqual(['$KEYSTORE。 写成 ${KEYSTORE}', '$VERSION_NAME（ 写成 ${VERSION_NAME}', '$ABI） 写成 ${ABI}']);
  });
});

describe('工位页写完放进看板先取消在路上的旧刷新（2027-01-01 内测复盘：旧的后到，把屏上盖回动作之前）', () => {
  const lines = (code: string) => (boardPutWithoutCancel(code) as { line: number }[]).map((f) => f.line);

  it('写完直接 setQueryData 又不重取的认出来；接着重取的、写了原因的、走 putFresh 的、注释里提到的放过', () => {
    expect(lines('const b = await api.post<KitchenBoard>(url);\nqc.setQueryData(kitchenKey, b);\nsay(b);')).toEqual([2]);
    expect(lines('qc.setQueryData<TablesBoard>(tablesKey, (b) => b && to(b));')).toEqual([1]);
    expect(lines('if (b) qc.setQueryData(clockroomKey, b);\nvoid boardQ.refetch();')).toEqual([]);
    expect(lines('qc.setQueryData(key, b);\nsetPicked(b.id);\nvoid qc.invalidateQueries({ queryKey: key });')).toEqual([]);
    expect(lines('// 直接放：刚取回来的，不是写完的结果\nqc.setQueryData(clockroomKey, next);')).toEqual([]);
    expect(lines('// 直接放：\nqc.setQueryData(clockroomKey, next);'), '没写原因的不放过').toEqual([2]);
    expect(lines('await putFresh(qc, kitchenKey, b);\n// 原来直接 qc.setQueryData(kitchenKey, b)')).toEqual([]);
  });
});

describe('工位页选中的没了不悄悄换成第一条（2027-01-01 内测复盘：接着按的键做到别的客人头上）', () => {
  const lines = (code: string) => (selectionFallsToFirst(code) as { line: number }[]).map((f) => f.line);

  it('find(选中的) ?? list[0]、按第几行取的认出来；写了原因的、不是选中的那种默认值放过', () => {
    expect(lines('const sel = list.find((t) => t.code === selCode) ?? list[0] ?? null;')).toEqual([1]);
    expect(lines('const d = hits[Math.min(hitCur, hits.length - 1)];')).toEqual([1]);
    expect(lines('// 退回第一条：台位的先后不变\nconst sel = spaces.find((s) => s.id === selId) ?? spaces[0] ?? null;')).toEqual([]);
    expect(lines('const cur = queues.find((q) => q.kind === kind) ?? queues[0] ?? null;')).toEqual([]);
    expect(lines('const sel = rows[picked.row] ?? null;')).toEqual([]);
  });
});
