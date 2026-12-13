// 进化线的开工检查（scripts/evolve-preflight.mjs，docs/EVOLUTION.md 第 3 节，店主 2026-12-11 JX6）：
// 额度档位的每个边界、规则文件清单从 AGENTS.md 解析、规则指纹、迁移号占号、--before-push 只跑三项；
// 再拿临时的 git 裸仓当远端，造「落后 origin/main 的分支」与「最新的分支」真跑一遍代码新鲜项。不要数据库、不连网。
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import * as p from '../scripts/evolve-preflight.mjs';

const NOW = 1_800_000_000;
const tier = (u7: number, u5: number | null = null, resetsAt: number | null = null) => p.quotaTier({ u7, u5, resetsAt, nowSec: NOW });

describe('额度档位', () => {
  it('7 天窗口的边界：<50% 两个、50% 起一个、70% 起不开、90% 起全停', () => {
    expect(tier(0).allowed).toBe(2);
    expect(tier(0.4999).allowed).toBe(2);
    expect(tier(0.5).allowed).toBe(1);
    expect(tier(0.6999).allowed).toBe(1);
    expect(tier(0.7).allowed).toBe(0);
    expect(tier(0.7).stop).toBe(false);
    expect(tier(0.8999).allowed).toBe(0);
    expect(tier(0.9)).toMatchObject({ allowed: 0, stop: true });
    expect(tier(1)).toMatchObject({ allowed: 0, stop: true });
  });

  it('5 小时窗口 80% 起开发等它过去', () => {
    expect(tier(0.1, 0.7999).allowed).toBe(2);
    expect(tier(0.1, 0.8)).toMatchObject({ allowed: 0, wait5h: true, stop: false });
  });

  it('离重置不到 24 小时、还剩一半以上的多开一个', () => {
    expect(tier(0.3, 0.1, NOW + 23 * 3600)).toMatchObject({ allowed: 3, bonus: 1 });
    expect(tier(0.5, 0.1, NOW + 23 * 3600)).toMatchObject({ allowed: 2, bonus: 1 });
    expect(tier(0.5001, 0.1, NOW + 23 * 3600)).toMatchObject({ allowed: 1, bonus: 0 });
    expect(tier(0.3, 0.1, NOW + 24 * 3600).allowed).toBe(2);
    expect(tier(0.3, 0.1, NOW - 60).allowed).toBe(2);
    // 档位已经是 0 的不加；5 小时满了的加了也是 0
    expect(tier(0.75, 0.1, NOW + 3600).allowed).toBe(0);
    expect(tier(0.3, 0.85, NOW + 3600).allowed).toBe(0);
  });

  it('读数不是 0–1 的小数直接报错（把 78 当 78% 传进来的）', () => {
    expect(() => tier(78)).toThrow();
    expect(() => tier(0.5, 80)).toThrow();
  });
});

describe('规则文件', () => {
  const agents = [
    '# AGENTS.md',
    '见 [`guide/NOT_THIS.md`](guide/NOT_THIS.md)',
    '## 按任务去哪看',
    '- 加锁 → [`docs/LOCKING.md`](docs/LOCKING.md)：总则',
    '- 发版 → [`docs/releases/README.md`](docs/releases/README.md#模板)、[Issue](https://github.com/x/y/issues/1)、[`docs/LOCKING.md`](docs/LOCKING.md)',
    '- 图 → [图](docs/a.png)',
    '## 快测',
    '- [`guide/AFTER.md`](guide/AFTER.md)',
  ].join('\n');

  it('只取「按任务去哪看」一节里的仓库内 .md，加上固定的三份，排序去重', () => {
    expect(p.ruleFilesFromAgents(agents)).toEqual(['.claude/skills/yuzu-evolve/SKILL.md', 'AGENTS.md', 'docs/EVOLUTION.md', 'docs/LOCKING.md', 'docs/releases/README.md']);
  });

  it('没有那一节就报错，不退回手抄的清单', () => {
    expect(() => p.ruleFilesFromAgents('# AGENTS.md\n## 别的\n')).toThrow(/按任务去哪看/);
  });

  it('指纹对顺序不敏感、对内容和路径敏感，缺文件与空文件不同', () => {
    const a = [
      { path: 'AGENTS.md', content: 'x' },
      { path: 'guide/A.md', content: 'y' },
    ];
    const fp = p.rulesFingerprint(a);
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
    expect(p.rulesFingerprint([...a].reverse())).toBe(fp);
    expect(p.rulesFingerprint([a[0], { path: 'guide/A.md', content: 'y2' }])).not.toBe(fp);
    expect(p.rulesFingerprint([a[0], { path: 'guide/B.md', content: 'y' }])).not.toBe(fp);
    // 内容挪到别的文件里拼起来一样，也要不同
    expect(
      p.rulesFingerprint([
        { path: 'AGENTS.md', content: 'xy' },
        { path: 'guide/A.md', content: '' },
      ]),
    ).not.toBe(fp);
    expect(p.rulesFingerprint([a[0], { path: 'guide/A.md', content: null }])).not.toBe(p.rulesFingerprint([a[0], { path: 'guide/A.md', content: '' }]));
  });
});

