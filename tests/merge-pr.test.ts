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

  it('同一提交上跑过几轮：看最后开始的那一轮', () => {
    const runs = [run('CI 结论（按改动挑选）', 'completed', 'success', '2026-12-10T05:00:00Z'), run('CI 结论（按改动挑选）', 'completed', 'failure', '2026-12-10T06:00:00Z')];
    expect(m.ciVerdict(runs).conclusion).toBe('failure');
    expect(m.ciVerdict([...runs].reverse()).conclusion).toBe('failure');
  });
});
