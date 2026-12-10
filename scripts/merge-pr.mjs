#!/usr/bin/env node
// 主线会话合并自己的 PR 用这个，不直接调合并接口（2026-12-10，docs/VERIFICATION.md 第 6 节：#367 落后 main 时被合进去，
// 两边各自没问题的文档索引在合并结果里排错了顺序，main 的全量 CI 静态检查红）。
//
// 用法：node scripts/merge-pr.mjs <PR 号> [--title "合并提交标题"]   核对通过才用合并提交合进去
//       node scripts/merge-pr.mjs <PR 号> --dry                       只核对、不合并
//
// 合并前核对（AGENTS.md「提交、PR 与评论」）：PR 开着、不是草稿；分支不落后 main（落后的先合 main，在合并结果上重跑 CI）；
// 最后一个提交上「CI 结论」出了非草稿的结论（按改动挑选 / 全量）且通过。Codex 审查与店主的同意不归脚本管，照旧由会话自己确认。
// 只落后机器人的版本号提交（`chore(release): vX.Y.Z`，只改 package.json / package-lock.json）的放行：合并结果与 CI 测过的只差
// 版本号，为它再合一次 main、重跑一轮 CI 没有意义（2026-12-10，docs/MERGE_FLOW.md 第 2 节根因二、第 5 节第一期）。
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

/** 机器人的版本号提交：release-tag.yml 写的 `chore(release): vX.Y.Z [skip ci]`，只改这两个文件的版本号 */
const RELEASE_COMMIT_RE = /^chore\(release\): v\d+\.\d+\.\d+\b/;
const RELEASE_BOT = 'github-actions[bot]';
const VERSION_FILES = new Set(['package.json', 'package-lock.json']);

/**
 * 分支落后的那几个提交是不是全是机器人的版本号提交。
 * behind = { commits: [{ message, author }], files: [路径] }：目标分支上比这个分支多出来的提交，与这些提交合起来改到的文件。
 * 三样都要对上才算：提交一个不少（接口一次最多给 250 个，给不全的不算）、每个都是机器人写的版本号提交、改到的只有两个版本号文件。
 */
export function behindOnlyByVersionBumps(behindBy, behind) {
  if (!(behindBy > 0) || !behind) return false;
  const commits = behind.commits ?? [];
  const files = behind.files ?? [];
  if (commits.length !== behindBy) return false;
  if (!commits.every((c) => c.author === RELEASE_BOT && RELEASE_COMMIT_RE.test(c.message ?? ''))) return false;
  return files.length > 0 && files.every((f) => VERSION_FILES.has(f));
}

/** 不能合并的原因；空数组表示可以合并。behind 不传就是老规矩：落后一个提交也不合并 */
export function mergeBlockers({ pr, behindBy, checkRuns, behind = null }) {
  const reasons = [];
  if (pr.state !== 'open' || pr.merged) reasons.push(`PR 不是开着的（${pr.merged ? '已合并' : pr.state}）`);
  if (pr.draft) reasons.push('PR 还是草稿：先改成待审，等完整 CI');
  if (behindBy > 0 && !behindOnlyByVersionBumps(behindBy, behind)) {
    reasons.push(`分支落后 ${pr.base?.ref ?? 'main'} ${behindBy} 个提交（不全是机器人的版本号提交）：先合 main、推上去，在合并结果上等 CI`);
  }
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
  // 落后的话，看 main 上多出来的是哪些提交、改了哪些文件（反过来比一次）
  let behind = null;
  if (cmp.behind_by > 0) {
    const rev = gh([`repos/${REPO}/compare/${head}...${pr.base.ref}`]);
    behind = {
      commits: (rev.commits ?? []).map((c) => ({ message: c.commit?.message ?? '', author: c.author?.login ?? '' })),
      files: (rev.files ?? []).map((f) => f.filename),
    };
  }
  const reasons = mergeBlockers({ pr, behindBy: cmp.behind_by, checkRuns, behind });
  if (reasons.length) {
    console.error(`✗ #${num}（${head.slice(0, 7)}）现在不能合并：\n${reasons.map((r) => `  · ${r}`).join('\n')}`);
    process.exit(1);
  }
  const v = ciVerdict(checkRuns);
  const sync = cmp.behind_by > 0 ? `只落后 ${pr.base.ref} ${cmp.behind_by} 个机器人的版本号提交（不用再合 ${pr.base.ref}）` : `不落后 ${pr.base.ref}`;
  console.log(`✓ #${num}（${head.slice(0, 7)}）${sync}，「${v.name}」通过`);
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
