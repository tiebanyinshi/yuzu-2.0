import { describe, expect, it } from 'vitest';
import { fixture } from './merge-train-fixture';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import * as t from '../scripts/ci/merge-train.mjs';

describe('合并列车：编组、全量、到站', () => {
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

  it('全量跑着、main 没动：轮查暂时失败仍等到出结论，不取消', async () => {
    const f = fixture();
    f.openPr(1, { 'src/a.js': 'export const a = 1;\n' });
    f.state.pending = 3;
    const read = f.api.pr;
    f.state.onDispatch = () => {
      f.api.pr = () => {
        f.api.pr = read;
        throw new Error('临时断网');
      };
    };
    await t.runTrain(f.ctx);
    expect(f.logs.join('\n')).toContain('暂时查不到 #1');
    expect(f.ctx.history.map((h) => h.outcome)).toEqual(['landed']);
    expect(f.state.cancelled).toEqual([]);
    expect(f.ciRuns()).toHaveLength(1);
  });

  it('排队中有人摘标签，轮到该 PR 就取消旧候选，剩余组合必须重新全量', async () => {
    const f = fixture();
    f.openPr(1, { 'src/a.js': 'a' });
    const out = f.openPr(2, { 'src/b.js': 'b' });
    f.state.pending = 6;
    const polls: number[] = [];
    f.state.onPoll = (run) => {
      polls.push(run.id);
      if (run.id === 1) out.labels = [];
    };
    await t.runTrain(f.ctx);
    expect(f.state.cancelled).toEqual([1]);
    expect(polls.filter((id) => id === 1)).toHaveLength(2);
    expect(polls.filter((id) => id === 2)).toHaveLength(6);
    expect(f.ctx.history.map((h) => [h.outcome, h.prs])).toEqual([
      ['stale', [1, 2]],
      ['landed', [1]],
    ]);
    expect(f.has('src/b.js')).toBe(false);
    expect(f.tags()).toEqual(['v1.2.3', 'v1.2.4']);
  });

  it('最后一轮才改回草稿，到站前仍拦住，不把已过全量的旧组合发布', async () => {
    const f = fixture();
    const pr = f.openPr(1, { 'src/a.js': 'a' });
    f.state.pending = 1;
    f.state.onPoll = () => {
      pr.draft = true;
    };
    await t.runTrain(f.ctx);
    expect(f.state.cancelled).toEqual([]);
    expect(f.has('src/a.js')).toBe(false);
    expect(f.tags()).toEqual(['v1.2.3']);
    expect(f.state.comments[0]!.body).toContain('草稿');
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
});