describe('迁移号占号', () => {
  const comments = [
    { body: '【主线·开发】占 `664`–`665`｜主线｜……' },
    { body: '【主线·开发】占 `983`｜主线｜……\n\n（更正：原占的 `992`–`993` 已由别人预留）' },
    { body: '占 `985`–`989`｜……' },
    { body: '放回 `987`–`989`' },
  ];

  it('占过的算、放回的不算、「原占的」这种叙述不算', () => {
    const claimed = p.claimedMigrationNumbers(comments);
    expect([...claimed].sort()).toEqual([664, 665, 983, 985, 986]);
    expect(claimed.has(992)).toBe(false);
  });

  it('只认 src/server/migrations/NNN_*.sql', () => {
    expect(p.migrationNumbers(['src/server/migrations/986_x.sql', 'src/server/migrations/README.md', 'docs/rollback/990_x.down.sql', 'src/server/migrations/sub/991_y.sql'])).toEqual([
      { path: 'src/server/migrations/986_x.sql', num: 986 },
    ]);
  });
});

describe('依赖', () => {
  it('engines 的 >= 写法', () => {
    expect(p.nodeSatisfies('>=22', 'v22.0.0').ok).toBe(true);
    expect(p.nodeSatisfies('>=22', 'v21.9.9').ok).toBe(false);
    expect(p.nodeSatisfies('>=22.5', 'v22.4.1').ok).toBe(false);
    expect(p.nodeSatisfies('^22', 'v22.1.0').ok).toBe(false);
  });

  it('lock 与装好的逐个包对：没装、版本不同、多装的都报；没装的可选包不报', () => {
    const lock = {
      packages: {
        '': {},
        'node_modules/a': { version: '1.0.0' },
        'node_modules/b': { version: '2.0.0' },
        'node_modules/c': { version: '1.0.0', optional: true },
        'node_modules/d': { version: '1.0.0' },
      },
    };
    const installed = { packages: { 'node_modules/a': { version: '1.0.0' }, 'node_modules/b': { version: '2.1.0' }, 'node_modules/e': { version: '1.0.0' } } };
    expect(p.lockMismatches(lock, installed)).toEqual(['b 装的是 2.1.0，lock 要 2.0.0', 'd 没装', 'e lock 里没有']);
    expect(p.lockMismatches(lock, { packages: { 'node_modules/a': { version: '1.0.0' }, 'node_modules/b': { version: '2.0.0' }, 'node_modules/d': { version: '1.0.0' } } })).toEqual([]);
  });
});

describe('命令行参数', () => {
  it('认得的参数', () => {
    expect(p.parseArgs(['--mode', 'dev', '--quota-7d', '0.42', '--quota-5h=0.1', '--resets-at', '1797127200', '--before-push'])).toEqual({
      mode: 'dev',
      quota7d: 0.42,
      quota5h: 0.1,
      resetsAt: 1797127200,
      beforePush: true,
    });
    expect(p.parseArgs(['--only', 'rules']).only).toEqual(['rules']);
    expect(() => p.parseArgs(['--only'])).toThrow();
    expect(() => p.parseArgs(['--quota-7d'])).toThrow();
    expect(() => p.parseArgs(['--what'])).toThrow();
  });
});

