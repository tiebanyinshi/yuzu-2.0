// 审查名额脚本与工作流（scripts/review-budget.mjs、.github/workflows/review-budget.yml）。不要数据库、不连 GitHub。
// 覆盖：Antigravity 审查计数、同 SHA 去重、陌生人伪造拦截、Codex 额度用尽不卡 reservedNative、@agy/@codex 触发与防自循环、原 Codex 路径兼容。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import * as tierModule from '../scripts/review-tier.mjs';
// @ts-expect-error 同上
import * as budgetModule from '../scripts/review-budget.mjs';

interface User {
  login: string;
  type?: string;
}
interface Tier {
  tier: 'quick' | 'standard' | 'deep';
  label: string;
  rounds: number;
  maxRounds: number;
  reasons: string[];
  stats: { codeLines: number; codeFiles: number; dataWrites: number; deps: boolean };
}
interface Outcome {
  at: string;
  sha: string | null;
  findings: boolean;
}
interface Rounds {
  outcomes: Outcome[];
  pending: boolean;
  reservedNative: boolean;
  used: number;
}
interface BudgetResult {
  tier: Tier;
  rounds: Rounds;
  remaining: number;
  allowed: boolean;
  head: string;
}

const t = tierModule as {
  reviewTier: (files: { path: string; additions?: number; deletions?: number; patch?: string | null }[], opts?: { force?: string }) => Tier;
};
const b = budgetModule as {
  CODEX_BOT: string;
  MARKER: string;
  AGY_MARKER: string;
  countRounds: (input: {
    reviews?: { user: User; body: string; commit_id: string; submitted_at: string }[];
    comments?: { user: User; author_association?: string; body: string; created_at: string; updated_at?: string }[];
    draft?: boolean;
  }) => Rounds;
  renderBudget: (input: { tier: Tier; rounds: Rounds; head: string; checklist?: string }) => string;
  budgetFor: (input: {
    pull: { draft?: boolean; head: { sha: string }; labels?: { name: string }[] };
    files: { path: string; additions?: number; deletions?: number; patch?: string | null }[];
    reviews: { user: User; body: string; commit_id: string; submitted_at: string }[];
    comments: { user: User; author_association?: string; body: string; created_at: string; updated_at?: string }[];
    commits: string[];
  }) => BudgetResult;
};

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);
const dev: User = { login: '55ylvia', type: 'User' };
const owner: User = { login: 'tiebanyinshi', type: 'User' };
const codexBot = (): User => ({ login: b.CODEX_BOT, type: 'Bot' });
const actionsBot = (): User => ({ login: 'github-actions[bot]', type: 'Bot' });

const codexFindings = (sha: string, at: string) => ({
  user: codexBot(),
  body: '<!-- codex-review-receipt:v1 -->\n### 💡 Codex Review\nHere are some suggestions',
  commit_id: sha,
  submitted_at: at,
});
const codexClean = (sha: string, at: string) => ({
  user: codexBot(),
  body: `Codex Review: Didn't find any major issues. :+1:\n\n**Reviewed commit:** \`${sha.slice(0, 10)}\``,
  created_at: at,
});
const codexSummary = (sha: string, findingsFlag: boolean, status = 'completed', at = '2026-12-08T08:00:00Z') => ({
  user: codexBot(),
  author_association: 'NONE',
  body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${sha}","has_any_findings":${findingsFlag},"status":"${status}"}} -->`,
  created_at: at,
});
const codexQuotaLimit = (at: string) => ({
  user: codexBot(),
  author_association: 'NONE',
  body: 'You have reached your Codex usage limits for code reviews. You can see your limits in the Codex usage dashboard.',
  created_at: at,
});
const agyComment = ({
  sha,
  at,
  codeStatus = 'completed',
  p0 = 0,
  p1 = 0,
  securityStatus = 'completed',
  securityFindings = 0,
  user = owner,
  assoc = 'OWNER',
  footer = '\n\n请在 PR 评论发表半角 `@agy review`（或 `@codex review`）进入下一轮。',
}: {
  sha: string;
  at: string;
  codeStatus?: string;
  p0?: number;
  p1?: number;
  securityStatus?: string;
  securityFindings?: number;
  user?: User;
  assoc?: string;
  footer?: string;
}) => ({
  user,
  author_association: assoc,
  body: `<!-- yuzu-agy-review:v1 ${JSON.stringify({
    pr: 324,
    sha,
    round: 1,
    limit: 3,
    tier: 'deep',
    scope: 'full',
    code: { status: codeStatus, p0, p1 },
    security: { status: securityStatus, findings: securityFindings },
  })} -->\n### 【PR 审查官｜代码与安全审查】${footer}`,
  created_at: at,
});

