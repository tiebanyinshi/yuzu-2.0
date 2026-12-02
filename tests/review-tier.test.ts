// 审查档位与名额（scripts/review-tier.mjs、scripts/review-budget.mjs，docs/REVIEW.md 第 3、4 节）。不要数据库。
// 核对的是：档位只看改动本身、碰到深审路径一定深审、硬上限 3 轮；名额按 GitHub 上实际发生的审查数，不清零、不漏算正在审的。
import { describe, expect, it } from 'vitest';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import * as tierModule from '../scripts/review-tier.mjs';
// @ts-expect-error 同上
import * as budgetModule from '../scripts/review-budget.mjs';
// @ts-expect-error 同上
import * as planModule from '../scripts/test-plan.mjs';

interface FileChange {
  path: string;
  additions?: number;
  deletions?: number;
  patch?: string | null;
}
interface Tier {
  tier: 'quick' | 'standard' | 'deep';
  label: string;
  rounds: number;
  maxRounds: number;
  reasons: string[];
  stats: { codeLines: number; codeFiles: number; dataWrites: number; deps: boolean };
}
interface Rounds {
  outcomes: { at: string; sha: string | null; findings: boolean }[];
  pending: boolean;
  reservedNative: boolean;
  used: number;
}
type User = { login: string; type?: string };
const t = tierModule as {
  MAX_ROUNDS: number;
  reviewTier: (files: FileChange[], opts?: { force?: string }) => Tier;
  changesDependencies: (patch: string) => boolean;
};
const b = budgetModule as {
  CODEX_BOT: string;
  MARKER: string;
  countRounds: (input: {
    reviews?: { user: User; body: string; commit_id: string; submitted_at: string }[];
    comments?: { user: User; body: string; created_at: string; updated_at?: string }[];
    draft?: boolean;
  }) => Rounds;
  renderBudget: (input: { tier: Tier; rounds: Rounds; head: string }) => string;
};
const p = planModule as {
  classifyFile: (file: string) => { level: string };
  packageJobs: (changed: string[], full: boolean) => { miniprogram: boolean; staffmp: boolean };
};

const code = (path: string, lines = 10, patch = '+const a = 1;'): FileChange => ({ path, additions: lines, deletions: 0, patch });
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const HEAD = 'c'.repeat(40);
const dev: User = { login: 'tiebanyinshi', type: 'User' };
const bot = (): User => ({ login: b.CODEX_BOT, type: 'Bot' });
const findings = (sha: string, at: string) => ({ user: bot(), body: '<!-- codex-review-receipt:v1 -->\n### 💡 Codex Review\nHere are some suggestions', commit_id: sha, submitted_at: at });
const clean = (sha: string, at: string) => ({ user: bot(), body: `Codex Review: Didn't find any major issues. :+1:\n\n**Reviewed commit:** \`${sha.slice(0, 10)}\``, created_at: at });
const request = (at: string, user: User = dev) => ({ user, body: '【主线·开发】@codex review\n\n第 2 轮', created_at: at });