// ───────── 临时 git 仓：远端（裸仓）+ 本机检出 ─────────

const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((f) => rmSync(f, { recursive: true, force: true })));

const AGENTS = '# AGENTS\n\n## 按任务去哪看\n\n- 规则 → [`guide/RULE.md`](guide/RULE.md)\n\n## 别的\n';

function fixture() {
  const folder = mkdtempSync(join(tmpdir(), 'yuzu-evolve-'));
  folders.push(folder);
  const remote = join(folder, 'remote.git');
  const seed = join(folder, 'seed');
  const work = join(folder, 'work');
  const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const identity = (cwd: string) => {
    run(cwd, 'config', 'user.name', 'test');
    run(cwd, 'config', 'user.email', 'test@example.test');
    run(cwd, 'config', 'commit.gpgsign', 'false');
  };
  const commit = (cwd: string, files: Record<string, string>, msg: string) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(cwd, path, '..'), { recursive: true });
      writeFileSync(join(cwd, path), content);
    }
    run(cwd, 'add', '-A');
    run(cwd, 'commit', '--quiet', '-m', msg);
  };
  mkdirSync(seed);
  run(folder, 'init', '--quiet', '--bare', '-b', 'main', remote);
  run(seed, 'init', '--quiet', '-b', 'main');
  identity(seed);
  run(seed, 'remote', 'add', 'origin', remote);
  commit(seed, { 'AGENTS.md': AGENTS, 'guide/RULE.md': '规则 1\n', 'package.json': '{"engines":{"node":">=20"}}\n' }, '起点');
  run(seed, 'push', '--quiet', 'origin', 'main');
  run(folder, 'clone', '--quiet', remote, work);
  identity(work);
  run(work, 'switch', '--quiet', '-c', 'claude/x');
  return { seed, work, run, commit };
}

interface Check {
  key: string;
  status: string;
  detail: string;
}
/** 结果里某一项（没有这一项返回 undefined） */
const item = (r: { checks: Check[] }, key: string): Check | undefined => r.checks.find((c) => c.key === key);

