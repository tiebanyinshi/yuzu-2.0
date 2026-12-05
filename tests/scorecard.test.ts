// 验证记分卡（scripts/scorecard.mjs，docs/VERIFICATION.md 第 9 节）的纯函数：一次 CI 怎么归类、日志里怎么读出没过的用例、
// 合并那一刻 CI 出没出结论、工作流自己坏了怎么认、「该做的事」怎么列。不要数据库、不连 GitHub。
import { describe, expect, it } from 'vitest';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import * as sc from '../scripts/scorecard.mjs';

const job = (name: string, conclusion: string) => ({ id: 1, name, conclusion });

describe('main 上一次 CI 怎么归类', () => {
  const done = (conclusion: string, attempt = 1) => ({ status: 'completed', conclusion, run_attempt: attempt });

  it('一次过、没过、取消、还在跑', () => {
    expect(sc.classifyRun(done('success'))).toBe('first');
    expect(sc.classifyRun(done('failure'))).toBe('failed');
    expect(sc.classifyRun(done('startup_failure'))).toBe('failed');
    expect(sc.classifyRun(done('cancelled'))).toBe('cancelled');
    expect(sc.classifyRun({ status: 'in_progress', conclusion: null, run_attempt: 1 })).toBe('running');
  });

  it('重跑才过：第一次真有失败的算不稳定；第一次只是被取消的不算', () => {
    const failedFirst = [job('浏览器验收（6/9：门店电脑 2/12、门店电脑 7/12）', 'failure'), job('浏览器验收汇总（三组都跑完、用例一项不少、没有失败）', 'failure'), job('CI 结论（全量）', 'failure')];
    expect(sc.classifyRun(done('success', 2), failedFirst)).toBe('rerun');
    expect(sc.classifyRun(done('success', 2), [job('CI 结论（全量）', 'cancelled')])).toBe('recancel');
    // 汇总类的 job 跟着红，不单算
    expect(sc.failedJobs(failedFirst).map((j: { name: string }) => j.name)).toEqual(['浏览器验收（6/9：门店电脑 2/12、门店电脑 7/12）']);
    expect(sc.classifyRun(done('failure', 3), failedFirst)).toBe('failed');
  });

  it('job 名去掉分组细节', () => {
    expect(sc.jobFamily('浏览器验收（6/9：门店电脑 2/12、门店电脑 7/12）')).toBe('浏览器验收');
    expect(sc.jobFamily('集成测试（2/4）')).toBe('集成测试');
    expect(sc.jobFamily('静态检查 · 秒级用例 · 构建')).toBe('静态检查 · 秒级用例 · 构建');
  });
});

