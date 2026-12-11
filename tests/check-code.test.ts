// 代码整洁检查（8.1.3，scripts/check-code.mjs）：三条规则各自认得出该认的、放得过该放的；小程序线的文件不查；
// 编译器没跑完（被信号终止、没有诊断却失败）不当成通过（Codex 验收 v8.1.12 报的那一条）
import { describe, expect, it } from 'vitest';
import {
  compilerIncomplete,
  compilerProblems,
  floatingQueries,
  inlineTypeImports,
  keyHitsWithoutCompare,
  lightButtonWithoutFill,
  nativeSelectWithBorder,
  runNode,
  staleTechGrades,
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

describe('名词统一（8.1.15）', () => {
  it('菜卖完写「沽清」：旧写法逐行报出来，新写法不报', () => {
    // 旧写法用转义拼出来，这份用例自己不被查到
    const old = '\u4f30\u6e05';
    const code = [`const a = '已${old}';`, "const b = '已沽清';", `// ${old}只管今天`].join('\n');
    const found = wrongTerms(code) as { line: number; text: string }[];
    expect(found.map((f) => f.line)).toEqual([1, 3]);
    expect(found[0]!.text).toContain('沽清');
  });

  it('库存长期不动的写「待滞」（2026-12-09 需求 6）：旧写法逐行报出来，新写法不报', () => {
    const old = '\u5446\u6ede';
    const code = [`const a = '${old}与临期';`, "const b = '待滞与临期';", `// 只看${old}的`].join('\n');
    const found = wrongTerms(code) as { line: number; text: string }[];
    expect(found.map((f) => f.line)).toEqual([1, 3]);
    expect(found[0]!.text).toContain('待滞');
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

describe('编译器没跑完不算通过', () => {
  type Result = { status: number | null; signal: string | null; code: string | null; output: string };
  const incomplete = compilerIncomplete as (r: Result) => string | null;
  const problems = compilerProblems as (r: Result) => string[];
  const run = runNode as (args: string[]) => Result;
  const UNUSED = "src/client/a.tsx(1,10): error TS6133: 'x' is declared but its value is never read.";
  const TYPE_ERROR = "src/server/c.ts(9,9): error TS2322: Type 'string' is not assignable to type 'number'.";

  it('正常结束、或者带着诊断失败，都算跑完', () => {
    expect(incomplete({ status: 0, signal: null, code: null, output: '' })).toBeNull();
    expect(incomplete({ status: 2, signal: null, code: null, output: `${UNUSED}\n` })).toBeNull();
    expect(incomplete({ status: 1, signal: null, code: null, output: `${TYPE_ERROR}\n` })).toBeNull();
  });

  it('被信号终止：没有输出、或者已经吐出一部分诊断，都算没跑完', () => {
    expect(incomplete({ status: null, signal: 'SIGKILL', code: null, output: '' })).toContain('SIGKILL');
    expect(incomplete({ status: null, signal: 'SIGABRT', code: null, output: 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory' })).toContain('SIGABRT');
    expect(incomplete({ status: null, signal: 'SIGTERM', code: null, output: `${UNUSED}\n` })).toContain('SIGTERM');
  });

  it('输出超出缓冲被截断：说的是截断，不说成内存不够', () => {
    const cut = incomplete({ status: null, signal: 'SIGTERM', code: 'ENOBUFS', output: `${UNUSED}\n` });
    expect(cut).toContain('截断');
    expect(cut).not.toContain('内存');
  });

  it('退出码不是 0 却没有诊断、根本没起来，都算没跑完', () => {
    expect(incomplete({ status: 137, signal: null, code: null, output: '' })).toContain('137');
    expect(incomplete({ status: 1, signal: null, code: null, output: "Error: Cannot find module 'typescript'" })).toContain('没有任何诊断');
    expect(incomplete({ status: null, signal: null, code: 'ENOENT', output: '' })).toContain('ENOENT');
  });

  it('没跑完只报这一条；跑完了照常分成类型的错与没用到的，都没有就是空', () => {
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

  it('真起一个子进程：被 SIGKILL 杀掉的、不带诊断就失败的，一路传到「有问题」', () => {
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
