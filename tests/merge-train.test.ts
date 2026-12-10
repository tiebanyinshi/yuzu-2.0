// 合并列车（scripts/ci/merge-train.mjs，docs/MERGE_FLOW.md 第 3.2 节）：用临时的 git 裸仓当远端、假的 GitHub 接口，
// 把编组、版本号、全量、原子到站、失败拆半、main 被人抢先、上车以后又推提交这些情形真跑一遍。不要数据库、不连 GitHub。
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import * as t from '../scripts/ci/merge-train.mjs';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import { classifyFront } from '../scripts/check-line-scope.mjs';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import { classifyFile } from '../scripts/plan-rules.mjs';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import { isReleaseWorthyFile } from '../scripts/ci/next-release.mjs';

const REPO = 'fixture/repo';
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true })));

type Git = ((args: string[]) => string) & { try: (args: string[]) => { ok: boolean; out: string; err: string }; cwd: string };
interface Pr {
  number: number;
  title: string;
  state: string;
  draft: boolean;
  merged: boolean;
  base: { ref: string };
  head: { sha: string; ref: string; repo: { full_name: string } };
  labels: { name: string }[];
  labeledAt: string;
}
interface Run {
  id: number;
  status: string;
  conclusion: string;
  html_url: string;
  head_sha: string;
  branch: string;
}