describe('从日志里读出没过的用例', () => {
  const log = [
    '2026-12-05T10:06:42.0688713Z [s7]   ✘   6 [门店电脑] › e2e/devices.spec.ts:106:3 › 设备 › 本机终端：模拟桥读卡 (13.6s)',
    '2026-12-05T10:06:40.0000000Z [s7]   ✓   5 [门店电脑] › e2e/devices.spec.ts:60:3 › 设备 › 列表 (2.1s)',
    '2026-12-05T10:10:40.6248804Z [s7]   1) [门店电脑] › e2e/devices.spec.ts:106:3 › 设备 › 本机终端：模拟桥读卡 ─────',
    '2026-11-30T18:01:36.5709056Z \u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m tests/oa-im-groups.test.ts\u001b[2m > \u001b[22mOA-16 部门群的边界\u001b[2m > \u001b[22m自己选成人力负责人的不算',
    '2026-11-30T17:58:12.7939134Z [a 8.2.4 → 最新] 升级前（8.2.4 的自检）：✗ 有重叠的预约：YY20261121-0001',
  ].join('\n');

  it('认 Playwright 的 ✘ 行与 vitest 的 FAIL 行，同一条只算一次；通过的、别的带叉的行不算', () => {
    expect(sc.parseFailures(log)).toEqual(['e2e/devices.spec.ts › 设备 › 本机终端：模拟桥读卡', 'tests/oa-im-groups.test.ts › OA-16 部门群的边界 › 自己选成人力负责人的不算']);
  });

  it('标题太长截短；@ 换成全角（要写进 Issue，不提醒到人）', () => {
    const long = `  ✘  1 [手机] › e2e/a.spec.ts:1:1 › ${'很长的标题'.repeat(20)} @someone (1.0s)`;
    const [unit] = sc.parseFailures(long);
    expect(unit.length).toBeLessThan(90);
    expect(unit.endsWith('…')).toBe(true);
    expect(sc.parseFailures('  ✘  1 [手机] › e2e/a.spec.ts:1:1 › 找 @owner 授权 (1.0s)')).toEqual(['e2e/a.spec.ts › 找 ＠owner 授权']);
  });

  it('读不出用例的写 job 的名字', () => {
    expect(sc.failureUnits(job('静态检查 · 秒级用例 · 构建', 'failure'), 'error TS2322: …')).toEqual(['静态检查 · 秒级用例 · 构建（日志里没读出是哪条用例）']);
    expect(sc.failureUnits(job('浏览器验收（1/9：手机）', 'failure'), log)).toHaveLength(2);
  });

  it('日志没取到（null）和「取到了、里面没有用例」分开写', () => {
    expect(sc.failureUnits(job('浏览器验收（1/9：手机）', 'failure'), null)).toEqual(['浏览器验收（日志没取到）']);
    expect(sc.failureUnits(job('浏览器验收（1/9：手机）', 'failure'), '')).toEqual(['浏览器验收（日志里没读出是哪条用例）']);
  });

  it('老版 gh 不认 --allow-escape-sequences 时去掉参数再取；别的报错（新版 gh 说日志带颜色码、404）不重取', () => {
    expect(sc.needsPlainRetry({ stderr: 'unknown flag: --allow-escape-sequences\n\nUsage:  gh api <endpoint> [flags]' })).toBe(true);
    expect(sc.needsPlainRetry({ stderr: 'the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway' })).toBe(false);
    expect(sc.needsPlainRetry(new Error('gh: Not Found (HTTP 404)'))).toBe(false);
    expect(sc.needsPlainRetry(null)).toBe(false);
  });

  it('报错只留第一行、限长；带签名的下载地址不把问号后面的写出去', () => {
    const line = sc.errorLine({ stderr: 'Get "https://x.blob.core.windows.net/logs/job.txt?se=2026&sig=AbC%2Fd": context deadline exceeded\n第二行' });
    expect(line).toBe('Get "https://x.blob.core.windows.net/logs/job.txt?…": context deadline exceeded');
    expect(sc.errorLine(new Error('gh: Not Found (HTTP 404)'))).toBe('gh: Not Found (HTTP 404)');
    expect(sc.errorLine({ stderr: '长'.repeat(500) }).length).toBe(160);
    expect(sc.errorLine(null)).toBe('');
  });
});

