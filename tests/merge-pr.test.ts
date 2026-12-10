// 主线合并前核对（scripts/merge-pr.mjs，docs/VERIFICATION.md 第 6 节 2026-12-10）的纯函数：落后 main、草稿、
// CI 结论没出或没过都不合并；被取消的、草稿快检的结论不算数。不要数据库、不连 GitHub。
import { describe, expect, it } from 'vitest';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import * as m from '../scripts/merge-pr.mjs';

const pr = (over: Record<string, unknown> = {}) => ({ state: 'open', merged: false, draft: false, base: { ref: 'main' }, ...over });
const run = (name: string, status: string, conclusion: string | null, started_at = '2026-12-10T05:00:00Z') => ({ name, status, conclusion, started_at });
const green = [run('CI 结论（按改动挑选）', 'completed', 'success')];

describe('合并前核对', () => {
  it('不落后、CI 结论通过：可以合并', () => {
    expect(m.mergeBlockers({ pr: pr(), behindBy: 0, checkRuns: green })).toEqual([]);
    expect(m.mergeBlockers({ pr: pr(), behindBy: 0, checkRuns: [run('CI 结论（全量）', 'completed', 'success')] })).toEqual([]);
  });

  it('落后 main 的不合并（#367 就是落后时合进去，合并结果里文档索引排错，main 红）', () => {
    const r = m.mergeBlockers({ pr: pr(), behindBy: 1, checkRuns: green });
    expect(r).toHaveLength(1);
    expect(r[0]).toContain('落后');
  });

  it('只落后机器人的版本号提交：放行（合并结果与 CI 测过的只差版本号）；混进别的提交、别的文件、别人写的、给不全的都不放行', () => {
    const bump = (v: string, author = 'github-actions[bot]') => ({ message: `chore(release): v${v} [skip ci]\n\n基于通过全量 CI 的 main 提交…`, author });
    const files = ['package-lock.json', 'package.json'];
    expect(m.mergeBlockers({ pr: pr(), behindBy: 1, checkRuns: green, behind: { commits: [bump('8.4.72')], files } })).toEqual([]);
    expect(m.mergeBlockers({ pr: pr(), behindBy: 2, checkRuns: green, behind: { commits: [bump('8.4.72'), bump('8.4.73')], files } })).toEqual([]);
    const blocked = (behindBy: number, behind: unknown) => m.mergeBlockers({ pr: pr(), behindBy, checkRuns: green, behind }).join().includes('落后');
    // 中间夹着别人的合并
    expect(blocked(2, { commits: [bump('8.4.72'), { message: 'Merge pull request #1', author: 'someone' }], files: [...files, 'src/a.ts'] })).toBe(true);
    // 提交信息像、但不是机器人写的
    expect(blocked(1, { commits: [bump('8.4.72', 'someone')], files })).toBe(true);
    // 机器人的提交改到了别的文件
    expect(blocked(1, { commits: [bump('8.4.72')], files: [...files, 'src/a.ts'] })).toBe(true);
    // 接口给的提交不全（落后 3 个只拿到 2 个）、没拿到文件
    expect(blocked(3, { commits: [bump('8.4.72'), bump('8.4.73')], files })).toBe(true);
    expect(blocked(1, { commits: [bump('8.4.72')], files: [] })).toBe(true);
    // 提交信息不是版本号提交的写法
    expect(blocked(1, { commits: [{ message: 'fix: chore(release): v8.4.72', author: 'github-actions[bot]' }], files })).toBe(true);
    // 放行落后不等于放行别的：CI 没过照旧不合并
    expect(m.mergeBlockers({ pr: pr(), behindBy: 1, checkRuns: [run('CI 结论（全量）', 'completed', 'failure')], behind: { commits: [bump('8.4.72')], files } }).join()).toContain('failure');
  });

  it('草稿、已合并、已关闭的不合并', () => {
    expect(m.mergeBlockers({ pr: pr({ draft: true }), behindBy: 0, checkRuns: green }).join()).toContain('草稿');
    expect(m.mergeBlockers({ pr: pr({ state: 'closed', merged: true }), behindBy: 0, checkRuns: green }).join()).toContain('已合并');
    expect(m.mergeBlockers({ pr: pr({ state: 'closed' }), behindBy: 0, checkRuns: green }).join()).toContain('closed');
  });

  it('CI 结论没出、没过、只有草稿快检或被取消的：不合并', () => {
    expect(m.mergeBlockers({ pr: pr(), behindBy: 0, checkRuns: [] }).join()).toContain('没有非草稿');
    expect(m.mergeBlockers({ pr: pr(), behindBy: 0, checkRuns: [run('CI 结论（按改动挑选）', 'in_progress', null)] }).join()).toContain('还没出结论');
    expect(m.mergeBlockers({ pr: pr(), behindBy: 0, checkRuns: [run('CI 结论（全量）', 'completed', 'failure')] }).join()).toContain('failure');
    expect(m.mergeBlockers({ pr: pr(), behindBy: 0, checkRuns: [run('CI 结论（草稿快检）', 'completed', 'success')] }).join()).toContain('没有非草稿');
    expect(m.mergeBlockers({ pr: pr(), behindBy: 0, checkRuns: [run('CI 结论（按改动挑选）', 'completed', 'cancelled')] }).join()).toContain('没有非草稿');
    // 名字没展开的（转待审时被取消的那一轮）不算
    expect(m.ciVerdict([run("CI 结论（${{ needs.plan.outputs.mode == 'full' && '全量' }}）", 'completed', 'success')])).toBeNull();
  });

  it('上车（交给合并列车）：不看落不落后；草稿、CI 没过、改到工作流文件、别的仓库的分支不能上', () => {
    const here = { repo: { full_name: 'tiebanyinshi/yuzu-2.0' } };
    const mine = pr({ head: { sha: 'a', ...here }, base: { ref: 'main', ...here } });
    expect(m.queueBlockers({ pr: mine, checkRuns: green, files: ['src/a.ts', '.github/actions/npm-ci/action.yml'] })).toEqual([]);
    expect(m.queueBlockers({ pr: pr({ draft: true }), checkRuns: green }).join()).toContain('草稿');
    expect(m.queueBlockers({ pr: mine, checkRuns: [run('CI 结论（全量）', 'completed', 'failure')] }).join()).toContain('failure');
    expect(m.queueBlockers({ pr: mine, checkRuns: [run('CI 结论（草稿快检）', 'completed', 'success')] }).join()).toContain('没有非草稿');
    expect(m.queueBlockers({ pr: mine, checkRuns: green, files: ['.github/workflows/ci.yml'] }).join()).toContain('--direct');
    expect(m.queueBlockers({ pr: pr({ head: { sha: 'a', repo: { full_name: 'someone/fork' } }, base: { ref: 'main', ...here } }), checkRuns: green }).join()).toContain('不在本仓库');
  });

  it('方式：写了 --queue / --direct / --off 照写的来，不写看 TRAIN_DEFAULT；写两个报错', () => {
    expect(m.mergeMode(['383', '--queue'], false)).toBe('queue');
    expect(m.mergeMode(['383', '--direct'], true)).toBe('direct');
    expect(m.mergeMode(['383', '--off'], true)).toBe('off');
    expect(m.mergeMode(['383'], false)).toBe('direct');
    expect(m.mergeMode(['383', '--dry'], true)).toBe('queue');
    expect(() => m.mergeMode(['383', '--queue', '--direct'])).toThrow('只能写一个');
  });

  it('同一提交上跑过几轮：看最后开始的那一轮', () => {
    const runs = [run('CI 结论（按改动挑选）', 'completed', 'success', '2026-12-10T05:00:00Z'), run('CI 结论（按改动挑选）', 'completed', 'failure', '2026-12-10T06:00:00Z')];
    expect(m.ciVerdict(runs).conclusion).toBe('failure');
    expect(m.ciVerdict([...runs].reverse()).conclusion).toBe('failure');
  });
});