/** 一个有 main、v1.2.3 标签的远端，一个开发用的检出，一个列车用的检出，加一套假的 GitHub 接口 */
function fixture() {
  const folder = mkdtempSync(join(tmpdir(), 'yuzu-train-'));
  folders.push(folder);
  const remote = join(folder, 'remote.git');
  const dev = join(folder, 'dev');
  const train = join(folder, 'train');
  const raw = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  mkdirSync(dev);
  raw(folder, 'init', '--quiet', '--bare', '-b', 'main', remote);
  raw(dev, 'init', '--quiet', '-b', 'main');
  const identity = (cwd: string) => {
    raw(cwd, 'config', 'user.name', 'test');
    raw(cwd, 'config', 'user.email', 'test@example.test');
    raw(cwd, 'config', 'commit.gpgsign', 'false');
    raw(cwd, 'config', 'tag.gpgsign', 'false');
  };
  identity(dev);
  raw(dev, 'remote', 'add', 'origin', remote);
  const write = (cwd: string, file: string, text: string) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  };
  const pkg = (version: string) => JSON.stringify({ name: 'train-fixture', version }, null, 2) + '\n';
  const lock = (version: string) => JSON.stringify({ name: 'train-fixture', version, packages: { '': { version } } }, null, 2) + '\n';
  write(dev, 'package.json', pkg('1.2.3'));
  write(dev, 'package-lock.json', lock('1.2.3'));
  write(dev, 'CHANGELOG.md', '# 变更记录\n\n## v1.2.3 · 旧的一版\n\n- 以前的事\n');
  write(dev, 'src/app.js', 'export const lines = [\n  1,\n  2,\n  3,\n];\n');
  write(dev, 'manual/a.md', '# 文档\n');
  write(dev, '.github/workflows/ci.yml', 'name: CI\n');
  raw(dev, 'add', '.');
  raw(dev, 'commit', '--quiet', '-m', 'v1.2.3');
  raw(dev, 'tag', '-a', 'v1.2.3', '-m', '柚子 yuzu v1.2.3');
  raw(dev, 'push', '--quiet', '-u', 'origin', 'main', '--tags');
  raw(folder, 'clone', '--quiet', remote, train);
  identity(train);

  const prs = new Map<number, Pr>();
  const state = {
    comments: [] as { number: number; body: string }[],
    dispatched: [] as { workflow: string; ref: string; inputs: Record<string, string> }[],
    runs: [] as Run[],
    deletedBranches: [] as string[],
    red: new Set<string>(),
    /** 派发全量 CI 的那一刻做点别的（模拟有人直接合并、上车的人又推提交） */
    onDispatch: null as null | ((branch: string, count: number) => void),
    /** 候选提交的全量 CI 过不过：默认看树里有没有 BROKEN 这个文件 */
    verdict: (sha: string) => (raw(remote, 'ls-tree', '--name-only', sha).split('\n').includes('BROKEN') ? 'failure' : 'success'),
    /** 这次 CI 是不是全量（有没有「CI 结论（全量）」） */
    full: true,
    /** 派发出去的全量先「跑着」几轮查询才出结论（默认 0：一派发就出结论） */
    pending: 0,
    /** 每查一次还在跑的全量时做点别的（模拟全量跑到一半有人直接合并） */
    onPoll: null as null | ((run: Run, left: number) => void),
    cancelled: [] as number[],
  };
  const left = new Map<number, number>();
  const remoteSha = (ref: string) => {
    try {
      return raw(remote, 'rev-parse', '--verify', '--quiet', ref);
    } catch {
      return '';
    }
  };
  const isMerged = (sha: string) => {
    try {
      raw(remote, 'merge-base', '--is-ancestor', sha, 'refs/heads/main');
      return true;
    } catch {
      return false;
    }
  };
  let clock = 0;

  /** 开一个 PR：从 base（默认现在的 main）开分支、改文件、推上去，带「上车」标签 */
  function openPr(number: number, files: Record<string, string | null>, { base = 'origin/main', label = true, title = `改动 ${number}`, priority = false } = {}): Pr {
    const branch = `claude/pr-${number}`;
    raw(dev, 'fetch', '--quiet', 'origin');
    raw(dev, 'checkout', '--quiet', '-B', branch, base);
    for (const [file, text] of Object.entries(files)) {
      if (text === null) raw(dev, 'rm', '--quiet', file);
      else write(dev, file, text);
    }
    raw(dev, 'add', '-A');
    raw(dev, 'commit', '--quiet', '-m', title);
    const sha = raw(dev, 'rev-parse', 'HEAD');
    raw(dev, 'push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${branch}`, `HEAD:refs/pull/${number}/head`);
    clock += 1;
    const labels = [...(label ? [{ name: '上车' }] : []), ...(priority ? [{ name: '插队' }] : [])];
    const pr: Pr = {
      number,
      title,
      state: 'open',
      draft: false,
      merged: false,
      base: { ref: 'main' },
      head: { sha, ref: branch, repo: { full_name: REPO } },
      labels,
      labeledAt: `2026-12-10T00:00:${String(clock).padStart(2, '0')}Z`,
    };
    prs.set(number, pr);
    return pr;
  }
  /** 不经过列车直接往 main 上推一个提交（模拟别人点了合并按钮） */
  function directCommit(file: string, text: string) {
    raw(dev, 'fetch', '--quiet', 'origin');
    raw(dev, 'checkout', '--quiet', '--detach', 'origin/main');
    write(dev, file, text);
    raw(dev, 'add', '-A');
    raw(dev, 'commit', '--quiet', '-m', `直接合并 ${file}`);
    raw(dev, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main');
    return raw(dev, 'rev-parse', 'HEAD');
  }
  /** PR 的分支又推了一个提交；updateApi 为 false 时接口里还是旧的头提交（列车读到的是旧的） */
  function pushMore(number: number, file: string, text: string, { updateApi = true } = {}) {
    const pr = prs.get(number)!;
    raw(dev, 'checkout', '--quiet', '-B', pr.head.ref, pr.head.sha);
    write(dev, file, text);
    raw(dev, 'add', '-A');
    raw(dev, 'commit', '--quiet', '-m', `再改 ${file}`);
    const sha = raw(dev, 'rev-parse', 'HEAD');
    raw(dev, 'push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${pr.head.ref}`, `HEAD:refs/pull/${number}/head`);
    if (updateApi) pr.head = { ...pr.head, sha };
    return sha;
  }

  const api = {
    queue: (label: string) =>
      [...prs.values()].filter((p) => p.state === 'open' && !isMerged(p.head.sha) && p.labels.some((l) => l.name === label)).map((p) => ({ number: p.number, labels: p.labels.map((l) => l.name) })),
    pr: (number: number) => {
      const p = prs.get(number)!;
      const merged = isMerged(p.head.sha);
      return { ...p, head: { ...p.head, repo: { ...p.head.repo } }, labels: [...p.labels], merged, state: merged ? 'closed' : p.state };
    },
    labeledAt: (number: number) => prs.get(number)!.labeledAt,
    checkRuns: (sha: string) => [{ name: 'CI 结论（按改动挑选）', status: 'completed', conclusion: state.red.has(sha) ? 'failure' : 'success', started_at: '2026-12-10T00:00:00Z' }],
    removeLabel: (number: number, label: string) => {
      const p = prs.get(number)!;
      p.labels = p.labels.filter((l) => l.name !== label);
    },
    comment: (number: number, body: string) => void state.comments.push({ number, body }),
    dispatch: (workflow: string, ref: string, inputs: Record<string, string> = {}) => {
      state.dispatched.push({ workflow, ref, inputs });
      if (workflow !== 'ci.yml') return;
      const sha = remoteSha(`refs/heads/${ref}`);
      const id = state.runs.length + 1;
      left.set(id, state.pending);
      state.runs.push({ id, status: state.pending > 0 ? 'in_progress' : 'completed', conclusion: state.verdict(sha), html_url: `https://example.test/runs/${id}`, head_sha: sha, branch: ref });
      state.onDispatch?.(ref, state.dispatched.filter((d) => d.workflow === 'ci.yml').length);
    },
    findRun: (_workflow: string, branch: string, sha: string) => state.runs.find((r) => r.branch === branch && r.head_sha === sha) ?? null,
    run: (id: number) => {
      const run = state.runs.find((r) => r.id === id)!;
      const remaining = left.get(id) ?? 0;
      if (run.status !== 'completed') {
        state.onPoll?.(run, remaining);
        if (remaining <= 1) run.status = 'completed';
        left.set(id, remaining - 1);
      }
      return run;
    },
    runJobs: (id: number) => {
      const run = state.runs.find((r) => r.id === id)!;
      const jobs = [{ name: '静态检查 · 秒级用例 · 构建', status: 'completed', conclusion: 'success' }];
      if (run.conclusion !== 'success') jobs.push({ name: '集成测试（1/3）', status: 'completed', conclusion: 'failure' });
      if (state.full) jobs.push({ name: 'CI 结论（全量）', status: 'completed', conclusion: run.conclusion });
      else jobs.push({ name: 'CI 结论（按改动挑选）', status: 'completed', conclusion: run.conclusion });
      return jobs;
    },
    cancelRun: (id: number) => {
      state.cancelled.push(id);
      const run = state.runs.find((r) => r.id === id)!;
      run.status = 'completed';
      run.conclusion = 'cancelled';
      return null;
    },
    deleteBranch: (branch: string) => {
      state.deletedBranches.push(branch);
      if (remoteSha(`refs/heads/${branch}`)) raw(remote, 'update-ref', '-d', `refs/heads/${branch}`);
    },
    branchSha: (branch: string) => remoteSha(`refs/heads/${branch}`),
  };

  const git: Git = t.gitAt(train);
  let tick = 0;
  const logs: string[] = [];
  const ctx = {
    api,
    git,
    repo: REPO,
    cfg: { ...t.TRAIN, pollMs: 1, findPollMs: 1, findRunTimeoutMs: 1000, ciTimeoutMs: 1000, maxStale: 3 },
    runId: 'r1',
    dryRun: false,
    log: (text: string) => void logs.push(text),
    sleep: async () => undefined,
    now: () => (tick += 1),
    deadline: 1_000_000,
    history: [] as { outcome: string; prs: number[]; run: string; tag: string; detail: string }[],
    bounced: [] as number[],
  };
  const mainLog = () => raw(remote, 'log', '--first-parent', '--format=%s', 'refs/heads/main').split('\n');
  const show = (file: string, ref = 'refs/heads/main') => raw(remote, 'show', `${ref}:${file}`);
  const has = (file: string, ref = 'refs/heads/main') => raw(remote, 'ls-tree', '-r', '--name-only', ref).split('\n').includes(file);
  const tags = () => raw(remote, 'tag', '--list').split('\n').filter(Boolean);
  const branches = () => raw(remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean);
  const ciRuns = () => state.dispatched.filter((d) => d.workflow === 'ci.yml');
  return { folder, remote, dev, train, raw, write, pkg, lock, prs, state, api, ctx, git, logs, openPr, directCommit, pushMore, remoteSha, mainLog, show, has, tags, branches, ciRuns };
}

describe('合并列车：规则', () => {
  const pr = (over: Record<string, unknown> = {}) => ({
    number: 7,
    state: 'open',
    merged: false,
    draft: false,
    base: { ref: 'main' },
    head: { sha: 'a'.repeat(40), ref: 'claude/x', repo: { full_name: REPO } },
    ...over,
  });
  const green = [{ name: 'CI 结论（按改动挑选）', status: 'completed', conclusion: 'success', started_at: '1' }];

  it('排队：插队的在前，其余按加标签的先后，同时的按 PR 号', () => {
    const q = [
      { number: 5, labeledAt: '2026-12-10T02:00:00Z' },
      { number: 9, labeledAt: '2026-12-10T01:00:00Z' },
      { number: 3, labeledAt: '2026-12-10T03:00:00Z', priority: true },
      { number: 4, labeledAt: '2026-12-10T01:00:00Z' },
    ];
    expect(t.orderQueue(q).map((x: { number: number }) => x.number)).toEqual([3, 4, 9, 5]);
  });

  it('上车条件：开着、不是草稿、往 main、本仓库的分支、最后一个提交上非草稿的「CI 结论」通过', () => {
    expect(t.boardingBlockers({ pr: pr(), checkRuns: green, repo: REPO })).toEqual([]);
    const why = (over: Record<string, unknown>, runs: unknown[] = green) => t.boardingBlockers({ pr: pr(over), checkRuns: runs, repo: REPO }).join('｜');
    expect(why({ draft: true })).toContain('草稿');
    expect(why({ state: 'closed' })).toContain('不是开着的');
    expect(why({ base: { ref: 'release' } })).toContain('列车只开往 main');
    expect(why({ head: { sha: 'b'.repeat(40), ref: 'x', repo: { full_name: 'someone/fork' } } })).toContain('不在本仓库');
    expect(why({}, [])).toContain('没有非草稿');
    expect(why({}, [{ name: 'CI 结论（草稿快检）', status: 'completed', conclusion: 'success', started_at: '1' }])).toContain('没有非草稿');
    expect(why({}, [{ name: 'CI 结论（全量）', status: 'in_progress', conclusion: null, started_at: '1' }])).toContain('还没出结论');
    expect(why({}, [{ name: 'CI 结论（全量）', status: 'completed', conclusion: 'failure', started_at: '1' }])).toContain('failure');
  });

  it('对半拆、合并提交的标题、认工作流文件', () => {
    expect(t.splitBatch([1, 2, 3, 4, 5])).toEqual([
      [1, 2, 3],
      [4, 5],
    ]);
    expect(t.splitBatch([1, 2])).toEqual([[1], [2]]);
    expect(t.mergeMessage({ number: 12, title: ' 【主线】改一下 ', head: { ref: 'claude/x', repo: { full_name: 'owner/repo' } } })).toBe(
      'Merge pull request #12 from owner/claude/x\n\n【主线】改一下',
    );
    expect(t.touchesWorkflows(['src/a.ts', '.github/workflows/ci.yml'])).toBe(true);
    expect(t.touchesWorkflows(['.github/actions/npm-ci/action.yml', 'manual/a.md'])).toBe(false);
  });

  it('候选提交的 CI：整次成功而且有通过的「CI 结论（全量）」才算；不是全量的、被取消的、没跑完的都不算', () => {
    const job = (name: string, conclusion: string) => ({ name, status: 'completed', conclusion });
    const done = (conclusion: string) => ({ status: 'completed', conclusion });
    expect(t.ciPassed(done('success'), [job('静态检查', 'success'), job('演示数据', 'skipped'), job('CI 结论（全量）', 'success')]).ok).toBe(true);
    expect(t.ciPassed(done('success'), [job('CI 结论（按改动挑选）', 'success')]).reason).toContain('不是全量');
    const red = t.ciPassed(done('failure'), [job('集成测试（2/3）', 'failure'), job('CI 结论（全量）', 'failure')]);
    expect(red.ok).toBe(false);
    expect(red.failed).toEqual(['集成测试（2/3）', 'CI 结论（全量）']);
    expect(t.ciPassed(done('cancelled'), []).ok).toBe(false);
    expect(t.ciPassed({ status: 'in_progress', conclusion: null }, []).reason).toContain('没有跑完');
  });

  it('变更记录碎片并进 CHANGELOG.md：写上版本号、后合进来的在上面、原有内容不动；不出版本写「下一版」', () => {
    const before = '# 变更记录\n\n## v1.2.3 · 旧的一版\n\n- 以前的事\n';
    const fragments = [
      { name: '11.md', text: '## 第一件\n\n- 甲\n' },
      { name: '12.md', text: '## 下一版 · 第二件\n\n- 乙\n- 丙\n' },
      { name: 'README.md.bak.md', text: '' },
    ];
    const after = t.assembleChangelog(before, fragments, { version: '1.2.4', order: [11, 12] });
    expect(after).toBe('# 变更记录\n\n## v1.2.4 · 第二件\n\n- 乙\n- 丙\n\n## v1.2.4 · 第一件\n\n- 甲\n\n## v1.2.3 · 旧的一版\n\n- 以前的事\n');
    expect(t.assembleChangelog(before, fragments.slice(0, 1), {})).toContain('## 下一版 · 第一件\n\n- 甲\n\n## v1.2.3');
    // 没写小标题的碎片：内容照收，补一个带 PR 号的小标题
    expect(t.assembleChangelog(before, [{ name: '13.md', text: '- 只有一行\n' }], { version: '1.2.4' })).toContain('## v1.2.4 · #13\n\n- 只有一行\n\n## v1.2.3');
    // 没有碎片：一个字不改
    expect(t.assembleChangelog(before, [], { version: '1.2.4' })).toBe(before);
    // 直接合并留下的碎片：已经随某个版本发出去的写那个版本（不写这一班的），排在这一班的下面、新的版本在上；
    // 还没发出去的跟这一班的版本
    const leftovers = [
      { name: '7.md', text: '## 早先直接合并的\n\n- 丁\n' },
      { name: '8.md', text: '## 下一版 · 后来直接合并的\n\n- 戊\n' },
      { name: '9.md', text: '## 还没发出去的\n\n- 己\n' },
      { name: '11.md', text: '## 这一班的\n\n- 甲\n' },
    ];
    const mixed = t.assembleChangelog(before, leftovers, { version: '1.2.6', order: [11], shipped: { '7.md': '1.2.4', '8.md': '1.2.5' } });
    expect(mixed.split('\n').filter((l: string) => l.startsWith('## '))).toEqual([
      '## v1.2.6 · 这一班的',
      '## v1.2.6 · 还没发出去的',
      '## v1.2.5 · 后来直接合并的',
      '## v1.2.4 · 早先直接合并的',
      '## v1.2.3 · 旧的一版',
    ]);
    // 这一班不出版本：自己的碎片写「下一版」，已经发出去的照旧写它的版本
    const quiet = t.assembleChangelog(before, leftovers.slice(0, 1).concat(leftovers.slice(3)), { order: [11], shipped: { '7.md': '1.2.4' } });
    expect(quiet.split('\n').filter((l: string) => l.startsWith('## '))).toEqual(['## 下一版 · 这一班的', '## v1.2.4 · 早先直接合并的', '## v1.2.3 · 旧的一版']);
  });
});

describe('合并列车：编组、全量、到站', () => {
  it('一班三个 PR（有落后 main 的）：一次全量、main 快进、版本号提交与标签同一个提交、PR 的分支删掉', async () => {
    const f = fixture();
    const a = f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    const moved = f.directCommit('manual/later.md', '# 后来的\n'); // main 往前走了，#1 落后
    const b = f.openPr(2, { 'src/b.js': 'export const b = 1;\n' });
    const c = f.openPr(3, { 'manual/c.md': '# 丙\n' });
    const result = await t.runTrain(f.ctx);

    expect(result.remaining).toBe(0);
    expect(f.ctx.history.map((h) => h.outcome)).toEqual(['landed']);
    expect(f.ciRuns()).toEqual([{ workflow: 'ci.yml', ref: 'train/r1-1', inputs: { train_base: moved } }]);
    expect(f.mainLog().slice(0, 5)).toEqual([
      'chore(release): v1.2.4 [skip ci]',
      'Merge pull request #3 from fixture/claude/pr-3',
      'Merge pull request #2 from fixture/claude/pr-2',
      'Merge pull request #1 from fixture/claude/pr-1',
      '直接合并 manual/later.md',
    ]);
    const tip = f.remoteSha('refs/heads/main');
    expect(f.remoteSha('refs/tags/v1.2.4^{commit}')).toBe(tip);
    expect(f.raw(f.remote, 'cat-file', '-t', 'refs/tags/v1.2.4')).toBe('tag');
    expect(JSON.parse(f.show('package.json')).version).toBe('1.2.4');
    expect(JSON.parse(f.show('package-lock.json')).packages[''].version).toBe('1.2.4');
    expect(f.raw(f.remote, 'diff', '--name-only', 'refs/heads/main^', 'refs/heads/main').split('\n')).toEqual(['package-lock.json', 'package.json']);
    for (const file of ['src/a.js', 'src/b.js', 'manual/c.md', 'manual/later.md']) expect(f.has(file)).toBe(true);
    // 全量 CI 测的就是到站的那个提交
    expect(f.state.runs[0]!.head_sha).toBe(tip);
    // 善后：三个 PR 都记为已合并、标签摘了、留了言、分支删了；列车的分支也删了
    for (const pr of [a, b, c]) {
      expect(f.api.pr(pr.number).merged).toBe(true);
      expect(f.prs.get(pr.number)!.labels).toEqual([]);
      expect(f.state.comments.filter((x) => x.number === pr.number).map((x) => x.body)[0]).toContain('到站了');
    }
    expect(f.state.comments[0]!.body).toContain('v1.2.4');
    expect(f.state.comments[0]!.body).toContain('自动留言');
    expect(f.branches()).toEqual(['main']);
  });

  it('只有文档的一班：不递增版本号、不打标签', async () => {
    const f = fixture();
    f.openPr(1, { 'manual/x.md': '# 新文档\n' });
    await t.runTrain(f.ctx);
    expect(f.ctx.history.map((h) => [h.outcome, h.tag])).toEqual([['landed', '']]);
    expect(f.mainLog()[0]).toBe('Merge pull request #1 from fixture/claude/pr-1');
    expect(f.tags()).toEqual(['v1.2.3']);
    expect(JSON.parse(f.show('package.json')).version).toBe('1.2.3');
    expect(f.state.comments[0]!.body).toContain('不出版本');
  });

  it('PR 自己升了中版本：直接在候选提交上打那个标签，不再加版本号提交', async () => {
    const f = fixture();
    f.openPr(1, { 'package.json': f.pkg('1.3.0'), 'package-lock.json': f.lock('1.3.0'), 'src/a.js': 'export const a = 1;\n' });
    await t.runTrain(f.ctx);
    expect(f.mainLog()[0]).toBe('Merge pull request #1 from fixture/claude/pr-1');
    expect(f.tags()).toEqual(['v1.2.3', 'v1.3.0']);
    expect(f.remoteSha('refs/tags/v1.3.0^{commit}')).toBe(f.remoteSha('refs/heads/main'));
  });

  it('一班里有一个坏的：对半拆，找出来请下车，其余照常到站（4 个 PR 跑 5 次全量）', async () => {
    const f = fixture();
    f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    f.openPr(2, { 'src/b.js': 'export const b = 1;\n' });
    f.openPr(3, { BROKEN: '合进去以后全量会红\n', 'src/c.js': 'export const c = 1;\n' });
    f.openPr(4, { 'src/d.js': 'export const d = 1;\n' });
    await t.runTrain(f.ctx);

    expect(f.ctx.history.map((h) => [h.outcome, h.prs])).toEqual([
      ['failed', [1, 2, 3, 4]],
      ['landed', [1, 2]],
      ['failed', [3, 4]],
      ['failed', [3]],
      ['landed', [4]],
    ]);
    expect(f.ciRuns()).toHaveLength(5);
    for (const file of ['src/a.js', 'src/b.js', 'src/d.js']) expect(f.has(file)).toBe(true);
    expect(f.has('src/c.js')).toBe(false);
    expect(f.has('BROKEN')).toBe(false);
    expect(f.tags()).toEqual(['v1.2.3', 'v1.2.4', 'v1.2.5']);
    expect(f.remoteSha('refs/tags/v1.2.5^{commit}')).toBe(f.remoteSha('refs/heads/main'));
    // #3 还开着、标签摘了、留言带那次全量 CI 的链接与没过的 job；它的分支没被删
    expect(f.api.pr(3).state).toBe('open');
    expect(f.prs.get(3)!.labels).toEqual([]);
    const said = f.state.comments.filter((c) => c.number === 3).map((c) => c.body);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('https://example.test/runs/4');
    expect(said[0]).toContain('集成测试（1/3）');
    expect(f.branches()).toEqual(['claude/pr-3', 'main']);
    // 没到站的那几次没有留下标签（原子推送）
    expect(f.state.runs.filter((r) => r.conclusion === 'failure')).toHaveLength(3);
  });

  it('两个 PR 改同一处：先上车的到站，后一个请下车并列出冲突的文件', async () => {
    const f = fixture();
    f.openPr(1, { 'src/app.js': 'export const lines = [\n  1,\n  22,\n  3,\n];\n' });
    f.openPr(2, { 'src/app.js': 'export const lines = [\n  1,\n  222,\n  3,\n];\n' });
    await t.runTrain(f.ctx);
    expect(f.ctx.history.map((h) => [h.outcome, h.prs])).toEqual([['landed', [1]]]);
    expect(f.show('src/app.js')).toContain('22,');
    expect(f.api.pr(2).state).toBe('open');
    expect(f.prs.get(2)!.labels).toEqual([]);
    const said = f.state.comments.find((c) => c.number === 2)!.body;
    expect(said).toContain('有冲突');
    expect(said).toContain('`src/app.js`');
    // 冲突没有留在列车的工作目录里
    expect(f.git(['status', '--porcelain'])).toBe('');
  });

  it('改到 .github/workflows/ 的 PR 列车不带（工作流令牌推不了），留言改用直接合并；别的照常到站', async () => {
    const f = fixture();
    f.openPr(1, { '.github/workflows/ci.yml': 'name: CI\n# 改了\n' });
    f.openPr(2, { 'src/b.js': 'export const b = 1;\n' });
    await t.runTrain(f.ctx);
    expect(f.ctx.history.map((h) => [h.outcome, h.prs])).toEqual([['landed', [2]]]);
    expect(f.show('.github/workflows/ci.yml')).toBe('name: CI');
    const said = f.state.comments.find((c) => c.number === 1)!.body;
    expect(said).toContain('.github/workflows/');
    expect(said).toContain('--direct');
    expect(f.prs.get(1)!.labels).toEqual([]);
  });

  it('PR 把列车要读写的文件换成符号链接：不带（不照着链接去读写工作目录以外的文件），别的照常到站', async () => {
    const f = fixture();
    f.write(f.folder, 'secret.txt', '运行机上的机密\n');
    /** 在 PR 的分支上再提交一个符号链接 */
    const link = (number: number, file: string) => {
      const pr = f.prs.get(number)!;
      f.raw(f.dev, 'checkout', '--quiet', '-B', pr.head.ref, pr.head.sha);
      rmSync(join(f.dev, file), { force: true });
      mkdirSync(dirname(join(f.dev, file)), { recursive: true });
      symlinkSync(join(f.folder, 'secret.txt'), join(f.dev, file));
      f.raw(f.dev, 'add', '-A');
      f.raw(f.dev, 'commit', '--quiet', '-m', `把 ${file} 换成符号链接`);
      const sha = f.raw(f.dev, 'rev-parse', 'HEAD');
      f.raw(f.dev, 'push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${pr.head.ref}`, `HEAD:refs/pull/${number}/head`);
      pr.head = { ...pr.head, sha };
    };
    f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    link(1, 'changelog.d/1.md');
    f.openPr(2, { 'src/b.js': 'export const b = 1;\n' });
    link(2, 'CHANGELOG.md');
    f.openPr(3, { 'src/c.js': 'export const c = 1;\n', 'changelog.d/3.md': '## 第三件\n\n- 丙\n' });
    await t.runTrain(f.ctx);
    expect(f.ctx.history.map((h) => [h.outcome, h.prs])).toEqual([['landed', [3]]]);
    expect(f.show('CHANGELOG.md')).toContain('## v1.2.4 · 第三件');
    expect(f.show('CHANGELOG.md')).not.toContain('机密');
    expect(readFileSync(join(f.folder, 'secret.txt'), 'utf8')).toBe('运行机上的机密\n');
    expect(f.has('src/a.js')).toBe(false);
    expect(f.has('src/b.js')).toBe(false);
    expect(f.state.comments.find((c) => c.number === 1)!.body).toContain('`changelog.d/1.md`');
    expect(f.state.comments.find((c) => c.number === 2)!.body).toContain('不是普通文件');
    expect(f.prs.get(1)!.labels).toEqual([]);
    expect(f.prs.get(2)!.labels).toEqual([]);
  });

  it('合进来以后版本号不合规矩：当成这一班没过，拆半找出那个 PR 请下车，不停整趟列车；别的照常到站', async () => {
    const f = fixture();
    f.openPr(1, { 'package.json': f.pkg('v9.0.0'), 'package-lock.json': f.lock('v9.0.0') });
    f.openPr(2, { 'src/b.js': 'export const b = 1;\n' });
    await t.runTrain(f.ctx);
    expect(f.ctx.history.map((h) => [h.outcome, h.prs])).toEqual([
      ['failed', [1, 2]],
      ['failed', [1]],
      ['landed', [2]],
    ]);
    expect(f.ciRuns()).toHaveLength(1);
    expect(f.state.comments.find((c) => c.number === 1)!.body).toContain('版本号不合规矩');
    expect(f.prs.get(1)!.labels).toEqual([]);
    expect(f.tags()).toEqual(['v1.2.3', 'v1.2.4']);
    expect(JSON.parse(f.show('package.json')).version).toBe('1.2.4');
  });

  it('分支拉出来以后 main 的工作流改过：GitHub 放行就照常带；以工作流文件为由拒绝，就请它把 main 合进来，其余的重新编组', async () => {
    const setup = () => {
      const f = fixture();
      f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
      f.directCommit('.github/workflows/ci.yml', 'name: CI\n# main 上改了\n');
      f.openPr(2, { 'src/b.js': 'export const b = 1;\n' });
      return f;
    };
    // GitHub 放行：两个都到站，工作流文件是 main 上的那一份
    const a = setup();
    await t.runTrain(a.ctx);
    expect(a.ctx.history.map((h) => [h.outcome, h.prs])).toEqual([['landed', [1, 2]]]);
    expect(a.show('.github/workflows/ci.yml')).toBe('name: CI\n# main 上改了');

    // GitHub 拒绝（远端用钩子模仿：train/ 分支上新来的合并提交，相对哪个父提交带着工作流文件的差异就不收）
    const b = setup();
    const hook = join(b.remote, 'hooks', 'pre-receive');
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(
      hook,
      [
        '#!/bin/sh',
        'while read old new ref; do',
        '  case "$ref" in refs/heads/train/*) ;; *) continue ;; esac',
        '  for c in $(git rev-list "$new" --not --all); do',
        '    for p in $(git rev-list --parents -n 1 "$c" | cut -d\' \' -f2-); do',
        '      if ! git diff --quiet "$p" "$c" -- .github/workflows; then',
        '        echo "refusing to allow a GitHub App to create or update workflow .github/workflows/ci.yml without workflows permission" >&2',
        '        exit 1',
        '      fi',
        '    done',
        '  done',
        'done',
        '',
      ].join('\n'),
    );
    chmodSync(hook, 0o755);
    await t.runTrain(b.ctx);
    expect(b.ctx.history.map((h) => [h.outcome, h.prs])).toEqual([
      ['stale', [1, 2]],
      ['landed', [2]],
    ]);
    expect(b.has('src/a.js')).toBe(false);
    expect(b.has('src/b.js')).toBe(true);
    const said = b.state.comments.find((c) => c.number === 1)!.body;
    expect(said).toContain('工作流文件');
    expect(said).toContain('合进分支');
    expect(b.prs.get(1)!.labels).toEqual([]);
    expect(b.tags()).toEqual(['v1.2.3', 'v1.2.4']);
  });

  it('全量跑着的时候有人直接合并了：不强推，在新的 main 上重新编组、重新跑全量，不留孤儿标签', async () => {
    const f = fixture();
    f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    let direct = '';
    f.state.onDispatch = (_branch, count) => {
      if (count === 1) direct = f.directCommit('src/direct.js', 'export const direct = 1;\n');
    };
    await t.runTrain(f.ctx);
    expect(f.ctx.history.map((h) => h.outcome)).toEqual(['stale', 'landed']);
    expect(f.ciRuns().map((d) => d.inputs.train_base)).toEqual([f.remoteSha('v1.2.3^{commit}'), direct]);
    expect(f.mainLog().slice(0, 3)).toEqual(['chore(release): v1.2.4 [skip ci]', 'Merge pull request #1 from fixture/claude/pr-1', '直接合并 src/direct.js']);
    expect(f.has('src/direct.js')).toBe(true);
    expect(f.tags()).toEqual(['v1.2.3', 'v1.2.4']);
    expect(f.remoteSha('refs/tags/v1.2.4^{commit}')).toBe(f.remoteSha('refs/heads/main'));
    expect(f.branches()).toEqual(['main']);
  });

  it('全量还在跑的时候有人直接合并了：不等它跑完，取消这次全量、马上在新的 main 上重新编组（不白跑一整次）', async () => {
    const f = fixture();
    f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    f.state.pending = 5; // 每次全量要查 5 轮才出结论
    let direct = '';
    const polls: number[] = [];
    f.state.onPoll = (run) => {
      polls.push(run.id);
      if (run.id === 1 && !direct) direct = f.directCommit('src/direct.js', 'export const direct = 1;\n'); // 第一次全量刚开始跑（查第 1 轮的时候）
    };
    await t.runTrain(f.ctx);
    expect(f.ctx.history.map((h) => h.outcome)).toEqual(['stale', 'landed']);
    // 第一次全量：只查了 1 轮，下一轮之前就发现 main 动了，取消，没有等满 5 轮
    expect(f.state.cancelled).toEqual([1]);
    expect(f.state.runs[0]!.conclusion).toBe('cancelled');
    expect(polls.filter((id) => id === 1)).toHaveLength(1);
    expect(polls.filter((id) => id === 2)).toHaveLength(5);
    expect(f.logs.join('\n')).toContain('取消这次全量');
    // 第二次在新的 main 上编组、跑完、到站；没测过的组合没上 main，没有孤儿标签与分支
    expect(f.ciRuns().map((d) => d.inputs.train_base)).toEqual([f.remoteSha('v1.2.3^{commit}'), direct]);
    expect(f.mainLog().slice(0, 3)).toEqual(['chore(release): v1.2.4 [skip ci]', 'Merge pull request #1 from fixture/claude/pr-1', '直接合并 src/direct.js']);
    expect(f.state.runs[1]!.head_sha).toBe(f.remoteSha('refs/heads/main'));
    expect(f.tags()).toEqual(['v1.2.3', 'v1.2.4']);
    expect(f.branches()).toEqual(['main']);
  });

  it('全量跑着、main 没动：照常等到出结论，不取消', async () => {
    const f = fixture();
    f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    f.state.pending = 3;
    await t.runTrain(f.ctx);
    expect(f.ctx.history.map((h) => h.outcome)).toEqual(['landed']);
    expect(f.state.cancelled).toEqual([]);
    expect(f.ciRuns()).toHaveLength(1);
  });

  it('上车以后分支又推了提交（接口里还是旧的头提交）：请下车，不把没测过的提交带上 main', async () => {
    const f = fixture();
    f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    f.openPr(2, { 'src/b.js': 'export const b = 1;\n' });
    f.pushMore(2, 'src/b2.js', 'export const b2 = 1;\n', { updateApi: false });
    await t.runTrain(f.ctx);
    expect(f.ctx.history.map((h) => [h.outcome, h.prs])).toEqual([['landed', [1]]]);
    expect(f.has('src/b.js')).toBe(false);
    expect(f.state.comments.find((c) => c.number === 2)!.body).toContain('又有了新提交');
  });

  it('全量跑着的时候同车的人又推了提交：这一班作废重编，新提交的 CI 没过的请下车，其余到站', async () => {
    const f = fixture();
    f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    f.openPr(2, { 'src/b.js': 'export const b = 1;\n' });
    f.state.onDispatch = (_branch, count) => {
      if (count === 1) f.state.red.add(f.pushMore(2, 'src/b2.js', 'export const b2 = 1;\n'));
    };
    await t.runTrain(f.ctx);
    expect(f.ctx.history.map((h) => [h.outcome, h.prs])).toEqual([
      ['stale', [1, 2]],
      ['landed', [1]],
    ]);
    expect(f.has('src/a.js')).toBe(true);
    expect(f.has('src/b.js')).toBe(false);
    expect(f.state.comments.find((c) => c.number === 2)!.body).toContain('现在不能上车');
    // 第一次没到站：没有标签留在远端
    expect(f.tags()).toEqual(['v1.2.3', 'v1.2.4']);
  });

  it('PR 自己的 CI 没过就加了标签：请下车，不发车', async () => {
    const f = fixture();
    const a = f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    f.state.red.add(a.head.sha);
    await t.runTrain(f.ctx);
    expect(f.ciRuns()).toEqual([]);
    expect(f.prs.get(1)!.labels).toEqual([]);
    expect(f.state.comments[0]!.body).toContain('现在不能上车');
    expect(f.mainLog()[0]).toBe('v1.2.3');
  });

  it('候选提交上跑出来的不是全量：不算通过，不到站', async () => {
    const f = fixture();
    f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    f.state.full = false;
    await t.runTrain(f.ctx);
    expect(f.ctx.history.map((h) => h.outcome)).toEqual(['failed']);
    expect(f.mainLog()[0]).toBe('v1.2.3');
    expect(f.tags()).toEqual(['v1.2.3']);
  });

  it('一班最多带 maxBatch 个，剩下的下一班；插队的排最前', async () => {
    const f = fixture();
    f.ctx.cfg.maxBatch = 2;
    f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    f.openPr(2, { 'src/b.js': 'export const b = 1;\n' });
    f.openPr(3, { 'src/c.js': 'export const c = 1;\n' }, { priority: true });
    await t.runTrain(f.ctx);
    expect(f.ctx.history.map((h) => [h.outcome, h.prs])).toEqual([
      ['landed', [3, 1]],
      ['landed', [2]],
    ]);
    expect(f.tags()).toEqual(['v1.2.3', 'v1.2.4', 'v1.2.5']);
    expect(f.prs.get(3)!.labels).toEqual([]);
  });

  it('变更记录碎片：到站时并进 CHANGELOG.md、写上这一班的版本号，碎片删掉；都在版本号提交里', async () => {
    const f = fixture();
    f.openPr(11, { 'src/a.js': 'export const a = 1;\n', 'changelog.d/11.md': '## 第一件\n\n- 甲\n' });
    f.openPr(12, { 'src/b.js': 'export const b = 1;\n', 'changelog.d/12.md': '## 第二件\n\n- 乙\n' });
    await t.runTrain(f.ctx);
    expect(f.show('CHANGELOG.md')).toBe('# 变更记录\n\n## v1.2.4 · 第二件\n\n- 乙\n\n## v1.2.4 · 第一件\n\n- 甲\n\n## v1.2.3 · 旧的一版\n\n- 以前的事');
    expect(f.has('changelog.d/11.md')).toBe(false);
    expect(f.has('changelog.d/12.md')).toBe(false);
    expect(f.mainLog()[0]).toBe('chore(release): v1.2.4 [skip ci]');
    expect(f.raw(f.remote, 'diff', '--name-only', 'refs/heads/main^', 'refs/heads/main').split('\n')).toEqual([
      'CHANGELOG.md',
      'changelog.d/11.md',
      'changelog.d/12.md',
      'package-lock.json',
      'package.json',
    ]);
  });

  it('直接合并的 PR 留下的碎片：并进来时写它实际发出去的那个版本，不写这一班的；还没发出去的跟这一班', async () => {
    const f = fixture();
    // #7 直接合并，机器人随后提交了 v1.2.4 的版本号并打标（release-tag.yml 干的事）：碎片留在 main 上，已经随 v1.2.4 发出去
    f.directCommit('changelog.d/7.md', '## 直接合并的那一件\n\n- 丁\n');
    f.raw(f.dev, 'fetch', '--quiet', 'origin');
    f.raw(f.dev, 'checkout', '--quiet', '--detach', 'origin/main');
    f.write(f.dev, 'package.json', f.pkg('1.2.4'));
    f.write(f.dev, 'package-lock.json', f.lock('1.2.4'));
    f.raw(f.dev, 'commit', '--quiet', '-am', 'chore(release): v1.2.4 [skip ci]');
    f.raw(f.dev, 'tag', '-a', 'v1.2.4', '-m', '柚子 yuzu v1.2.4');
    f.raw(f.dev, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main', 'v1.2.4');
    // #8 也是直接合并的，还没有哪个版本带着它
    f.directCommit('changelog.d/8.md', '## 还没发出去的那一件\n\n- 戊\n');
    // 这一班：#11 带着自己的碎片上车
    f.openPr(11, { 'src/a.js': 'export const a = 1;\n', 'changelog.d/11.md': '## 这一班的\n\n- 甲\n' });
    await t.runTrain(f.ctx);

    expect(f.ctx.history.map((h) => [h.outcome, h.tag])).toEqual([['landed', 'v1.2.5']]);
    expect(
      f
        .show('CHANGELOG.md')
        .split('\n')
        .filter((l) => l.startsWith('## ')),
    ).toEqual(['## v1.2.5 · 这一班的', '## v1.2.5 · 还没发出去的那一件', '## v1.2.4 · 直接合并的那一件', '## v1.2.3 · 旧的一版']);
    for (const name of ['7.md', '8.md', '11.md']) expect(f.has(`changelog.d/${name}`)).toBe(false);
    // 只认标签的树里有没有这个文件：没有碎片的一班不受影响
    expect(t.shippedVersions({ git: f.git, baseSha: f.remoteSha('v1.2.4^{commit}'), names: ['7.md', '8.md', 'nope.md'] })).toEqual({ '7.md': '1.2.4' });
  });

  it('试跑：只在本地编组，不推分支、不派发、不到站', async () => {
    const f = fixture();
    f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    f.ctx.dryRun = true;
    await t.runTrain(f.ctx);
    expect(f.ctx.history.map((h) => h.outcome)).toEqual(['dry']);
    expect(f.ciRuns()).toEqual([]);
    expect(f.mainLog()[0]).toBe('v1.2.3');
    expect(f.branches()).toEqual(['claude/pr-1', 'main']);
    expect(f.git(['tag', '--list'])).toBe('v1.2.3');
  });

  it('列车自己出问题（派发不了 CI）：报错停下，不怪 PR——标签留着、列车的分支收掉、main 不动', async () => {
    const f = fixture();
    f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    f.api.dispatch = () => {
      throw new Error('HTTP 403');
    };
    await expect(t.runTrain(f.ctx)).rejects.toThrow('HTTP 403');
    expect(f.prs.get(1)!.labels).toEqual([{ name: '上车' }]);
    expect(f.branches()).toEqual(['claude/pr-1', 'main']);
    expect(f.mainLog()[0]).toBe('v1.2.3');
  });

  it('到了时限：不再发新的一班，排队的留给下一趟', async () => {
    const f = fixture();
    f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    f.ctx.deadline = 0;
    const result = await t.runTrain(f.ctx);
    expect(result.remaining).toBe(1);
    expect(f.ciRuns()).toEqual([]);
    expect(f.prs.get(1)!.labels).toEqual([{ name: '上车' }]);
  });
});

describe('合并列车：变更记录碎片在别的检查里怎么算', () => {
  it('碎片算文档：不触发全量、不递增版本号；前端线可以写自己的碎片；列车读碎片时不把说明当碎片', () => {
    expect(classifyFile('changelog.d/412.md').level).toBe('docs');
    expect(classifyFile('changelog.d/README.md').level).toBe('docs');
    expect(isReleaseWorthyFile('changelog.d/412.md')).toBe(false);
    expect(classifyFront({ status: 'A', path: 'changelog.d/412.md' }).kind).toBe('free');
    expect(classifyFront({ status: 'M', path: 'changelog.d/README.md' }).kind).toBe('blocked');
    const folder = mkdtempSync(join(tmpdir(), 'yuzu-fragments-'));
    folders.push(folder);
    mkdirSync(join(folder, 'changelog.d'));
    writeFileSync(join(folder, 'changelog.d/README.md'), '# 说明\n');
    writeFileSync(join(folder, 'changelog.d/9.md'), '## 九\n');
    writeFileSync(join(folder, 'changelog.d/10.md'), '## 十\n');
    writeFileSync(join(folder, 'changelog.d/notes.txt'), '不是碎片\n');
    expect(t.readFragments(folder).map((x: { name: string }) => x.name)).toEqual(['10.md', '9.md']);
    expect(t.readFragments(join(folder, 'nowhere'))).toEqual([]);
    // 仓库里那份说明在，而且不会被当成碎片并进去
    const here = fileURLToPath(new URL('..', import.meta.url));
    expect(t.readFragments(here).some((x: { name: string }) => x.name.toLowerCase() === 'readme.md')).toBe(false);
    expect(readFileSync(join(here, 'changelog.d/README.md'), 'utf8')).toContain('changelog.d/<PR 号>.md');
  });
});

describe('合并列车：ci.yml 的列车模式与工作流', () => {
  it('列车派发的全量：测试计划写明是合并列车的候选提交、按全量跑；正式标签与 main 的推送照旧', () => {
    const ci = readFileSync(fileURLToPath(new URL('../.github/workflows/ci.yml', import.meta.url)), 'utf8');
    const block = ci.split('      - name: ').find((part) => part.startsWith('算测试计划'))!;
    const lines = block.split('        run: |\n')[1]!.split('\n');
    const end = lines.findIndex((line) => line !== '' && !line.startsWith('          '));
    const script = lines
      .slice(0, end === -1 ? undefined : end)
      .map((line) => line.slice(10))
      .join('\n');
    const folder = mkdtempSync(join(tmpdir(), 'yuzu-train-plan-'));
    folders.push(folder);
    const mocked = ['git() { printf "\\n"; }', 'node() { printf \'%s|%s\\n\' "${TEST_PLAN_FULL:-}" "$*"; }', script].join('\n');
    const plan = (env: Record<string, string>) => {
      const r = spawnSync('bash', ['-e', '-c', mocked], {
        cwd: folder,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: folder, LANG: 'C', IS_DRAFT: 'false', FULL_LABEL: 'false', HEAD_SHA: 'x', ...env },
      });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout.trimEnd().split('|');
    };
    const base = 'a'.repeat(40);
    expect(plan({ EVENT: 'workflow_dispatch', TRAIN_BASE: base, DIFF_BASE: base, GITHUB_REF: 'refs/heads/train/9-1', GITHUB_REF_NAME: 'train/9-1' })).toEqual([
      '合并列车 train/9-1：候选提交全量',
      `scripts/test-plan.mjs --ci --base ${base} --head HEAD`,
    ]);
    expect(plan({ EVENT: 'workflow_dispatch', TRAIN_BASE: '', DIFF_BASE: 'HEAD^1', GITHUB_REF: 'refs/tags/v1.2.4' })).toEqual([
      '正式标签 v1.2.4：同提交全量',
      'scripts/test-plan.mjs --ci --base HEAD^1 --head HEAD',
    ]);
    expect(plan({ EVENT: 'push', DIFF_BASE: 'HEAD^1', GITHUB_REF: 'refs/heads/main' })).toEqual(['main 上的推送：每次合并后全量', 'scripts/test-plan.mjs --ci --base HEAD^1 --head HEAD']);
    expect(plan({ EVENT: 'pull_request', DIFF_BASE: 'HEAD^1', GITHUB_REF: 'refs/pull/1/merge' })[0]).toBe('');
    // 工作流里 DIFF_BASE 的来历：列车给了起点用起点，别的都是第一父提交
    expect(ci).toContain("DIFF_BASE: ${{ inputs.train_base || 'HEAD^1' }}");
  });

  it('候选提交核对：train/ 分支、起点在 main 的第一父历史上、中间全是列车写的提交', async () => {
    const f = fixture();
    const base = f.remoteSha('refs/heads/main');
    f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    let candidate = '';
    f.state.onDispatch = (branch) => {
      candidate = f.remoteSha(`refs/heads/${branch}`);
    };
    await t.runTrain(f.ctx);
    const ci = join(f.folder, 'ci');
    f.raw(f.folder, 'clone', '--quiet', f.remote, ci);
    f.raw(ci, 'checkout', '--quiet', '--detach', candidate);
    const check = (ref: string, from: string) => t.checkCandidate({ git: t.gitAt(ci), ref, base: from });
    expect(check('refs/heads/train/r1-1', base)).toBe('');
    expect(check('refs/heads/main', base)).toContain('只在 train/ 分支上跑');
    expect(check('refs/heads/train/r1-1', base.slice(0, 12))).toContain('完整的提交 SHA');
    expect(check('refs/heads/train/r1-1', candidate)).toContain('没有东西可测');
    // 起点不在 main 上（拿 PR 分支上的提交冒充）
    expect(check('refs/heads/train/r1-1', f.prs.get(1)!.head.sha)).toContain('第一父历史');
    // 候选提交里混进了不是列车写的提交
    f.raw(ci, 'config', 'user.name', 'x');
    f.raw(ci, 'config', 'user.email', 'x@example.test');
    f.raw(ci, 'commit', '--quiet', '--allow-empty', '-m', '手动加的');
    expect(check('refs/heads/train/r1-1', base)).toContain('不是列车写的提交');
  });

  it('工作流：只在加「上车」标签或手动时跑、检出 main 不检出 PR、同时只跑一趟、不把 PR 里读到的值拼进命令', () => {
    const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
    const wf = read('.github/workflows/merge-train.yml');
    expect(wf).toContain('pull_request_target:');
    expect(wf).toContain('types: [labeled]');
    expect(wf).toContain("github.event.label.name == '上车'");
    expect(wf).toContain('ref: main');
    expect(wf).toContain('cancel-in-progress: false');
    expect(wf).toContain('node scripts/ci/merge-train.mjs run');
    expect(wf).not.toContain('github.event.pull_request.head');
    // run: 里不直接展开事件里的值（标题、分支名都可能带引号与分号）；要用的走 env
    const runBlocks = wf.split('\n').filter((line) => /^\s+run:/.test(line) || /^\s{10,}\S/.test(line));
    expect(runBlocks.join('\n')).not.toMatch(/\$\{\{\s*github\.event\./);
    // ci.yml 认列车派发的全量：起点由列车给，不再用 HEAD^1（候选提交的 HEAD^1 只是最后一个合并提交）
    const ci = read('.github/workflows/ci.yml');
    expect(ci).toContain('train_base:');
    expect(ci).toContain('node scripts/ci/merge-train.mjs check-candidate');
    expect(ci).not.toMatch(/--base HEAD\^1/);
  });
});