describe('Antigravity PR 审查官计数与增量收敛', () => {
  it('无问题（p0=0, p1=0）计 1 轮且可合并；独立安全发现不触发代码 findings', () => {
    const rounds = b.countRounds({
      comments: [agyComment({ sha: SHA_A, at: '2026-12-08T10:00:00Z', p0: 0, p1: 0, securityFindings: 2 })],
    });
    expect(rounds).toEqual({
      outcomes: [{ at: '2026-12-08T10:00:00Z', sha: SHA_A, findings: false }],
      pending: false,
      reservedNative: false,
      used: 1,
    });
    const tier = t.reviewTier([{ path: '.github/workflows/review-budget.yml', additions: 4, deletions: 2 }]);
    expect(b.renderBudget({ tier, rounds, head: SHA_A })).toContain('可以合并');
  });

  it('有问题（p0/p1>0）计 1 轮，支持 @agy review 增量多轮直到用满或无问题', () => {
    const r1 = b.countRounds({
      comments: [agyComment({ sha: SHA_A, at: '2026-12-08T10:00:00Z', p0: 1, p1: 2 })],
    });
    expect(r1).toMatchObject({ used: 1, pending: false, reservedNative: false, outcomes: [{ sha: SHA_A, findings: true }] });

    const r1Pending = b.countRounds({
      comments: [
        agyComment({ sha: SHA_A, at: '2026-12-08T10:00:00Z', p0: 1, p1: 2 }),
        { user: dev, author_association: 'COLLABORATOR', body: '@agy review 第 2/3 轮（增量）', created_at: '2026-12-08T10:20:00Z' },
      ],
    });
    expect(r1Pending).toMatchObject({ used: 2, pending: true, reservedNative: false });

    const r2Clean = b.countRounds({
      comments: [
        agyComment({ sha: SHA_A, at: '2026-12-08T10:00:00Z', p0: 1, p1: 2 }),
        { user: dev, author_association: 'COLLABORATOR', body: '@agy review 第 2/3 轮（增量）', created_at: '2026-12-08T10:20:00Z' },
        agyComment({ sha: SHA_B, at: '2026-12-08T10:30:00Z', p0: 0, p1: 0 }),
      ],
    });
    expect(r2Clean).toMatchObject({
      used: 2,
      pending: false,
      reservedNative: false,
      outcomes: [
        { sha: SHA_A, findings: true },
        { sha: SHA_B, findings: false },
      ],
    });

    const tier = t.reviewTier([{ path: 'scripts/review-budget.mjs', additions: 50, deletions: 10 }]);
    expect(tier.tier).toBe('deep');
    expect(b.renderBudget({ tier, rounds: r2Clean, head: SHA_B })).toContain('可以合并');

    const r3Findings = b.countRounds({
      comments: [
        agyComment({ sha: SHA_A, at: '2026-12-08T10:00:00Z', p1: 1 }),
        agyComment({ sha: SHA_B, at: '2026-12-08T10:30:00Z', p1: 1 }),
        agyComment({ sha: SHA_C, at: '2026-12-08T11:00:00Z', p0: 1 }),
      ],
    });
    expect(r3Findings.used).toBe(3);
    expect(b.renderBudget({ tier, rounds: r3Findings, head: SHA_C })).toContain('名额用完了');
  });

  it('in_progress / blocked / 缺失 code.status 与仅安全审查不占名额', () => {
    const pendingPlaceholder = b.countRounds({
      comments: [
        agyComment({ sha: SHA_A, at: '2026-12-08T10:00:00Z', codeStatus: 'in_progress', securityStatus: 'in_progress' }),
        agyComment({ sha: SHA_B, at: '2026-12-08T10:05:00Z', codeStatus: 'blocked', securityStatus: 'completed', securityFindings: 2 }),
        {
          user: owner,
          author_association: 'OWNER',
          body: '<!-- yuzu-agy-review:v1 {"pr":324,"sha":"' + SHA_C + '","security":{"status":"completed","findings":1}} -->',
          created_at: '2026-12-08T10:10:00Z',
        },
      ],
    });
    expect(pendingPlaceholder).toEqual({ outcomes: [], pending: false, reservedNative: true, used: 1 });
  });

  it('同一 sha 的已完成 Antigravity 评论不重复计数（含大小写归一化）', () => {
    const rounds = b.countRounds({
      comments: [
        agyComment({ sha: SHA_A.toUpperCase(), at: '2026-12-08T10:10:00Z', p1: 1 }),
        agyComment({ sha: SHA_A, at: '2026-12-08T10:00:00Z', p0: 0, p1: 0 }),
        agyComment({ sha: SHA_B, at: '2026-12-08T10:20:00Z', p1: 1 }),
      ],
    });
    expect(rounds.used).toBe(2);
    expect(rounds.outcomes).toEqual([
      { at: '2026-12-08T10:00:00Z', sha: SHA_A, findings: false },
      { at: '2026-12-08T10:20:00Z', sha: SHA_B, findings: true },
    ]);
  });

  it('陌生人、无信任关联身份、Bot 与畸形 JSON 均无法伪造刷名额', () => {
    const rounds = b.countRounds({
      draft: true,
      comments: [
        agyComment({ sha: SHA_A, at: '2026-12-08T10:00:00Z', p1: 1, user: { login: 'stranger', type: 'User' }, assoc: 'NONE' }),
        agyComment({ sha: SHA_A, at: '2026-12-08T10:01:00Z', p1: 1, user: { login: 'contrib', type: 'User' }, assoc: 'CONTRIBUTOR' }),
        {
          user: { login: 'no-assoc', type: 'User' },
          body: `<!-- yuzu-agy-review:v1 {"pr":324,"sha":"${SHA_A}","code":{"status":"completed","p1":1}} -->`,
          created_at: '2026-12-08T10:02:00Z',
        },
        agyComment({ sha: SHA_A, at: '2026-12-08T10:02:30Z', p1: 1, user: { login: 'empty-assoc', type: 'User' }, assoc: '' }),
        agyComment({ sha: SHA_A, at: '2026-12-08T10:03:00Z', p1: 1, user: actionsBot(), assoc: 'OWNER' }),
        { user: owner, author_association: 'OWNER', body: '<!-- yuzu-agy-review:v1 {not-json} -->', created_at: '2026-12-08T10:04:00Z' },
      ],
    });
    expect(rounds).toEqual({ outcomes: [], pending: false, reservedNative: false, used: 0 });

    const trusted = b.countRounds({
      comments: [
        agyComment({ sha: SHA_A, at: '2026-12-08T10:00:00Z', p0: 0, p1: 0, user: { login: 'org-member', type: 'User' }, assoc: 'MEMBER' }),
        agyComment({ sha: SHA_B, at: '2026-12-08T10:10:00Z', p0: 0, p1: 1, user: dev, assoc: 'COLLABORATOR' }),
      ],
    });
    expect(trusted.used).toBe(2);
  });
});

