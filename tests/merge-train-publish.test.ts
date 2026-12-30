import { describe, expect, it } from 'vitest';
import { fixture } from './merge-train-fixture';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import * as t from '../scripts/ci/merge-train.mjs';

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

  it('拆半前先单跑新来的插队修复，前半跑完再看一次。坏修复下车，原来的两个 PR 顺次到站', async () => {
    const f = fixture();
    f.directCommit('BROKEN', '主线故障');
    f.openPr(1, { 'src/a.js': 'a' });
    f.openPr(2, { 'src/b.js': 'b' });
    f.state.onDispatch = (_, count) => {
      if (count === 1) f.openPr(3, { BROKEN: null }, { priority: true });
      if (count === 3) f.openPr(4, { BROKEN: '另一个故障' }, { priority: true });
    };
    await t.runTrain(f.ctx);
    expect(f.ctx.history.map((h) => [h.outcome, h.prs])).toEqual([
      ['failed', [1, 2]],
      ['landed', [3]],
      ['landed', [1]],
      ['failed', [4]],
      ['landed', [2]],
    ]);
    expect(f.ctx.bounced).toEqual([4]);
    expect(f.ciRuns()).toHaveLength(5);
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
});
