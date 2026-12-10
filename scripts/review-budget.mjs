// 审查名额（店主 2026-12-02，docs/REVIEW.md 第 4 节）：每个 PR 的 Codex / Antigravity 审查按档位最多 1 / 2 / 3 轮（硬上限 3），
// 名额只看 GitHub 上实际发生的审查，谁来数都一样；结果写成 PR 上的一条「审查名额」评论（只改这一条，不另发）。
//
//   node scripts/review-budget.mjs --pr <号> [--repo 所有者/仓库] [--json]   只读：算档位、已用、剩余（开发会话、总协调用）
//   node scripts/review-budget.mjs --pr <号> --post                          写：更新 PR 上的「审查名额」评论（.github/workflows/review-budget.yml 用）
//
// 怎么数（与 yuzu-local-control 的总协调同一口径）：
//   · 一轮 = Codex 交回一次代码审查结果（PR 审查「💡 Codex Review」、评论「Codex Review: Didn't find any major issues」，
//     开 PR 时那次没问题的只更新摘要评论 codex-review-state：有摘要、第一次申请之前没有「有问题」的结果且非额度失败，就补算这一轮），
//     或 Antigravity PR 审查官交回一次已完成的代码审查结果（<!-- yuzu-agy-review:v1 {...} -->，非 bot 且属 OWNER/MEMBER/COLLABORATOR，
//     code.status === 'completed'，同一 sha 不重复计数）；安全审查（🛡️ Codex Security Review / Antigravity security 节）不占名额。
//   · 最后一次结果之后还有人评论了半角 `@codex review` 或 `@agy review`：这一轮正在审，算已用（排除 bot、名额评论与审查结论本身）。
//   · 还没有任何结果、PR 也不是草稿：给开 PR 时自动触发的那一次留 1 轮。
//   · 新提交、转草稿、重新打开都不清零。
// 只读 GitHub 接口，不执行 PR 里的代码。

import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchItems, renderMarkdown } from './reliability.mjs';
import { describeTier, reviewTier } from './review-tier.mjs';

/**
 * 审查暂停（店主 2026-12-10：审查额度用完，「目前先不要申请审查，CI 过了就行」，docs/REVIEW.md 第 4 节第一条）。
 * 不是 null 时名额评论改成写暂停：不申请、不等，CI 全绿即可合并；档位、已审过的、未决的安全发现与可靠性清单照旧列出来。
 * 恢复：改回 null，并删掉 AGENTS.md「Review guidelines」与 docs/REVIEW.md 第 4 节的暂停条目（tests/review-budget.test.ts 核对两边一致）。
 */
export const REVIEW_PAUSE = { since: '2026-12-10', reason: '审查额度用完' };

export const CODEX_BOT = 'chatgpt-codex-connector[bot]';
export const MARKER = '<!-- yuzu-review-budget:v1 -->';
export const AGY_MARKER = '<!-- yuzu-agy-review:v1 ';
const FINDINGS = /###\s*💡\s*Codex Review/;
const CLEAN = /Codex Review:\s*Didn't find any major issues/i;
const REQUEST = /(?<![\w.])@(?:codex|agy)\s+review\b/i; // 「【主线·开发】@codex review / @agy review」前面是全角括号，不能要求前面是空白
const REVIEWED = /\*\*Reviewed commit:\*\*\s*`([0-9a-f]{7,40})`/;
const STATE = /<!-- codex-review-state:v1 (\{[^\n]*\}) -->/;
const AGY_STATE = /<!--\s*yuzu-agy-review:v1\s+(\{[^\n]*\})\s*-->/;
const CODEX_QUOTA_LIMIT = /reached your Codex usage limits for code reviews/i;
const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

const isBot = (user) => !user || user.type === 'Bot' || (user.login ?? '').endsWith('[bot]');
const isBudgetOrAgyComment = (body = '') => body.includes(MARKER) || body.includes(AGY_MARKER) || AGY_STATE.test(body);

/**
 * 已用几轮（纯函数，方便单测）。
 * reviews：PR 审查（user、body、commit_id、submitted_at）；comments：PR 的普通评论（user、author_association、body、created_at、updated_at）；draft：是不是草稿；pr：可选 PR 编号（用于过滤误贴的其他 PR 注释）
 */
