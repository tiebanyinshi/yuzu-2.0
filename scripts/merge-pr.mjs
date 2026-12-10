#!/usr/bin/env node
// 主线会话合并自己的 PR 用这个，不直接调合并接口（2026-12-10，docs/VERIFICATION.md 第 6 节：#367 落后 main 时被合进去，
// 两边各自没问题的文档索引在合并结果里排错了顺序，main 的全量 CI 静态检查红）。
//
// 用法：node scripts/merge-pr.mjs <PR 号> --queue                     上车：核对通过就加「上车」标签，交给合并列车（docs/MERGE_FLOW.md 第 3.2 节）
//       node scripts/merge-pr.mjs <PR 号> --off                       下车：摘掉「上车」标签
//       node scripts/merge-pr.mjs <PR 号> --direct [--title "标题"]    直接合并（列车停用时的退路、改到 .github/workflows/ 的 PR）
//       node scripts/merge-pr.mjs <PR 号>                             不写方式：TRAIN_DEFAULT 为 true 时是上车，否则是直接合并
//       加 --dry：只核对，不上车也不合并
//
// 上车与直接合并的差别：列车在最新的 main 上替 PR 合好、跑一次全量、通过了才让 main 往前走，所以上车不看分支落不落后 main；
// 直接合并没有这一道，照旧要求不落后（只落后机器人的版本号提交的除外）。
//
// 合并前核对（AGENTS.md「提交、PR 与评论」）：PR 开着、不是草稿；分支不落后 main（落后的先合 main，在合并结果上重跑 CI）；
// 最后一个提交上「CI 结论」出了非草稿的结论（按改动挑选 / 全量）且通过。Codex 审查与店主的同意不归脚本管，照旧由会话自己确认。
// 只落后机器人的版本号提交（`chore(release): vX.Y.Z`，只改 package.json / package-lock.json）的放行：合并结果与 CI 测过的只差
// 版本号，为它再合一次 main、重跑一轮 CI 没有意义（2026-12-10，docs/MERGE_FLOW.md 第 2 节根因二、第 5 节第一期）。
// 合并时把头提交的 SHA 一起交给 GitHub：核对之后分支又有新提交，GitHub 拒绝合并。

import { execFileSync } from 'node:child_process';

export const REPO = 'tiebanyinshi/yuzu-2.0';
/** 加了这个标签的 PR 由合并列车带进 main（.github/workflows/merge-train.yml） */
export const TRAIN_LABEL = '上车';
/** 不写 --queue / --direct 时走哪条路：true = 上车（2026-12-10 启用，docs/MERGE_FLOW.md 第 6 节）；列车长期停用时改回 false */
export const TRAIN_DEFAULT = true;
const WORKFLOW_DIR = '.github/workflows/';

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

/**
 * 不能上车的原因；空数组表示可以。和直接合并一样要开着、不是草稿、最后一个提交上非草稿的「CI 结论」通过；不看落不落后。
 * files = PR 改到的文件：改到工作流文件的列车带不了（GitHub 不许工作流令牌推这类改动）。
 */
export function queueBlockers({ pr, checkRuns, files = [] }) {
  const reasons = mergeBlockers({ pr, behindBy: 0, checkRuns });
  if (pr.head?.repo?.full_name && pr.base?.repo?.full_name && pr.head.repo.full_name !== pr.base.repo.full_name) reasons.push('分支不在本仓库：列车只接本仓库的分支');
  if (files.some((f) => f.startsWith(WORKFLOW_DIR))) reasons.push(`改到了 ${WORKFLOW_DIR}：列车带不了（GitHub 不许工作流令牌推工作流文件的改动），用 --direct 直接合并`);
  return reasons;
}

/** 命令行写了什么方式：queue 上车 / direct 直接合并 / off 下车 */
export function mergeMode(args, trainDefault = TRAIN_DEFAULT) {
  const picked = ['--queue', '--direct', '--off'].filter((f) => args.includes(f));
  if (picked.length > 1) throw new Error(`${picked.join('、')} 只能写一个`);
  if (picked.length === 1) return picked[0].slice(2);
  return trainDefault ? 'queue' : 'direct';
}

const gh = (args) => {
  const out = execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out.trim() ? JSON.parse(out) : null;
};

async function main() {
  const args = process.argv.slice(2);
  const num = Number(args[0]);
  if (!Number.isInteger(num) || num <= 0) throw new Error('用法：node scripts/merge-pr.mjs <PR 号> [--queue | --direct | --off] [--dry] [--title "合并提交标题"]');
  const dry = args.includes('--dry');
  const mode = mergeMode(args);
  const ti = args.indexOf('--title');
  const title = ti >= 0 ? args[ti + 1] : undefined;

  const pr = gh([`repos/${REPO}/pulls/${num}`]);
  const head = pr.head.sha;
  const label = encodeURIComponent(TRAIN_LABEL);
  if (mode === 'off') {
    if (!pr.labels.some((l) => l.name === TRAIN_LABEL)) return console.log(`#${num} 没有「${TRAIN_LABEL}」标签，不在车上`);
    if (!dry) gh(['-X', 'DELETE', `repos/${REPO}/issues/${num}/labels/${label}`]);
    return console.log(`✓ #${num} 已下车（摘掉「${TRAIN_LABEL}」标签）；已经编进去、正在跑全量的那一班会作废重编，不带它`);
  }
  const checkRuns = [];
  for (let page = 1; ; page++) {
    const res = gh([`repos/${REPO}/commits/${head}/check-runs?per_page=100&page=${page}`]);
    checkRuns.push(...res.check_runs);
    if (res.check_runs.length < 100) break;
  }
  if (mode === 'queue') {
    const files = [];
    for (let page = 1; page <= 30; page++) {
      const res = gh([`repos/${REPO}/pulls/${num}/files?per_page=100&page=${page}`]);
      files.push(...res.map((f) => f.filename));
      if (res.length < 100) break;
    }
    const reasons = queueBlockers({ pr, checkRuns, files });
    if (reasons.length) {
      console.error(`✗ #${num}（${head.slice(0, 7)}）现在不能上车：\n${reasons.map((r) => `  · ${r}`).join('\n')}`);
      process.exit(1);
    }
    let state = '';
    try {
      state = gh([`repos/${REPO}/actions/workflows/merge-train.yml`]).state;
    } catch {
      state = '';
    }
    if (state !== 'active') {
      console.error(`✗ 合并列车现在没有开（工作流${state ? `是 ${state}` : '不在 main 上'}）：用 node scripts/merge-pr.mjs ${num} --direct 直接合并`);
      process.exit(1);
    }
    console.log(`✓ #${num}（${head.slice(0, 7)}）「${ciVerdict(checkRuns).name}」通过，可以上车（不看落不落后 ${pr.base.ref}，列车在最新的 ${pr.base.ref} 上替它合、替它测）`);
    if (dry) return;
    gh(['-X', 'POST', `repos/${REPO}/issues/${num}/labels`, '-f', `labels[]=${TRAIN_LABEL}`]);
    console.log(
      `✓ 已加「${TRAIN_LABEL}」标签。列车编组、跑全量、到站以后 PR 自动记为已合并，结果会留言在 PR 上；这之前不要再往分支上推提交（推了就下车）。下车：node scripts/merge-pr.mjs ${num} --off`,
    );
    return;
  }
  const cmp = gh([`repos/${REPO}/compare/${pr.base.ref}...${head}`]);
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