describe('审查档位', () => {
  it('硬上限 3 轮，三档 1 / 2 / 3', () => {
    expect(t.MAX_ROUNDS).toBe(3);
    expect(t.reviewTier([{ path: 'docs/TESTING.md', additions: 900, deletions: 0 }]).rounds).toBe(1);
    expect(t.reviewTier([code('src/server/modules/dishes.ts', 400)]).rounds).toBe(2);
    expect(t.reviewTier([code('src/server/migrations/800_x.sql', 5)]).rounds).toBe(3);
    expect(t.reviewTier([code('src/server/modules/dishes.ts', 5)], { force: 'deep' }).rounds).toBe(3);
  });

  it('只改文档、AI 说明、小程序包是快审，不管多长', () => {
    for (const f of ['docs/REVIEW.md', 'AGENTS.md', '.claude/skills/x/SKILL.md', '.gemini/settings.json', 'miniprogram/pages/a.ts', 'staff-miniprogram/src/b.ts', '.github/pull_request_template.md'])
      expect(t.reviewTier([{ path: f, additions: 3000, deletions: 0 }]).tier, f).toBe('quick');
  });

  it('代码改得少、不写数据是快审；写了数据或动了依赖至少标准', () => {
    expect(t.reviewTier([code('src/client/features/dishes/DishPage.tsx', 120)]).tier).toBe('quick');
    expect(t.reviewTier([code('src/server/modules/dishes.ts', 30, '+  await sql`UPDATE dishes SET name = ${n}`;')]).tier).toBe('standard');
    expect(t.reviewTier([code('src/client/a.tsx', 10), { path: 'package.json', additions: 1, deletions: 1, patch: '-    "zod": "^4.6.7",\n+    "zod": "^4.7.0",' }]).tier).toBe('standard');
    expect(t.reviewTier([code('src/client/a.tsx', 10)]).tier).toBe('quick');
    // 拿不到改动内容（GitHub 对超大文件不给 patch）：当写了数据
    expect(t.reviewTier([{ path: 'src/server/modules/dishes.ts', additions: 20, deletions: 0, patch: null }]).tier).toBe('standard');
  });

  it('发版只改版本号、只改 npm 命令不算动依赖', () => {
    expect(t.changesDependencies('-  "version": "8.3.16",\n+  "version": "8.3.17",')).toBe(false);
    expect(t.changesDependencies('+    "test:health": "node scripts/test-health.mjs",')).toBe(false);
    expect(t.changesDependencies('+    "zod": "^4.7.0",')).toBe(true);
    const release = t.reviewTier([
      { path: 'package.json', additions: 1, deletions: 1, patch: '-  "version": "8.3.16",\n+  "version": "8.3.17",' },
      { path: 'CHANGELOG.md', additions: 20, deletions: 0 },
    ]);
    expect(release.tier).toBe('quick');
  });

  it('碰到资金、权限、迁移、CI、审查规则本身一定深审；改得很多也深审', () => {
    for (const f of [
      'src/server/modules/wallet.ts',
      'src/server/modules/frontdesk/visits.ts',
      'src/shared/permissions.ts',
      'src/server/auth/session.ts',
      '.github/workflows/ci.yml',
      'scripts/update.sh',
      'scripts/review-tier.mjs',
      'compose.yaml',
    ])
      expect(t.reviewTier([code(f, 1)]).tier, f).toBe('deep');
    expect(t.reviewTier([code('src/client/a.tsx', 1600)]).tier).toBe('deep');
    expect(t.reviewTier(Array.from({ length: 41 }, (_, i) => code(`src/client/f${i}.tsx`, 2))).tier).toBe('deep');
  });

  it('锁文件、用时表不算开发强度', () => {
    const r = t.reviewTier([code('src/client/a.tsx', 20), { path: 'package-lock.json', additions: 5000, deletions: 4000 }, { path: 'scripts/ci/timings.json', additions: 800, deletions: 800 }]);
    expect(r.stats.codeLines).toBe(20);
  });
});