export function countRounds({ reviews = [], comments = [], draft = false, pr = null }) {
  const outcomes = [];
  const agyOutcomes = [];
  for (const r of reviews) if (r.user?.login === CODEX_BOT && r.submitted_at && FINDINGS.test(r.body ?? '')) outcomes.push({ at: r.submitted_at, sha: r.commit_id ?? null, findings: true });
  for (const c of comments) if (c.user?.login === CODEX_BOT && CLEAN.test(c.body ?? '')) outcomes.push({ at: c.created_at, sha: REVIEWED.exec(c.body)?.[1] ?? null, findings: false });

  const sortedComments = [...comments].sort((a, b) => ((a.created_at ?? '') < (b.created_at ?? '') ? -1 : (a.created_at ?? '') > (b.created_at ?? '') ? 1 : 0));
  const agyEntries = [];
  let latestSecurity = null;
  const recordSecurity = (at, findings) => {
    if (!latestSecurity || at >= latestSecurity.at) latestSecurity = { at, findings };
  };

  for (const c of sortedComments) {
    if (isBot(c.user) || !TRUSTED_ASSOCIATIONS.has(c.author_association)) continue;
    const match = AGY_STATE.exec(c.body ?? '');
    if (!match) continue;
    let parsed;
    try {
      parsed = JSON.parse(match[1]);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;
    if (pr != null && parsed.pr != null && Number(parsed.pr) !== Number(pr)) continue;
    const at = (typeof parsed.completedAt === 'string' && parsed.completedAt.trim()) || c.updated_at || c.created_at || '';
    if (parsed.security?.status === 'completed') {
      recordSecurity(at, Math.max(0, Number(parsed.security.findings ?? 0) || 0));
    }
    if (parsed.code?.status !== 'completed') continue;
    const sha = typeof parsed.sha === 'string' && parsed.sha.trim() ? parsed.sha.trim() : null;
    const findings = (parsed.code.p0 ?? 0) > 0 || (parsed.code.p1 ?? 0) > 0;
    agyEntries.push({ at, sha, findings });
  }
  agyEntries.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const seenAgyShas = new Set();
  for (const entry of agyEntries) {
    if (entry.sha) {
      const key = entry.sha.toLowerCase();
      if (seenAgyShas.has(key)) continue;
      seenAgyShas.add(key);
    }
    outcomes.push(entry);
    agyOutcomes.push(entry);
  }

  const requests = sortedComments
    .filter((c) => {
      if (isBot(c.user)) return false;
      if (c.author_association !== undefined && !TRUSTED_ASSOCIATIONS.has(c.author_association)) return false;
      const body = c.body ?? '';
      return !isBudgetOrAgyComment(body) && REQUEST.test(body);
    })
    .map((c) => c.created_at);
  const firstRequest = requests.length ? requests[0] : '\uffff';

  const quotaLimits = sortedComments.filter((c) => c.user?.login === CODEX_BOT && CODEX_QUOTA_LIMIT.test(c.body ?? '')).map((c) => c.created_at);
  const firstQuotaLimit = quotaLimits.length ? quotaLimits[0] : '\uffff';
  const codexQuotaLimited = quotaLimits.length > 0;

  // 开 PR 时自动的那一次：有问题会留「💡 Codex Review」；没问题时只留摘要评论（codex-review-state），而且摘要之后会被
  // 每次复审覆盖成最新的提交，所以不能按摘要里的提交去数。认法：有摘要评论、第一次申请之前没有「有问题」的结果 →
  // 开 PR 那次没问题，补算一轮（摘要还是「审完」以外的状态、又没有任何申请与 Antigravity 已完成结果时，算正在审）。
  // 若摘要因额度用尽变成 failed（或 PR 出现额度用尽提示），且已有 Antigravity 审查完成或开审本身失败，不误算成无问题也不把 reservedNative 卡死在 true。
  let reservedNative = false;
  const summary = sortedComments.find((c) => c.user?.login === CODEX_BOT && STATE.test(c.body ?? ''));
  let parsedSummary = {};
  if (summary) {
    try {
      parsedSummary = JSON.parse(STATE.exec(summary.body)[1]) ?? {};
    } catch {
      parsedSummary = {};
    }
    const secReview = parsedSummary.security_review ?? {};
    if (secReview.status === 'completed') {
      recordSecurity(summary.updated_at || summary.created_at || '', secReview.has_unresolved_findings ? 1 : 0);
    }
  }
  const openingCounted = outcomes.some((o) => o.findings && o.at < firstRequest);
  if (summary && !openingCounted) {
    const review = parsedSummary.code_review ?? {};
    const codexFailed = review.status === 'failed' || codexQuotaLimited;
    const agyOpening = requests.length > 0 ? agyOutcomes.some((o) => o.at < firstRequest) : agyOutcomes.some((o) => o.at <= summary.created_at);
    const codexCleanSameSha =
      !requests.length &&
      typeof review.commit_sha === 'string' &&
      review.commit_sha.length >= 7 &&
      outcomes.some((o) => !o.findings && o.sha && o.sha.length >= 7 && (review.commit_sha.startsWith(o.sha) || o.sha.startsWith(review.commit_sha)));
    const codexOpeningEligible = !agyOpening && summary.created_at < firstRequest && !codexCleanSameSha;
    const codexQuotaAfterFirstRequest = quotaLimits.length > 0 && firstQuotaLimit > firstRequest;
    const codexSilentOpeningBeforeRequest = !codexFailed || codexQuotaAfterFirstRequest;
    if (codexOpeningEligible && (review.status === 'completed' || (requests.length && codexSilentOpeningBeforeRequest))) {
      outcomes.push({ at: summary.created_at, sha: requests.length ? null : (review.commit_sha ?? null), findings: false });
    } else if (!outcomes.length && !requests.length) {
      reservedNative = true;
    }
  }
  outcomes.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const lastAt = outcomes.length ? outcomes[outcomes.length - 1].at : '';
  const pending = requests.some((at) => at > lastAt);
  // 还没有摘要、也没有任何结果：不是草稿就给开 PR 时自动触发的那一次留一轮
  if (!summary && !outcomes.length && !pending && !draft) reservedNative = true;
  const used = outcomes.length + (pending || reservedNative ? 1 : 0);
  return { outcomes, pending, reservedNative, used, securityFindings: latestSecurity?.findings ?? 0 };
}

/** 名额评论的正文（纯函数）。故意不写半角的「@codex review」或「@agy review」：这条评论自己不能触发审查 */
export function renderBudget({ tier, rounds, head, checklist = '', pause = null }) {
  const remaining = Math.max(0, tier.rounds - rounds.used);
  const securityFindings = rounds.securityFindings ?? 0;
  const last = rounds.outcomes[rounds.outcomes.length - 1];
  const short = (sha) => (sha ? `\`${sha.slice(0, 7)}\`` : '`?`');
  const lines = [MARKER, '### 审查名额（自动维护，规则见 docs/REVIEW.md）', ''];
  if (pause) {
    // 暂停：不写怎么申请、不写「等结果」；已经报出来的照旧提醒
    lines.push(
      `**审查暂停（店主 ${pause.since}：${pause.reason}）**：另行通知前不申请 Codex / Antigravity 审查，也不等审查结果；最后一个提交上非草稿的「CI 结论」全绿就可以合并。PR 说明里写「审查暂停，未审」。`,
      '',
      `档位：**${tier.label}**（暂停前的名额 ${tier.rounds} 轮，仅供参考）`,
      `依据：${tier.reasons.join('；')}`,
    );
    if (rounds.outcomes.length) lines.push(`已审：${rounds.outcomes.map((o) => `${short(o.sha)}${o.findings ? '（有问题）' : '（无问题）'}`).join(' → ')}`);
    if (last?.findings) lines.push('', '已经报出来的 P0/P1 照旧先修，或回复那条评论写明为什么不是问题；修好不用申请复审。');
    if (securityFindings > 0) lines.push('', `注意：最近一次安全审查仍有 **${securityFindings}** 项未决安全发现，合并前须修复或交店主裁决。`);
    if (checklist) lines.push('', checklist);
    return lines.join('\n');
  }
  lines.push(`档位：**${tier.label}**（Codex / Antigravity 审查最多 ${tier.rounds} 轮，含开 PR 时那一次；硬上限 ${tier.maxRounds}）　已用 **${rounds.used}**　剩 **${remaining}**`);
  lines.push(`依据：${tier.reasons.join('；')}`);
  if (rounds.outcomes.length) lines.push(`已审：${rounds.outcomes.map((o) => `${short(o.sha)}${o.findings ? '（有问题）' : '（无问题）'}`).join(' → ')}`);
  lines.push('');
  if (rounds.pending || rounds.reservedNative) {
    lines.push(`第 ${rounds.used} 轮正在审（${rounds.reservedNative ? '开 PR 时自动触发的那一次' : '有人已经申请'}），等结果，别再申请。`);
    if (securityFindings > 0) lines.push(`注意：最近一次安全审查仍有 **${securityFindings}** 项未决安全发现（不占代码审查名额），合并前须修复或交店主裁决。`);
  } else if (last && !last.findings && last.sha && head.startsWith(last.sha)) {
    if (securityFindings > 0) {
      lines.push(`**暂不能合并**：代码审查已通过，但最近一次安全审查仍有 **${securityFindings}** 项未决安全发现（不占审查名额），请修复后复核或交店主裁决。`);
    } else {
      lines.push('最新提交审过、没有问题：CI 全绿就可以合并。');
    }
  } else if (remaining > 0) {
    const from = last?.sha ? last.sha.slice(0, 7) : '上一轮';
    lines.push(
      `要复审时（P0/P1 都修好、CI 全绿以后，只申请一次）在 PR 上评论（把全角 ＠ 换成半角 @；支持 ＠agy review，兼容 ＠codex review）：`,
      '',
      `> ＠agy review 第 ${rounds.used + 1}/${tier.rounds} 轮（增量）：只审 ${from}..${head.slice(0, 7)} 的改动，以及上一轮报的问题修好没有；已报过的不重复报，只报 P0/P1。`,
      '',
      '只改了文案、注释、用例，或修的是不碰深审路径的一两行：不必复审，回复上一轮的评论写明在哪个提交修的、关掉讨论即可。',
    );
    if (securityFindings > 0) lines.push('', `注意：最近一次安全审查仍有 **${securityFindings}** 项未决安全发现（不占代码审查名额），合并前须修复或交店主裁决。`);
  } else {
    lines.push(
      '**名额用完了**：不再申请 Codex / Antigravity 审查。还有 P0/P1 的，修好后由 CI 与作者在讨论里写明怎么验证的；同一处修了三轮还在报，先停下来重新评估实现思路（拆小 PR、换设计），拿不准的交店主。',
    );
    if (securityFindings > 0) lines.push('', `注意：最近一次安全审查仍有 **${securityFindings}** 项未决安全发现（不占代码审查名额），合并前须修复或交店主裁决。`);
  }
  // 这次改动命中的可靠性清单（scripts/reliability.mjs，docs/VERIFICATION.md 第 3 节）：作者核对、审查优先看
  if (checklist) lines.push('', checklist);
  return lines.join('\n');
}

// ───────────────────────── GitHub ─────────────────────────

function gh(args, input) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, input, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
}
const api = (path) => JSON.parse(gh(['api', path]));
const pages = (path) => JSON.parse(gh(['api', '--paginate', '--slurp', path])).flat();