describe('代码新鲜、规则新鲜（真的 git）', () => {
  it('最新的分支 ✓；main 又往前走了，fetch 以后报「本机记录过期」、代码新鲜与规则新鲜都 ✗', () => {
    const { seed, work, commit } = fixture();
    const deps = { ...p.defaultDeps(work), gh: () => ({}), ghAll: () => [] };
    const fresh = p.runPreflight({ mode: 'sense', beforePush: true }, deps);
    expect(item(fresh, 'code')).toMatchObject({ status: 'ok' });
    expect(item(fresh, 'rules')).toMatchObject({ status: 'warn' }); // EVOLUTION.md 与 skill 在这个仓里没有
    expect(fresh.exitCode).toBe(0);

    commit(seed, { 'guide/RULE.md': '规则 2\n' }, '改规则');
    execFileSync('git', ['push', '--quiet', 'origin', 'main'], { cwd: seed });
    const stale = p.runPreflight({ mode: 'sense', beforePush: true }, deps);
    expect(stale.mainBefore).not.toBe(stale.mainAfter);
    const code = item(stale, 'code');
    expect(code?.status).toBe('fail');
    expect(code?.detail).toMatch(/本机记录过期/);
    expect(code?.detail).toMatch(/git switch -C claude\/x origin\/main/);
    const rules = item(stale, 'rules');
    expect(rules?.status).toBe('fail');
    expect(rules?.detail).toMatch(/guide\/RULE\.md/);
    expect(stale.exitCode).toBe(1);
    expect(fresh.fingerprint).not.toBe(stale.fingerprint);
  });

  it('本分支自己改的规则文件标「本分支改动」，不算过期；有自己的提交时提示合 main', () => {
    const { seed, work, commit } = fixture();
    const deps = { ...p.defaultDeps(work), gh: () => ({}), ghAll: () => [] };
    commit(work, { 'guide/RULE.md': '规则 1（本分支改）\n' }, '本分支改规则');
    const mine = p.runPreflight({ mode: 'sense', beforePush: true }, deps);
    expect(item(mine, 'rules')).toMatchObject({ status: 'warn' });
    expect(item(mine, 'rules')?.detail).toMatch(/本分支改动：guide\/RULE\.md/);

    commit(seed, { 'other.txt': '1\n' }, 'main 往前');
    execFileSync('git', ['push', '--quiet', 'origin', 'main'], { cwd: seed });
    const behind = p.runPreflight({ mode: 'sense', beforePush: true }, deps);
    expect(item(behind, 'code')?.detail).toMatch(/git merge origin\/main/);
  });

  it('--only rules（CI 的「规则新鲜（进化线）」）：只落后 main 的普通提交不拦；规则文件落后就不过，并给出修法', () => {
    const { seed, work, commit } = fixture();
    const deps = { ...p.defaultDeps(work), gh: () => ({}), ghAll: () => [] };
    commit(work, { 'src/a.ts': 'x\n' }, '本分支改代码');
    commit(seed, { 'other.txt': '1\n' }, 'main 往前（不碰规则）');
    execFileSync('git', ['push', '--quiet', 'origin', 'main'], { cwd: seed });
    const ok = p.runPreflight({ mode: 'sense', only: ['rules'] }, deps);
    expect(ok.checks.map((c: { key: string }) => c.key)).toEqual(['rules']);
    expect(item(ok, 'rules')?.status).not.toBe('fail');
    expect(ok.exitCode).toBe(0);

    commit(seed, { 'guide/RULE.md': '规则 2\n' }, 'main 改规则');
    execFileSync('git', ['push', '--quiet', 'origin', 'main'], { cwd: seed });
    const stale = p.runPreflight({ mode: 'sense', only: ['rules'] }, deps);
    expect(item(stale, 'rules')).toMatchObject({ status: 'fail' });
    expect(item(stale, 'rules')?.detail).toMatch(/落后 origin\/main.*guide\/RULE\.md/);
    expect(item(stale, 'rules')?.detail).toContain(p.RULES_FIX);
    expect(stale.exitCode).toBe(1);
    expect(p.formatText(stale)).toMatch(/只查 规则新鲜/);

    // 照修法合了 main 就过
    execFileSync('git', ['merge', '--quiet', '--no-edit', 'origin/main'], { cwd: work });
    expect(p.runPreflight({ mode: 'sense', only: ['rules'] }, deps).exitCode).toBe(0);
    expect(() => p.runPreflight({ mode: 'sense', only: ['what'] }, deps)).toThrow(/--only/);
  });

  it('本分支和 main 分叉以后都改了同一份规则：本分支那份缺 main 后来加的，算落后，不当「本分支改动」放过', () => {
    const { seed, work, commit } = fixture();
    const deps = { ...p.defaultDeps(work), gh: () => ({}), ghAll: () => [] };
    commit(work, { 'guide/RULE.md': '规则 1（本分支改）\n' }, '本分支改规则');
    commit(seed, { 'guide/RULE.md': '规则 1\n规则 2（main 加的）\n' }, 'main 也改');
    execFileSync('git', ['push', '--quiet', 'origin', 'main'], { cwd: seed });
    const r = p.runPreflight({ mode: 'sense', only: ['rules'] }, deps);
    expect(item(r, 'rules')).toMatchObject({ status: 'fail' });
    expect(item(r, 'rules')?.detail).toMatch(/guide\/RULE\.md/);
  });

  it('超过 1 MB 的规则文件照样读得出来，不当成「main 上没有」（PENDING_DECISIONS.md 有几百 KB，写脚本时踩过）', () => {
    const { seed, work, commit } = fixture();
    commit(seed, { 'guide/RULE.md': '规则\n'.repeat(400_000) }, '大文件');
    execFileSync('git', ['push', '--quiet', 'origin', 'main'], { cwd: seed });
    execFileSync('git', ['pull', '--quiet', '--ff-only', 'origin', 'main'], { cwd: work });
    const r = p.runPreflight({ mode: 'sense', beforePush: true }, { ...p.defaultDeps(work), gh: () => ({}), ghAll: () => [] });
    const rules = item(r, 'rules');
    expect(rules?.status).toBe('warn');
    expect(rules?.detail).not.toMatch(/RULE\.md/);
  });

  it('--before-push 只跑三项；--offline 不 fetch，没 ✗ 也不算通过', () => {
    const { work } = fixture();
    const deps = { ...p.defaultDeps(work), gh: () => ({}), ghAll: () => [] };
    const push = p.runPreflight({ mode: 'dev', beforePush: true }, deps);
    expect(push.checks.map((c: { key: string }) => c.key).sort()).toEqual(['code', 'migrations', 'rules']);
    // 依赖项用一对空的 lock 文件（临时仓里没装依赖），只看「未查」怎么算
    const read = (rel: string) => (rel.endsWith('package-lock.json') ? '{"packages":{}}' : deps.read(rel));
    const off = p.runPreflight({ mode: 'sense', offline: true }, { ...deps, read });
    expect(item(off, 'deps')).toMatchObject({ status: 'ok' });
    expect(item(off, 'code')).toMatchObject({ status: 'skip' });
    expect(off.exitCode).toBe(2);
  });

  it('新增的迁移没在 #384 占号 ✗，占了 ✓', () => {
    const { work, commit } = fixture();
    commit(work, { 'src/server/migrations/999_x.sql': 'select 1;\n' }, '加迁移');
    const base = p.defaultDeps(work);
    const none = p.runPreflight({ mode: 'sense', beforePush: true }, { ...base, ghAll: () => [{ body: '占 `998`' }] });
    expect(item(none, 'migrations')).toMatchObject({ status: 'fail' });
    const ok = p.runPreflight({ mode: 'sense', beforePush: true }, { ...base, ghAll: () => [{ body: '占 `998`–`999`｜主线' }] });
    expect(item(ok, 'migrations')).toMatchObject({ status: 'ok' });
  });

  it('开发会话：没额度读数 ✗；别人开着的进化线 PR 到了档位 ✗；台账暂停 ✗；main 红 ✗', () => {
    const { work } = fixture();
    const base = p.defaultDeps(work);
    const pr = (n: number, ref: string) => ({ number: n, head: { ref }, labels: [{ name: '进化' }] });
    const gh =
      (labels: string[], conclusion = 'success') =>
      (path: string) =>
        path.includes('/check-runs')
          ? { check_runs: [{ name: 'CI 结论（全量）', status: 'completed', conclusion, started_at: '2026-12-11T00:00:00Z' }] }
          : { labels: labels.map((name) => ({ name })) };
    const noQuota = p.runPreflight({ mode: 'dev' }, { ...base, gh: gh([]), ghAll: () => [] });
    expect(item(noQuota, 'quota')).toMatchObject({ status: 'fail' });

    const full = p.runPreflight({ mode: 'dev', quota7d: 0.6, quota5h: 0.1 }, { ...base, gh: gh([]), ghAll: () => [pr(1, 'claude/other')] });
    expect(item(full, 'openPrs')).toMatchObject({ status: 'fail' });
    const ownOnly = p.runPreflight({ mode: 'dev', quota7d: 0.6, quota5h: 0.1 }, { ...base, gh: gh([]), ghAll: () => [pr(2, 'claude/x')] });
    expect(item(ownOnly, 'openPrs')).toMatchObject({ status: 'ok' });
    expect(item(ownOnly, 'quota')).toMatchObject({ status: 'ok' });

    const busy = p.runPreflight({ mode: 'dev', quota7d: 0.78, quota5h: 0.1 }, { ...base, gh: gh([]), ghAll: () => [] });
    expect(item(busy, 'quota')).toMatchObject({ status: 'fail' });
    const sense = p.runPreflight({ mode: 'sense', quota7d: 0.78, quota5h: 0.1 }, { ...base, gh: gh([]), ghAll: () => [] });
    expect(item(sense, 'quota')).toMatchObject({ status: 'ok' });

    const paused = p.runPreflight({ mode: 'sense' }, { ...base, gh: gh(['进化暂停']), ghAll: () => [] });
    expect(item(paused, 'pause')).toMatchObject({ status: 'fail' });
    const red = p.runPreflight({ mode: 'sense' }, { ...base, gh: gh([], 'failure'), ghAll: () => [] });
    expect(item(red, 'mainCi')).toMatchObject({ status: 'fail' });
  });
});