describe('Codex 额度用尽兜底与不卡死 reservedNative', () => {
  it('Codex 摘要 status=failed 且已有 Antigravity 无问题/有问题结果时，reservedNative 为 false 且不误加 Codex 轮次', () => {
    const cleanAfterFailed = b.countRounds({
      comments: [codexSummary(SHA_A, true, 'failed', '2026-12-08T08:42:41Z'), codexQuotaLimit('2026-12-08T08:42:44Z'), agyComment({ sha: SHA_A, at: '2026-12-08T09:00:00Z', p0: 0, p1: 0 })],
    });
    expect(cleanAfterFailed).toEqual({
      outcomes: [{ at: '2026-12-08T09:00:00Z', sha: SHA_A, findings: false }],
      pending: false,
      reservedNative: false,
      used: 1,
    });

    const findingsThenRetry = b.countRounds({
      comments: [
        codexSummary(SHA_A, true, 'failed', '2026-12-08T08:42:41Z'),
        codexQuotaLimit('2026-12-08T08:42:44Z'),
        agyComment({ sha: SHA_A, at: '2026-12-08T09:00:00Z', p0: 0, p1: 0 }),
        { user: dev, author_association: 'COLLABORATOR', body: '@agy review 第 2 轮', created_at: '2026-12-08T09:30:00Z' },
      ],
    });
    expect(findingsThenRetry).toMatchObject({ used: 2, pending: true, reservedNative: false });
    expect(findingsThenRetry.outcomes).toHaveLength(1);
  });

  it('PR 仅有额度用尽提示且 Antigravity 接管时，reservedNative 为 false；接管前仍为首审预留 1 轮', () => {
    const beforeAgy = b.countRounds({
      comments: [codexSummary(SHA_A, true, 'failed', '2026-12-08T08:42:41Z'), codexQuotaLimit('2026-12-08T08:42:44Z')],
    });
    expect(beforeAgy).toEqual({ outcomes: [], pending: false, reservedNative: true, used: 1 });

    // PR #320 场景：开审 failed + usage limits 后作者重试 @codex review（仍 failed），不把失败开审误记为「无问题」轮次
    const retryAfterFailed = b.countRounds({
      comments: [
        codexSummary(SHA_A, true, 'failed', '2026-12-08T03:48:07Z'),
        codexQuotaLimit('2026-12-08T03:48:09Z'),
        { user: dev, author_association: 'COLLABORATOR', body: '@codex review 第 1/1 轮', created_at: '2026-12-08T03:48:21Z' },
        codexQuotaLimit('2026-12-08T03:48:31Z'),
      ],
    });
    expect(retryAfterFailed).toEqual({ outcomes: [], pending: true, reservedNative: false, used: 1 });

    // summary 停在 in_progress + 额度用尽提示，Antigravity 接管后不卡死
    const stuckInProgress = b.countRounds({
      comments: [codexSummary(SHA_A, false, 'in_progress', '2026-12-08T08:42:41Z'), codexQuotaLimit('2026-12-08T08:42:44Z'), agyComment({ sha: SHA_A, at: '2026-12-08T09:00:00Z', p0: 0, p1: 0 })],
    });
    expect(stuckInProgress).toEqual({
      outcomes: [{ at: '2026-12-08T09:00:00Z', sha: SHA_A, findings: false }],
      pending: false,
      reservedNative: false,
      used: 1,
    });
  });

  it('Codex 开审静默通过后，第 2 轮 @codex review 因额度失败改由 Antigravity 接管时共算 2 轮', () => {
    const rounds = b.countRounds({
      comments: [
        codexSummary(SHA_A, false, 'failed', '2026-12-08T08:00:00Z'),
        { user: dev, author_association: 'COLLABORATOR', body: '@codex review 第 2 轮', created_at: '2026-12-08T09:00:00Z' },
        codexQuotaLimit('2026-12-08T09:01:00Z'),
        agyComment({ sha: SHA_B, at: '2026-12-08T09:10:00Z', p0: 0, p1: 0 }),
      ],
    });
    expect(rounds.used).toBe(2);
    expect(rounds.reservedNative).toBe(false);
    expect(rounds.pending).toBe(false);
  });
});