export function loadPr(repo, pr) {
  const pull = api(`repos/${repo}/pulls/${pr}`);
  const files = pages(`repos/${repo}/pulls/${pr}/files?per_page=100`).map((f) => ({ path: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch: f.patch }));
  const reviews = pages(`repos/${repo}/pulls/${pr}/reviews?per_page=100`);
  const comments = pages(`repos/${repo}/issues/${pr}/comments?per_page=100`);
  const commits = pages(`repos/${repo}/pulls/${pr}/commits?per_page=100`).map((c) => c.commit?.message ?? '');
  return { pull, files, reviews, comments, commits };
}

export function budgetFor({ pull, files, reviews, comments, commits }) {
  const labels = (pull.labels ?? []).map((l) => l.name);
  const force = labels.includes('review:deep') || commits.some((m) => /\[review deep\]/i.test(m)) ? 'deep' : '';
  const tier = reviewTier(files, { force });
  const rounds = countRounds({ reviews, comments, draft: Boolean(pull.draft), pr: pull.number ?? null });
  const remaining = Math.max(0, tier.rounds - rounds.used);
  return { tier, rounds, remaining, allowed: remaining > 0 && !rounds.pending && !rounds.reservedNative, head: pull.head.sha };
}

function main() {
  const argv = process.argv.slice(2);
  const arg = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);
  const repo = arg('--repo', process.env.GITHUB_REPOSITORY || 'tiebanyinshi/yuzu-2.0');
  const pr = Number(arg('--pr', process.env.PR_NUMBER || ''));
  if (!Number.isInteger(pr) || pr < 1) {
    console.error('✗ 要 --pr <号>');
    process.exit(2);
  }
  const data = loadPr(repo, pr);
  const b = budgetFor(data);
  if (argv.includes('--json')) {
    console.log(
      JSON.stringify(
        {
          repo,
          pr,
          head: b.head,
          tier: b.tier.tier,
          label: b.tier.label,
          limit: b.tier.rounds,
          used: b.rounds.used,
          remaining: b.remaining,
          pending: b.rounds.pending,
          allowed: b.allowed,
          reasons: b.tier.reasons,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`${describeTier(b.tier)}\n已用 ${b.rounds.used} 轮，剩 ${b.remaining} 轮${b.rounds.pending || b.rounds.reservedNative ? '（有一轮正在审）' : ''}`);
  }
  if (!argv.includes('--post') || data.pull.state !== 'open') return;
  const body = renderBudget({ tier: b.tier, rounds: b.rounds, head: b.head, checklist: renderMarkdown(matchItems(data.files)), pause: REVIEW_PAUSE });
  const mine = data.comments.find((c) => isBot(c.user) && (c.body ?? '').startsWith(MARKER));
  if (mine && mine.body === body) return console.log('名额评论没变');
  if (mine) gh(['api', '-X', 'PATCH', `repos/${repo}/issues/comments/${mine.id}`, '--input', '-'], JSON.stringify({ body }));
  else gh(['api', '-X', 'POST', `repos/${repo}/issues/${pr}/comments`, '--input', '-'], JSON.stringify({ body }));
  console.log(mine ? '已更新名额评论' : '已发名额评论');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(
      `✗ ${
        String(e.stderr ?? e.message)
          .trim()
          .split('\n')[0]
      }`,
    );
    process.exit(1);
  }
}
