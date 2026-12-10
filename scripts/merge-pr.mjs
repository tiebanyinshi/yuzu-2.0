#!/usr/bin/env node
// 主线会话合并自己的 PR 用这个，不直接调合并接口（2026-12-10，docs/VERIFICATION.md 第 6 节：#367 落后 main 时被合进去，
// 两边各自没问题的文档索引在合并结果里排错了顺序，main 的全量 CI 静态检查红）。
//
// 用法：node scripts/merge-pr.mjs <PR 号> [--title "合并提交标题"]   核对通过才用合并提交合进去
//       node scripts/merge-pr.mjs <PR 号> --dry                       只核对、不合并
//
// 合并前核对（AGENTS.md「提交、PR 与评论」）：PR 开着、不是草稿；分支不落后 main（落后的先合 main，在合并结果上重跑 CI）；
// 最后一个提交上「CI 结论」出了非草稿的结论（按改动挑选 / 全量）且通过。Codex 审查与店主的同意不归脚本管，照旧由会话自己确认。
// 合并时把头提交的 SHA 一起交给 GitHub：核对之后分支又有新提交，GitHub 拒绝合并。

import { execFileSync } from 'node:child_process';

export const REPO = 'tiebanyinshi/yuzu-2.0';

/** 「CI 结论」这一项里能作为合并依据的：非草稿、没被取消（被新一轮顶掉的不算）；同名多次取最后开始的那次 */
export function ciVerdict(checkRuns) {
  const runs = checkRuns
    .filter((r) => r.name.startsWith('CI 结论'))
    .filter((r) => !r.name.includes('草稿快检') && !r.name.includes('${{'))
    .filter((r) => r.conclusion !== 'cancelled')
    .sort((a, b) => String(b.started_at ?? '').localeCompare(String(a.started_at ?? '')));
  return runs[0] ?? null;
}

/** 不能合并的原因；空数组表示可以合并 */
export function mergeBlockers({ pr, behindBy, checkRuns }) {
  const reasons = [];
  if (pr.state !== 'open' || pr.merged) reasons.push(`PR 不是开着的（${pr.merged ? '已合并' : pr.state}）`);
  if (pr.draft) reasons.push('PR 还是草稿：先改成待审，等完整 CI');
  if (behindBy > 0) reasons.push(`分支落后 ${pr.base?.ref ?? 'main'} ${behindBy} 个提交：先合 main、推上去，在合并结果上等 CI`);
  const v = ciVerdict(checkRuns);
  if (!v) reasons.push('最后一个提交上没有非草稿的「CI 结论」（按改动挑选 / 全量）');
  else if (v.status !== 'completed') reasons.push(`「${v.name}」还没出结论`);
  else if (v.conclusion !== 'success') reasons.push(`「${v.name}」是 ${v.conclusion}`);
  return reasons;
}

const gh = (args) => JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));

async function main() {
  const args = process.argv.slice(2);
  const num = Number(args[0]);
  if (!Number.isInteger(num) || num <= 0) throw new Error('用法：node scripts/merge-pr.mjs <PR 号> [--dry] [--title "合并提交标题"]');
  const dry = args.includes('--dry');
  const ti = args.indexOf('--title');
  const title = ti >= 0 ? args[ti + 1] : undefined;

  const pr = gh([`repos/${REPO}/pulls/${num}`]);
  const head = pr.head.sha;
  const cmp = gh([`repos/${REPO}/compare/${pr.base.ref}...${head}`]);
  const checkRuns = [];
  for (let page = 1; ; page++) {
    const res = gh([`repos/${REPO}/commits/${head}/check-runs?per_page=100&page=${page}`]);
    checkRuns.push(...res.check_runs);
    if (res.check_runs.length < 100) break;
  }
  const reasons = mergeBlockers({ pr, behindBy: cmp.behind_by, checkRuns });
  if (reasons.length) {
    console.error(`✗ #${num}（${head.slice(0, 7)}）现在不能合并：\n${reasons.map((r) => `  · ${r}`).join('\n')}`);
    process.exit(1);
  }
  const v = ciVerdict(checkRuns);
  console.log(`✓ #${num}（${head.slice(0, 7)}）不落后 ${pr.base.ref}，「${v.name}」通过`);
  if (dry) return;
  const body = ['-X', 'PUT', `repos/${REPO}/pulls/${num}/merge`, '-f', 'merge_method=merge', '-f', `sha=${head}`];
  if (title) body.push('-f', `commit_title=${title}`);
  const res = gh(body);
  console.log(`✓ 已用合并提交合进 ${pr.base.ref}：${res.sha}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`✗ ${e.message}`);
    process.exit(1);
  });
}