describe('合并、verify、台账', () => {
  const pull = { merged_at: '2026-12-06T10:00:00Z' };
  let seq = 0;
  // 真的检查每一项都有名字；这里不给名字的各算各的一项
  const check = (conclusion: string | null, completedAt: string | null, status = 'completed', name = '', startedAt = '2026-12-06T08:50:00Z') => {
    seq += 1;
    return { id: seq, name: name || `检查 ${seq}`, app: { slug: 'github-actions' }, status, conclusion, started_at: startedAt, completed_at: completedAt };
  };

  it('合并那一刻：全过了、还没出结论（没跑完、合并以后才跑完、被取消）、有没过的、没有 CI', () => {
    expect(sc.mergeState(pull, [check('success', '2026-12-06T09:00:00Z'), check('skipped', '2026-12-06T09:00:00Z')])).toBe('green');
    expect(sc.mergeState(pull, [check('success', '2026-12-06T09:00:00Z'), check(null, null, 'in_progress')])).toBe('early');
    expect(sc.mergeState(pull, [check('success', '2026-12-06T10:05:00Z')])).toBe('early');
    expect(sc.mergeState(pull, [check('cancelled', '2026-12-06T09:00:00Z')])).toBe('early');
    expect(sc.mergeState(pull, [check('failure', '2026-12-06T09:00:00Z'), check('success', '2026-12-06T09:00:00Z')])).toBe('red');
    expect(sc.mergeState(pull, [])).toBe('none');
    // 别的应用的检查（Codex 等）不算 CI
    expect(sc.mergeState(pull, [{ app: { slug: 'chatgpt-codex-connector' }, status: 'in_progress', conclusion: null, completed_at: null }])).toBe('none');
  });

  it('同名的检查只看合并以前的最后一次：被新事件顶掉取消的、重跑以前没过的不算；合并以后才又跑的也不算', () => {
    const ok = check('success', '2026-12-06T09:00:00Z', 'completed', 'CI 结论（全量）');
    // 「线范围」每来一个事件就顶掉上一次：先取消一次、后面那次过了（2026-12-05 第一期记分卡把这种算成了「没等出结论」）
    const superseded = [
      check('cancelled', '2026-12-06T08:01:00Z', 'completed', '小程序线只改自己的文件', '2026-12-06T08:00:00Z'),
      check('success', '2026-12-06T08:03:00Z', 'completed', '小程序线只改自己的文件', '2026-12-06T08:02:00Z'),
    ];
    expect(sc.mergeState(pull, [ok, ...superseded])).toBe('green');
    expect(sc.mergeState(pull, [ok, ...superseded.reverse()])).toBe('green'); // 接口给的先后不影响
    // 重跑过的看重跑那次
    const rerun = [
      check('failure', '2026-12-06T08:10:00Z', 'completed', '浏览器验收（1/9）', '2026-12-06T08:00:00Z'),
      check('success', '2026-12-06T09:10:00Z', 'completed', '浏览器验收（1/9）', '2026-12-06T09:00:00Z'),
    ];
    expect(sc.mergeState(pull, [ok, ...rerun])).toBe('green');
    // 合并的时候是红的，合并以后才重跑过的：照合并那一刻算
    const late = [
      check('failure', '2026-12-06T08:10:00Z', 'completed', '浏览器验收（1/9）', '2026-12-06T08:00:00Z'),
      check('success', '2026-12-06T11:10:00Z', 'completed', '浏览器验收（1/9）', '2026-12-06T11:00:00Z'),
    ];
    expect(sc.mergeState(pull, [ok, ...late])).toBe('red');
    // 合并的时候过了，合并以后同一个提交上又被别的事件触发、还在跑：不算没出结论；和合并同一秒才开始的（合并带起来的）也不算
    expect(sc.mergeState(pull, [ok, check(null, null, 'in_progress', 'CI 结论（全量）', '2026-12-06T12:00:00Z')])).toBe('green');
    expect(sc.mergeState(pull, [ok, check('success', '2026-12-06T10:00:08Z', 'completed', '小程序线只改自己的文件', pull.merged_at)])).toBe('green');
    // 最后一次被取消、没人再跑；一项都还没开始就合并了
    expect(
      sc.mergeState(pull, [
        ok,
        check('success', '2026-12-06T08:01:00Z', 'completed', '线范围', '2026-12-06T08:00:00Z'),
        check('cancelled', '2026-12-06T08:03:00Z', 'completed', '线范围', '2026-12-06T08:02:00Z'),
      ]),
    ).toBe('early');
    expect(sc.mergeState(pull, [check('success', '2026-12-06T10:30:00Z', 'completed', 'CI 结论（全量）', '2026-12-06T10:20:00Z')])).toBe('early');
  });

  it('PR 说明里 verify 那一行', () => {
    expect(sc.verifyState('## 测试\n- 验证（verify）：✓ 门店电脑 1 个文件（flows）8 条通过；…')).toBe('pass');
    expect(sc.verifyState('验证（verify）：✗ 构建没过；基于 abc')).toBe('fail');
    expect(sc.verifyState('验证（verify）：受阻未测——连不上本机的 PostgreSQL')).toBe('blocked');
    expect(sc.verifyState('验证（verify）：不用起应用——只改了文档')).toBe('skip');
    expect(sc.verifyState('<!-- 贴 npm run verify 打印的那一行「验证（verify）：…」 -->')).toBe('none');
    expect(sc.verifyState(null)).toBe('none');
  });

  it('台账只认第 6 节里提到的 PR 号', () => {
    const doc = '## 5. 检查\n\n见 #1。\n\n## 6. 漏检台账\n\n| 2026-12-05 | 读卡 | #143、#226 |\n\n## 7. 各条线\n\n#999\n';
    expect([...sc.ledgerRefs(doc)].sort()).toEqual([143, 226]);
    expect(sc.ledgerRefs('没有这一节').size).toBe(0);
  });

  it('远端地址里的仓库名', () => {
    expect(sc.repoOfRemote('https://github.com/a/yuzu-2.0.git\n')).toBe('a/yuzu-2.0');
    expect(sc.repoOfRemote('git@github.com:a/b.git')).toBe('a/b');
    expect(sc.repoOfRemote('http://local_proxy@127.0.0.1:1234/git/a/b')).toBe('a/b');
  });
});