describe('申请口令识别、全角防自触发与原 Codex 兼容性', () => {
  it('同时支持 @agy review 与 @codex review；全角 ＠、名额评论、Antigravity 审查评论自身与 Bot 均不触发', () => {
    const noneTriggered = b.countRounds({
      comments: [
        agyComment({ sha: SHA_A, at: '2026-12-08T10:00:00Z', p1: 1 }),
        { user: dev, body: '＠agy review 全角不触发；foo@agy review 邮箱不触发；＠codex review 全角不触发', created_at: '2026-12-08T10:05:00Z' },
        { user: actionsBot(), body: '@agy review', created_at: '2026-12-08T10:06:00Z' },
        { user: owner, body: `${b.MARKER}\n@agy review @codex review`, created_at: '2026-12-08T10:07:00Z' },
        { user: owner, author_association: 'OWNER', body: `${b.AGY_MARKER}{"pr":324,"sha":"${SHA_A}","code":{"status":"in_progress"}} -->\n@agy review`, created_at: '2026-12-08T10:08:00Z' },
      ],
    });
    expect(noneTriggered).toMatchObject({ used: 1, pending: false });

    for (const text of ['【主线·开发】@agy review', '@AGY   review', '【主线·开发】@codex review']) {
      const hit = b.countRounds({
        comments: [agyComment({ sha: SHA_A, at: '2026-12-08T10:00:00Z', p1: 1 }), { user: dev, body: text, created_at: '2026-12-08T10:10:00Z' }],
      });
      expect(hit, text).toMatchObject({ used: 2, pending: true });
    }
  });

  it('renderBudget 清晰说明 Codex / Antigravity、包含全角 ＠agy review 与 ＠codex review 且不含半角审查口令', () => {
    const tier = t.reviewTier([{ path: 'src/server/modules/dishes.ts', additions: 300 }]);
    const r1 = b.countRounds({
      comments: [agyComment({ sha: SHA_A, at: '2026-12-08T10:00:00Z', p1: 1 })],
    });
    const body = b.renderBudget({ tier, rounds: r1, head: SHA_B });
    expect(body).toContain('Codex / Antigravity');
    expect(body).toContain('＠agy review');
    expect(body).toContain('＠codex review');
    expect(body).not.toMatch(/(?<![\w.])@(?:codex|agy)\s+review\b/i);
  });

  it('原 Codex 机器人路径与 budgetFor 无回归', () => {
    const budget = b.budgetFor({
      pull: { draft: false, head: { sha: SHA_B }, labels: [] },
      files: [{ path: 'src/server/modules/dishes.ts', additions: 300, deletions: 0, patch: '+const x = 1;' }],
      reviews: [codexFindings(SHA_A, '2026-12-08T10:00:00Z')],
      comments: [codexSummary(SHA_A, true, 'completed', '2026-12-08T09:59:00Z'), { user: dev, body: '@codex review', created_at: '2026-12-08T10:10:00Z' }, codexClean(SHA_B, '2026-12-08T10:20:00Z')],
      commits: ['fix: dishes'],
    });
    expect(budget.tier.tier).toBe('standard');
    expect(budget.rounds).toMatchObject({ used: 2, pending: false, reservedNative: false });
    expect(budget.remaining).toBe(0);
    expect(budget.allowed).toBe(false);
  });
});

