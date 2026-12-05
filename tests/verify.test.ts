// verify（scripts/verify.mjs，docs/VERIFICATION.md 第 2 节）的纯函数：挑哪些用例、库怎么起名、哪些库该清、结论怎么写。不要数据库。
import { describe, expect, it } from 'vitest';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import { databaseUrl, DEFAULT_BUDGET, isLocalDatabase, pickSpecs, PROJECT, runDbName, specArg, staleDatabases, summarize, templateDbName, timeBucket, verifyLine } from '../scripts/verify-plan.mjs';

const unit = (file: string, project = PROJECT) => ({ project, file });
const timings = (table: Record<string, number>) => Object.fromEntries(Object.entries(table).map(([file, s]) => [`${PROJECT}|${file}`, s]));

describe('挑本机要跑的浏览器用例', () => {
  const units = ['e2e/dining.spec.ts', 'e2e/dining-tables.spec.ts', 'e2e/flows.spec.ts', 'e2e/viewports.spec.ts', 'e2e/erp.spec.ts'].map((f) => unit(f));
  const t = timings({ 'e2e/dining.spec.ts': 50, 'e2e/dining-tables.spec.ts': 9, 'e2e/flows.spec.ts': 25, 'e2e/viewports.spec.ts': 12, 'e2e/erp.spec.ts': 8 });
  const matches = (file: string, keyword: string) => file.includes(keyword);

  it('离改动近的先跑：改到的用例、文件名对得上的、完整收银流程、其余', () => {
    const picked = pickSpecs({ units, changed: ['e2e/erp.spec.ts'], keywords: ['dining'], matches, timings: t, budget: 1000 });
    expect(picked.run.map((r: { file: string }) => r.file)).toEqual(['e2e/erp.spec.ts', 'e2e/dining-tables.spec.ts', 'e2e/dining.spec.ts', 'e2e/flows.spec.ts', 'e2e/viewports.spec.ts']);
    expect(picked.left).toEqual([]);
  });

  it('估计用时不超过上限，超出的交给 CI（一条不删，只是不在本机等）', () => {
    const picked = pickSpecs({ units, keywords: ['dining'], matches, timings: t, budget: 40 });
    // dining-tables 9 + flows 25 = 34；dining 50 放不下，viewports 12 也放不下
    expect(picked.run.map((r: { file: string }) => r.file)).toEqual(['e2e/dining-tables.spec.ts', 'e2e/flows.spec.ts']);
    expect(picked.left).toEqual(['e2e/dining.spec.ts', 'e2e/erp.spec.ts', 'e2e/viewports.spec.ts']);
    expect(picked.seconds).toBe(34);
  });

  it('最近的那条再长也跑一条', () => {
    const picked = pickSpecs({ units: [unit('e2e/dining.spec.ts')], keywords: ['dining'], matches, timings: t, budget: 10 });
    expect(picked.run).toHaveLength(1);
  });

  it('计划是全量时不拿「其余」凑数：只跑和改动对得上的与完整收银流程', () => {
    const picked = pickSpecs({ units, keywords: ['dining'], matches, timings: t, budget: 1000, all: true });
    expect(picked.run.map((r: { file: string }) => r.file)).toEqual(['e2e/dining-tables.spec.ts', 'e2e/dining.spec.ts', 'e2e/flows.spec.ts']);
    expect(picked.left).toEqual(['e2e/erp.spec.ts', 'e2e/viewports.spec.ts']);
  });

  it('只看门店电脑这一个尺寸；别的尺寸不在本机跑', () => {
    const picked = pickSpecs({ units: [unit('e2e/viewports.spec.ts', '手机'), unit('e2e/flows.spec.ts')], timings: t });
    expect(picked.run.map((r: { file: string }) => r.file)).toEqual(['e2e/flows.spec.ts']);
    expect(DEFAULT_BUDGET).toBeLessThanOrEqual(90);
  });
});