describe('工作流自己坏了没有', () => {
  const run = (event: string, conclusion: string, at: string, path = '.github/workflows/review-budget.yml') => ({ name: '审查名额', path, event, status: 'completed', conclusion, created_at: at });

  it('同一种触发事件最近连着三次以上没成功就报；别的事件照常成功的不连累', () => {
    const runs = [
      run('pull_request_target', 'startup_failure', '2026-12-05T20:00:00Z'),
      run('issue_comment', 'success', '2026-12-05T19:59:00Z'),
      run('pull_request_target', 'startup_failure', '2026-12-05T19:00:00Z'),
      run('pull_request_target', 'cancelled', '2026-12-05T18:30:00Z'),
      run('pull_request_target', 'startup_failure', '2026-12-04T18:00:00Z'),
      run('pull_request_target', 'success', '2026-12-02T21:51:00Z'),
    ];
    expect(sc.workflowHealth(runs)).toEqual([
      { name: '审查名额', path: '.github/workflows/review-budget.yml', event: 'pull_request_target', streak: 3, all: false, conclusion: 'startup_failure', since: '2026-12-04T18:00:00Z' },
    ]);
  });

  it('红了两次又好了的、跳过的不报', () => {
    expect(sc.workflowHealth([run('push', 'success', '3'), run('push', 'failure', '2'), run('push', 'failure', '1')])).toEqual([]);
    expect(sc.workflowHealth([run('push', 'failure', '3'), run('push', 'failure', '2'), run('push', 'skipped', '1')])).toEqual([]);
  });
});

describe('可靠性清单在一批 PR 上的表现', () => {
  const items = [
    { id: 'R01', title: '甲', paths: ['src/**'] },
    { id: 'R02', title: '乙', paths: ['docs/**'] },
    { id: 'R03', title: '丙', paths: ['never/**'] },
  ];
  const prs = Array.from({ length: 10 }, (_, i) => ({ number: i + 1, files: [{ path: 'src/a.ts', patch: '+x' }, ...(i < 2 ? [{ path: 'docs/README.md', patch: '+y' }] : [])] }));

  it('平均命中几条、命中最多的、太吵的、一次没命中的', () => {
    const stats = sc.checklistStats(prs, items);
    expect(stats).toMatchObject({ prs: 10, mean: 1.2, median: 1, max: 2, silent: ['R03'] });
    expect(stats.top.map((t: { id: string; count: number }) => `${t.id}:${t.count}`)).toEqual(['R01:10', 'R02:2']);
    expect(stats.noisy.map((t: { id: string }) => t.id)).toEqual(['R01']);
  });

  it('PR 太少不下「太吵」的结论', () => {
    expect(sc.checklistStats(prs.slice(0, 5), items).noisy).toEqual([]);
  });
});