describe('审查名额工作流（.github/workflows/review-budget.yml）', () => {
  const wf = readFileSync(fileURLToPath(new URL('../.github/workflows/review-budget.yml', import.meta.url)), 'utf8');

  it('保持触发事件与最小 permissions 不变，且 issue_comment 条件包含 @agy review 与 yuzu-agy-review 标记', () => {
    expect(wf).toMatch(
      /^on:\n {2}pull_request_target:\n {4}types: \[opened, reopened, synchronize, ready_for_review, converted_to_draft, labeled, unlabeled\]\n {2}pull_request_review:\n {4}types: \[submitted\]\n {2}issue_comment:\n {4}types: \[created\]/m,
    );
    expect(wf).toMatch(/^permissions:\n {2}contents: read\n {2}pull-requests: write\n {2}issues: write/m);
    expect(wf).toContain("contains(github.event.comment.body, '@codex review')");
    expect(wf).toContain("contains(github.event.comment.body, '@agy review')");
    expect(wf).toContain("contains(github.event.comment.body, '<!-- yuzu-agy-review:v1 ')");
    expect(wf).toContain("github.event.comment.user.login == 'chatgpt-codex-connector[bot]'");
    expect(wf).toContain('ref: ${{ github.event.repository.default_branch }}');
    expect(wf).toContain('sparse-checkout: scripts');
    expect(wf).toContain('node scripts/review-budget.mjs --pr "$PR_NUMBER" --post');
  });
});