describe('审查名额', () => {
  it('有问题、没问题的结果各算一轮；安全审查不算；新提交不清零', () => {
    const r = b.countRounds({
      reviews: [findings(SHA_A, '2026-12-02T10:00:00Z'), { user: bot(), body: '### 🛡️ Codex Security Review', commit_id: SHA_A, submitted_at: '2026-12-02T10:05:00Z' }],
      comments: [request('2026-12-02T11:00:00Z'), clean(SHA_B, '2026-12-02T11:10:00Z')],
    });
    expect(r.used).toBe(2);
    expect(r.pending).toBe(false);
    expect(r.outcomes.map((o) => o.findings)).toEqual([true, false]);
  });

  it('申请了还没出结果的算一轮；机器人的评论不算申请', () => {
    const r = b.countRounds({
      reviews: [findings(SHA_A, '2026-12-02T10:00:00Z')],
      comments: [request('2026-12-02T10:30:00Z'), request('2026-12-02T10:40:00Z', { login: 'github-actions[bot]', type: 'Bot' })],
    });
    expect(r).toMatchObject({ used: 2, pending: true });
    const botOnly = b.countRounds({ reviews: [findings(SHA_A, '2026-12-02T10:00:00Z')], comments: [request('2026-12-02T10:40:00Z', { login: 'github-actions[bot]', type: 'Bot' })] });
    expect(botOnly).toMatchObject({ used: 1, pending: false });
  });

  it('开 PR 时那次没问题只更新摘要评论：补算一轮；摘要后来被复审覆盖成新提交也不漏算、不重算', () => {
    const summary = (sha: string, findingsFlag: boolean, status = 'completed') => ({
      user: bot(),
      body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${sha}","has_any_findings":${findingsFlag},"status":"${status}"}} -->`,
      created_at: '2026-12-02T09:00:00Z',
    });
    // 只有开 PR 那一次、没问题
    const opening = b.countRounds({ comments: [summary(HEAD, false)] });
    expect(opening).toMatchObject({ used: 1, reservedNative: false });
    expect(b.renderBudget({ tier: t.reviewTier([code('src/client/a.tsx', 5)]), rounds: opening, head: HEAD })).toContain('可以合并');
    // 开 PR 那次没问题，复审一次也没问题：摘要被覆盖成复审的提交，照样算两轮（本 PR #139 就是这样）
    expect(b.countRounds({ comments: [summary(SHA_B, false), request('2026-12-02T10:00:00Z'), clean(SHA_B, '2026-12-02T10:10:00Z')] }).used).toBe(2);
    // 开 PR 那次有问题：已经由「💡」算过，摘要不再补算
    expect(b.countRounds({ reviews: [findings(SHA_A, '2026-12-02T09:10:00Z')], comments: [summary(SHA_A, true)] }).used).toBe(1);
    expect(b.countRounds({ reviews: [findings(SHA_A, '2026-12-02T09:10:00Z')], comments: [summary(SHA_B, false), request('2026-12-02T10:00:00Z'), clean(SHA_B, '2026-12-02T10:10:00Z')] }).used).toBe(
      2,
    );
    // 摘要还在审：算正在审，不重复留
    expect(b.countRounds({ comments: [summary(HEAD, false, 'in_progress')] })).toMatchObject({ used: 1, reservedNative: true });
  });

  it('还没有结果：不是草稿时给开 PR 那一次留一轮，草稿不留', () => {
    expect(b.countRounds({}).used).toBe(1);
    expect(b.countRounds({ draft: true }).used).toBe(0);
  });

  it('名额评论：写明剩几轮与增量范围；自己不含半角的审查口令；用完了写明不再申请', () => {
    const tier = t.reviewTier([code('src/server/modules/dishes.ts', 400)]);
    const one = b.countRounds({ reviews: [findings(SHA_A, '2026-12-02T10:00:00Z')] });
    const text = b.renderBudget({ tier, rounds: one, head: HEAD });
    expect(text.startsWith(b.MARKER)).toBe(true);
    expect(text).toContain('剩 **1**');
    expect(text).toContain(`${SHA_A.slice(0, 7)}..${HEAD.slice(0, 7)}`);
    expect(text).not.toMatch(/@codex\s+review/i);
    const two = b.countRounds({ reviews: [findings(SHA_A, '2026-12-02T10:00:00Z'), findings(SHA_B, '2026-12-02T12:00:00Z')] });
    expect(b.renderBudget({ tier, rounds: two, head: HEAD })).toContain('名额用完了');
    const done = b.countRounds({ comments: [clean(HEAD, '2026-12-02T10:00:00Z')] });
    expect(b.renderBudget({ tier, rounds: done, head: HEAD })).toContain('可以合并');
  });
});

describe('小程序 job 随改动跑', () => {
  it('员工小程序包与顾客小程序包一样只跑自己的 job；共用类型两个都跑；全量都跑', () => {
    expect(p.classifyFile('staff-miniprogram/src/pages/a.ts').level).toBe('staffmp');
    expect(p.classifyFile('.claude/skills/yuzu-review/SKILL.md').level).toBe('docs');
    expect(p.classifyFile('.github/pull_request_template.md').level).toBe('docs');
    expect(p.classifyFile('.github/workflows/ci.yml').level).toBe('high');
    expect(p.packageJobs(['staff-miniprogram/src/a.ts'], false)).toEqual({ miniprogram: false, staffmp: true });
    expect(p.packageJobs(['miniprogram/pages/a.ts'], false)).toEqual({ miniprogram: true, staffmp: false });
    expect(p.packageJobs(['src/shared/oa.ts'], false)).toEqual({ miniprogram: true, staffmp: true });
    expect(p.packageJobs(['src/server/modules/dishes.ts'], false)).toEqual({ miniprogram: false, staffmp: false });
    expect(p.packageJobs(['docs/TESTING.md'], true)).toEqual({ miniprogram: true, staffmp: true });
  });
});