describe('记分卡与该做的事', () => {
  const after = '2026-12-10T00:00:00Z';
  const runs = [
    { kind: 'first', sha: 'a', at: after, pr: 1, units: [] },
    { kind: 'first', sha: 'b', at: after, pr: 2, units: [] },
    { kind: 'rerun', sha: 'c', at: after, pr: 3, units: ['e2e/devices.spec.ts › 设备 › 读卡'] },
    { kind: 'rerun', sha: 'd', at: after, pr: 4, units: ['e2e/devices.spec.ts › 设备 › 读卡', 'e2e/gifts.spec.ts › 签赠'] },
    { kind: 'failed', sha: 'e1e1e1e1e1', at: after, pr: 5, units: ['tests/x.test.ts › 甲'] },
    { kind: 'failed', sha: 'f', at: after, pr: 6, units: ['tests/y.test.ts › 乙'] },
    { kind: 'failed', sha: 'g', at: '2026-12-01T00:00:00Z', pr: 7, units: ['tests/z.test.ts › 丙'] },
    { kind: 'cancelled', sha: 'h', at: after, pr: 8, units: [] },
  ];
  const pulls = [
    { number: 5, createdAt: after, mergedAt: after, merge: 'early', verify: 'none', rounds: 4, files: [{ path: 'docs/README.md', patch: '+x' }] },
    { number: 6, createdAt: after, mergedAt: after, merge: 'green', verify: 'pass', rounds: 1, files: [{ path: 'docs/README.md', patch: '+x' }] },
    { number: 7, createdAt: '2026-12-01T00:00:00Z', mergedAt: '2026-12-01T01:00:00Z', merge: 'early', verify: 'none', rounds: 5, files: null },
  ];
  const workflows = [1, 2, 3]
    .map((n) => ({ name: '线范围', path: '.github/workflows/line-scope.yml', event: 'pull_request_target', status: 'completed', conclusion: 'startup_failure', created_at: `2026-12-0${n}T00:00:00Z` }))
    .reverse();
  const card = sc.buildScorecard({ since: '2026-12-07T00:00:00Z', until: '2026-12-14T00:00:00Z', runs, pulls, workflows, ledger: new Set([6]) });

  it('main 的数字：取消的不进分母', () => {
    expect(card.main).toEqual({ total: 7, first: 2, rerun: 2, recancel: 0, failed: 3, cancelled: 1, running: 0 });
    expect(card.flaky).toEqual([
      { unit: 'e2e/devices.spec.ts › 设备 › 读卡', times: 2 },
      { unit: 'e2e/gifts.spec.ts › 签赠', times: 1 },
    ]);
  });

  it('该做的事：两次靠重跑才过的、台账没记的漏检、坏了的工作流、没等结论就合并的、审查超轮的；规则生效以前的不算欠账', () => {
    const todo = card.todo.join('\n');
    expect(todo).toContain('e2e/devices.spec.ts › 设备 › 读卡——这段时间在 main 上 2 次靠重跑才过');
    expect(todo).not.toContain('e2e/gifts.spec.ts');
    expect(todo).toContain('#5 合进 main 以后红在 tests/x.test.ts › 甲');
    expect(todo).not.toContain('#6 合进 main'); // 台账记了
    expect(todo).not.toContain('#7'); // 规则生效以前
    expect(todo).toContain('「线范围」的 pull_request_target 事件最近连着 3 次以上没成功');
    expect(todo).toContain('没等 CI 出结论就合并了（规则 ④）：#5');
    expect(todo).toContain('#5 审了 4 轮');
    expect(card.verify).toMatchObject({ total: 2, pass: 1, none: [5] });
    expect(card.merge).toMatchObject({ total: 3, green: 1, early: [5, 7] });
  });

  it('写成 Markdown：带标记、该做的事在最前、趋势接得上', () => {
    const history = sc.mergeHistory('', sc.historyEntry(card));
    const text = sc.renderScorecard(card, history);
    expect(text.startsWith(sc.MARKER)).toBe(true);
    expect(text.indexOf('### 该做的事')).toBeLessThan(text.indexOf('### main 的 CI'));
    expect(text).toContain('一次过 2（29%）');
    expect(text).toContain('台账**还没记**');
    expect(text).toContain('没记（规则 ⑥ 生效以前）');
    // 下一期从这一期的正文里把趋势接上；同一天重跑只留最后一次；最多留 HISTORY_KEEP 期
    const next = sc.mergeHistory(text, { ...sc.historyEntry(card), until: '2026-12-21' });
    expect(next.map((h: { until: string }) => h.until)).toEqual(['2026-12-14', '2026-12-21']);
    expect(sc.mergeHistory(text, sc.historyEntry(card))).toHaveLength(1);
    const many = Array.from({ length: 20 }, (_, i) => ({ until: `d${i}` }));
    expect(sc.mergeHistory(`<!-- yuzu-scorecard-history:${JSON.stringify(many)} -->`, { until: 'new' })).toHaveLength(sc.HISTORY_KEEP);
    expect(sc.mergeHistory('<!-- yuzu-scorecard-history:[坏的 -->', { until: 'x' })).toEqual([{ until: 'x' }]);
  });

  it('日志没取到：列进该做的事（先修记分卡），那几项不当成「同一条用例两次」', () => {
    const blind = [
      { kind: 'rerun', sha: 'a', at: after, pr: 1, units: ['浏览器验收（日志没取到）'] },
      { kind: 'rerun', sha: 'b', at: after, pr: 2, units: ['浏览器验收（日志没取到）'] },
    ];
    const got = sc.buildScorecard({ since: '2026-12-07T00:00:00Z', until: '2026-12-14T00:00:00Z', runs: blind, quick: true, logs: { asked: 2, missed: 2, reason: 'gh: Not Found (HTTP 404)' } });
    expect(got.todo).toHaveLength(1);
    expect(got.todo[0]).toContain('修记分卡：没过的 job 的日志 2 份里有 2 份没取到（gh: Not Found (HTTP 404)）');
    expect(got.flaky).toEqual([{ unit: '浏览器验收（日志没取到）', times: 2 }]);
    // 取得到日志的时候没有这一条
    expect(card.todo.join('\n')).not.toContain('修记分卡');
  });

  it('检查没取到的 PR 单记，不混进「没有 CI 的」、也不算没等结论', () => {
    const got = sc.buildScorecard({
      since: '2026-12-07T00:00:00Z',
      until: '2026-12-14T00:00:00Z',
      pulls: [
        { number: 11, createdAt: after, mergedAt: after, merge: 'unknown', verify: 'pass', rounds: null, files: null },
        { number: 12, createdAt: after, mergedAt: after, merge: 'none', verify: 'pass', rounds: null, files: null },
        { number: 13, createdAt: after, mergedAt: after, merge: 'green', verify: 'pass', rounds: null, files: null },
      ],
    });
    expect(got.merge).toEqual({ total: 3, green: 1, early: [], red: [], none: 1, unknown: 1 });
    expect(got.todo).toEqual([]);
    expect(sc.renderScorecard(got)).toContain('CI 全过再合并的 1 个、没有 CI 的 1 个、检查没取到的 1 个。');
  });

  it('一处红了很多条只列前几条', () => {
    expect(sc.someUnits(['甲', '乙'])).toBe('甲、乙');
    expect(sc.someUnits(['甲', '乙', '丙', '丁', '戊'])).toBe('甲、乙、丙 等 5 条');
    const many = sc.buildScorecard({
      since: '2026-12-07T00:00:00Z',
      until: '2026-12-14T00:00:00Z',
      quick: true,
      runs: [{ kind: 'failed', sha: 'a', at: after, pr: 9, units: ['甲', '乙', '丙', '丁', '戊'] }],
    });
    expect(many.todo[0]).toContain('#9 合进 main 以后红在 甲、乙、丙 等 5 条');
    expect(sc.renderScorecard(many)).toContain('：甲、乙、丙 等 5 条——台账');
  });

  it('没有该做的事、只看 main（--quick）也写得出来', () => {
    const quiet = sc.buildScorecard({ since: '2026-12-07T00:00:00Z', until: '2026-12-14T00:00:00Z', runs: runs.slice(0, 2), quick: true });
    const text = sc.renderScorecard(quiet);
    expect(quiet.todo).toEqual([]);
    expect(text).toContain('没有。');
    expect(text).toContain('一次过 2（100%）');
    expect(text).toContain('--quick');
  });
});