describe('一次性的库', () => {
  it('只认本机地址（不碰门店、测试服、正式服的库）', () => {
    expect(isLocalDatabase('postgres://yuzu:x@127.0.0.1:5432/postgres')).toBe(true);
    expect(isLocalDatabase('postgres://yuzu:x@localhost/postgres')).toBe(true);
    expect(isLocalDatabase('postgres://yuzu:x@[::1]:5432/postgres')).toBe(true);
    expect(isLocalDatabase('postgres://yuzu:x@10.0.0.8:5432/yuzu')).toBe(false);
    expect(isLocalDatabase('postgres://yuzu:x@db.example.com/yuzu')).toBe(false);
    expect(isLocalDatabase('不是地址')).toBe(false);
  });

  it('库名固定以 yuzu_verify_ 开头，同一个服务里换库只换库名', () => {
    expect(runDbName(1_796_498_977_123, 2527)).toBe('yuzu_verify_run_1796498977_2527');
    expect(templateDbName('594670aabaca', 1_796_498_807_000)).toBe('yuzu_verify_tpl_594670aabaca_1796498807');
    expect(databaseUrl('postgres://yuzu:pw@127.0.0.1:5432/yuzu_test', 'yuzu_verify_run_1_2')).toBe('postgres://yuzu:pw@127.0.0.1:5432/yuzu_verify_run_1_2');
  });

  it('清理：三小时以前没删掉的一次性库、建到一半的模板、最近三个以外的模板；别的库一个不动', () => {
    const now = 1_796_500_000_000;
    const s = (secondsAgo: number) => Math.floor(now / 1000) - secondsAgo;
    const names = [
      `yuzu_verify_run_${s(60)}_11`, // 刚建的：别的会话正在用
      `yuzu_verify_run_${s(4 * 3600)}_12`,
      `yuzu_verify_building_${s(4 * 3600)}_13`,
      `yuzu_verify_tpl_aaaaaaaaaaaa_${s(10)}`,
      `yuzu_verify_tpl_bbbbbbbbbbbb_${s(20)}`,
      `yuzu_verify_tpl_cccccccccccc_${s(30)}`,
      `yuzu_verify_tpl_dddddddddddd_${s(40)}`,
      'yuzu_test',
      'yuzu',
      'yuzu_verify_handmade',
    ];
    expect(staleDatabases(names, now).sort()).toEqual([`yuzu_verify_building_${s(4 * 3600)}_13`, `yuzu_verify_run_${s(4 * 3600)}_12`, `yuzu_verify_tpl_dddddddddddd_${s(40)}`].sort());
  });

  it('模板按上海时间的日期与三小时一段算（演示数据跟着「今天」走）', () => {
    expect(timeBucket(Date.parse('2026-12-05T16:30:00Z'))).toBe('2026-12-06T00');
    expect(timeBucket(Date.parse('2026-12-05T18:59:59Z'))).toBe('2026-12-06T00');
    expect(timeBucket(Date.parse('2026-12-05T19:00:00Z'))).toBe('2026-12-06T03');
  });
});

describe('结果', () => {
  it('文件参数锚在结尾：erp.spec.ts 不会对到 erp-807.spec.ts', () => {
    expect(new RegExp(specArg('e2e/erp.spec.ts')).test('e2e/erp-807.spec.ts')).toBe(false);
    expect(new RegExp(specArg('e2e/erp.spec.ts')).test('/repo/e2e/erp.spec.ts')).toBe(true);
  });

  const report = {
    suites: [
      {
        file: 'flows.spec.ts',
        title: 'flows.spec.ts',
        specs: [
          { title: '充值', file: 'flows.spec.ts', line: 10, tests: [{ status: 'expected', results: [{}] }] },
          { title: '只在大屏跑', file: 'flows.spec.ts', line: 20, tests: [{ status: 'skipped', results: [] }] },
        ],
        suites: [
          {
            title: '结账',
            specs: [
              {
                title: '反结账',
                file: 'flows.spec.ts',
                line: 30,
                tests: [{ status: 'unexpected', results: [{ error: { message: '\u001b[31mError: 找不到按钮\u001b[39m\n第二行' }, attachments: [{ path: '/x/shot.png' }, { name: '没有路径' }] }] }],
              },
              { title: '偶尔过', file: 'flows.spec.ts', line: 40, tests: [{ status: 'flaky', results: [{ error: { message: '第一次没过' } }, {}] }] },
            ],
          },
        ],
      },
    ],
  };

  it('数通过、没过、重试后才过、跳过，没过的带标题、位置、报错头几行与现场文件', () => {
    const s = summarize(report);
    expect([s.passed, s.failed, s.flaky, s.skipped]).toEqual([1, 1, 1, 1]);
    expect(s.failures.map((f: { title: string }) => f.title)).toEqual(['结账 › 反结账', '结账 › 偶尔过']);
    expect(s.failures[0]).toMatchObject({ file: 'flows.spec.ts:30', flaky: false, error: 'Error: 找不到按钮 第二行', attachments: ['/x/shot.png'] });
    expect(s.failures[1].flaky).toBe(true);
  });

  it('一行结论：通过、没过、重试后才过（算没过）、受阻未测、不用起应用', () => {
    const base = { sha: 'abc1234', dirty: 2, seconds: 61, files: ['e2e/flows.spec.ts', 'e2e/dining.spec.ts'], check: true, left: ['e2e/a.spec.ts'] };
    expect(verifyLine({ ...base, status: 'pass', stats: { passed: 9, failed: 0, flaky: 0, skipped: 1 } })).toBe(
      '验证（verify）：✓ 门店电脑 2 个文件（flows、dining）9 条通过、按尺寸跳过 1；改过数据之后 cli check ✓；61 秒；基于 abc1234（另有 2 个没提交的文件）；没在本机跑、交给 CI 的 1 个文件',
    );
    const failed = verifyLine({ ...base, dirty: 0, left: [], status: 'fail', check: false, stats: { passed: 7, failed: 1, flaky: 1, skipped: 0 } });
    expect(failed).toContain('✗');
    expect(failed).toContain('1 条没过、1 条重试后才过（算没过）');
    expect(failed).toContain('cli check ✗');
    expect(failed).toContain('基于 abc1234');
    expect(failed).not.toContain('没提交');
    expect(verifyLine({ sha: 'abc1234', dirty: 0, status: 'blocked', reason: '连不上本机的 PostgreSQL' })).toBe('验证（verify）：受阻未测——连不上本机的 PostgreSQL；基于 abc1234');
    expect(verifyLine({ sha: 'abc1234', dirty: 0, status: 'skip', reason: '测试计划没有挑出浏览器用例' })).toContain('不用起应用');
    expect(verifyLine({ sha: 'abc1234', dirty: 0, status: 'fail', reason: '构建没过' })).toBe('验证（verify）：✗ 构建没过；基于 abc1234');
  });
});
