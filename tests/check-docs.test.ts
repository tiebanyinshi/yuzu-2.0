// 文档检查（工程治理一期，scripts/check-docs.mjs）：每一条认得出该认的、放得过该放的。不要数据库。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { test } from './steps';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import * as docsCheck from '../scripts/check-docs.mjs';

const {
  AGENTS_BUDGET_BYTES,
  DECISION_PREFIX_BASELINE,
  decisionIds,
  decisionPrefixProblems,
  INDEX_END,
  INDEX_START,
  buildIndex,
  checkDocs,
  classifyDoc,
  inIndex,
  devProfile,
  docRefs,
  docTitle,
  patternToRegExp,
  relativeLinks,
  replaceIndex,
  resolveLink,
} = docsCheck as {
  AGENTS_BUDGET_BYTES: number;
  DECISION_PREFIX_BASELINE: Record<string, { groups: number; repeat: number; why: string }>;
  decisionIds: (markdown: string) => { prefix: string; num: number; key: string; line: number; group: { title: string; line: number } }[];
  decisionPrefixProblems: (markdown: string, file?: string, baseline?: Record<string, { groups: number; repeat: number; why: string }>) => string[];
  INDEX_END: string;
  INDEX_START: string;
  buildIndex: (docs: { rel: string; title: string }[]) => string;
  inIndex: (rel: string) => boolean;
  checkDocs: (files: string[], read: (path: string) => string | null) => { problems: string[]; docs: { rel: string; title: string }[]; wantedReadme: string | null };
  classifyDoc: (rel: string) => string;
  devProfile: (agents: string) => Record<string, string[]> | null;
  docRefs: (text: string) => string[];
  docTitle: (markdown: string) => string | null;
  patternToRegExp: (pattern: string) => RegExp;
  relativeLinks: (markdown: string) => { line: number; target: string }[];
  replaceIndex: (readme: string, index: string) => string | null;
  resolveLink: (fromFile: string, target: string) => string | null;
};

const PROFILE = [
  '## 快测、门禁与高风险目录（oil-dev）',
  '',
  '- 快测：`npx vitest run tests/{target}.test.ts`',
  '- 门禁：`npm test`',
  '- 高风险：`src/server/migrations/`、`src/shared/money.ts`',
  '- 禁改：`miniprogram/`',
  '',
].join('\n');

/** 一个刚好能过检查的小仓库 */
function repo(overrides: Record<string, string | null> = {}) {
  const base: Record<string, string> = {
    'AGENTS.md': `# AGENTS.md\n\n见 [加锁顺序](docs/LOCKING.md)。\n\n${PROFILE}`,
    'docs/LOCKING.md': '# 加锁顺序\n',
    'docs/HANDOFF_V1.md': '# 1.0 交接说明\n\n命令在 `docs/LOCKING.md`。\n',
    'src/server/migrations/001_init.sql': '-- 见 docs/LOCKING.md\n',
    'src/shared/money.ts': 'export const a = 1;\n',
    'miniprogram/app.ts': '// docs/NOT_CHECKED.md\n',
  };
  const files: Record<string, string | null> = { ...base, ...overrides };
  const present = (path: string) => files[path] ?? null;
  const docs = Object.keys(files)
    .filter((f) => f.startsWith('docs/') && f.endsWith('.md') && f !== 'docs/README.md' && files[f] !== null)
    .sort()
    .map((f) => ({ rel: f.slice(5), title: docTitle(files[f]!) ?? '' }))
    .filter((d) => d.title);
  if (!('docs/README.md' in overrides)) files['docs/README.md'] = replaceIndex(`# 文档索引\n\n${INDEX_START}\n${INDEX_END}\n`, buildIndex(docs));
  return { list: Object.keys(files), read: present };
}
const problemsOf = (overrides: Record<string, string | null> = {}) => {
  const r = repo(overrides);
  return checkDocs(r.list, r.read).problems;
};

describe('文档检查', () => {
  test('文档预算与本地链接', async ({ step }) => {
    await step('小仓库整套通过；小程序线目录里写的文档名不查', () => {
      expect(problemsOf()).toEqual([]);
    });

    await step('AGENTS.md 超过预算报出来，刚好在预算里放过', () => {
      const pad = (bytes: number) => `# AGENTS.md\n\n${PROFILE}\n${'x'.repeat(bytes)}`;
      const base = Buffer.byteLength(pad(0), 'utf8');
      expect(problemsOf({ 'AGENTS.md': pad(AGENTS_BUDGET_BYTES - base) })).toEqual([]);
      const over = problemsOf({ 'AGENTS.md': pad(AGENTS_BUDGET_BYTES - base + 1) });
      expect(over).toHaveLength(1);
      expect(over[0]).toContain('超过预算');
    });

    await step('相对链接：指不到的报出来；网址、页内锚点、代码里的不算；带锚点的按文件核对', () => {
      const md = ['[好](LOCKING.md#总则) [站外](https://example.com/a.md) [锚点](#x)', '`[代码里](NOPE.md)`', '```', '[代码块里](NOPE2.md)', '```', '[坏](MISSING.md) ![图](screenshots/x.png)'].join(
        '\n',
      );
      expect(relativeLinks(md).map((l) => l.target)).toEqual(['LOCKING.md#总则', 'MISSING.md', 'screenshots/x.png']);
      expect(resolveLink('docs/A.md', '../AGENTS.md')).toBe('AGENTS.md');
      expect(resolveLink('docs/A.md', 'LOCKING.md#总则')).toBe('docs/LOCKING.md');
      expect(resolveLink('AGENTS.md', '../outside.md')).toBeNull();
      const found = problemsOf({ 'docs/A.md': `# A\n\n${md}\n` });
      expect(found).toHaveLength(1);
      expect(found[0]).toContain('docs/A.md:8  MISSING.md');
      expect(found[0]).toContain('docs/A.md:8  screenshots/x.png');
      expect(found[0]).not.toContain('NOPE');
    });

    await step('源码、文档里写到的文档不存在时报出来（带通配的写法不算）', () => {
      expect(docRefs('见 docs/A.md 与 `docs/sub/B.md`，docs/HANDOFF_*.md 不算，mydocs/C.md 也不算')).toEqual(['docs/A.md', 'docs/sub/B.md']);
      const found = problemsOf({ 'src/shared/money.ts': '// 设计见 docs/GONE.md\nexport const a = 1;\n' });
      expect(found).toHaveLength(1);
      expect(found[0]).toContain('src/shared/money.ts:1  docs/GONE.md');
    });
  });

  test('索引生成与技能目录', async ({ step }) => {
    await step('索引：新加了文档没重新生成、文档没有标题，都报出来', () => {
      const stale = repo();
      const withNew: Record<string, string | null> = { ...Object.fromEntries(stale.list.map((f) => [f, stale.read(f)])), 'docs/NEW.md': '# 新文档\n' };
      const found = checkDocs(Object.keys(withNew), (p) => withNew[p] ?? null).problems;
      expect(found).toHaveLength(1);
      expect(found[0]).toContain('--fix');
      expect(problemsOf({ 'docs/NOTITLE.md': '没有标题\n' }).some((p) => p.includes('没有一级标题'))).toBe(true);
      expect(problemsOf({ 'docs/README.md': '# 文档索引\n' }).some((p) => p.includes('两个标记'))).toBe(true);
    });

    await step('同一个文件列了几遍（合并冲突时 git ls-files 列三遍）：索引里只出现一次，与不重复时一样', () => {
      const r = repo();
      const once = checkDocs(r.list, r.read);
      const thrice = checkDocs([...r.list, ...r.list.filter((f) => f.startsWith('docs/')), ...r.list.filter((f) => f.startsWith('docs/'))], r.read);
      expect(thrice.wantedReadme).toBe(once.wantedReadme);
      expect(thrice.problems).toEqual(once.problems);
    });

    await step('索引按文件名分组，现行规范按固定顺序、其余按文件名排', () => {
      expect(
        [
          'LOCKING.md',
          'HANDOFF_V819.md',
          'HANDOFF_MP1.md',
          'MP_PHASE3.md',
          'DEPLOY_MAC_MINI.md',
          'DEPLOY_GATEWAY.md',
          'SCHEDULE_V811.md',
          'EMENU.md',
          'changelog/CHANGELOG-8.0.md',
          'releases/v8.3.15.md',
        ].map(classifyDoc),
      ).toEqual(['core', 'handoff', 'handoff', 'mp', 'ops', 'mp', 'plan', 'module', 'changelog', 'releases']);
      // 路线图自己是现行规范，搬出来的两份分卷（ROADMAP_ 开头）归到「当时的计划与记录」；合并列车、验证规则、跨机器交接也是现行规范
      expect(['ROADMAP.md', 'ROADMAP_HISTORY.md', 'ROADMAP_MIGRATIONS.md', 'MERGE_FLOW.md', 'VERIFICATION.md', 'WORKSPACE.md'].map(classifyDoc)).toEqual([
        'core',
        'plan',
        'plan',
        'core',
        'core',
        'core',
      ]);
      const index = buildIndex([
        { rel: 'TESTING.md', title: '测试' },
        { rel: 'ZEBRA.md', title: '斑马' },
        { rel: 'LOCKING.md', title: '加锁' },
        { rel: 'APPLE.md', title: '苹果' },
      ]);
      expect(
        index
          .split('\n')
          .filter((l) => l.startsWith('- '))
          .map((l) => /`([^`]+)`/.exec(l)![1]),
      ).toEqual(['LOCKING.md', 'TESTING.md', 'APPLE.md', 'ZEBRA.md']);
    });

    await step('发版记录不逐份列进索引：新加一份发版记录不用改 docs/README.md（两个 PR 各加一行就冲突，docs/MERGE_FLOW.md 第 3.3 节）', () => {
      expect(['releases/README.md', 'releases/pr-375.md', 'releases/v8.3.15.md', 'TESTING.md', 'changelog/CHANGELOG-8.0.md'].map(inIndex)).toEqual([true, false, false, true, true]);
      const index = buildIndex([
        { rel: 'releases/README.md', title: '发版记录' },
        { rel: 'releases/pr-375.md', title: '#375 · 多会话协作' },
        { rel: 'releases/v8.3.15.md', title: 'v8.3.15' },
      ]);
      expect(index).toContain('releases/README.md');
      expect(index).not.toContain('pr-375');
      expect(index).not.toContain('v8.3.15');
      // 整个检查：多一份发版记录，索引不变、不报「索引不是最新的」；没写一级标题照旧报
      const before = checkDocs(repo().list, repo().read);
      const more = repo({ 'docs/releases/pr-999.md': '# #999 · 新的一份\n' });
      const after = checkDocs(more.list, more.read);
      expect(after.problems).toEqual(before.problems);
      expect(after.wantedReadme).toBe(before.wantedReadme);
      const untitled = repo({ 'docs/releases/pr-998.md': '没有标题\n' });
      expect(checkDocs(untitled.list, untitled.read).problems.some((p) => p.includes('没有一级标题'))).toBe(true);
    });

    await step('skill（第 6 项）：第三方副本（带 SOURCE.md）里的链接不查；不过硬条件的报出来（细节在 tests/check-skills.test.ts）', () => {
      const vendored = {
        '.claude/skills/upstream/SKILL.md': '---\nname: upstream\ndescription: x\ndisable-model-invocation: true\n---\n[上游的](../gone/SKILL.md)\n',
        '.claude/skills/upstream/SOURCE.md': '# 来源\n',
        'docs/SKILLS.md': '# 技能\n\n## 2. 名册\n\n| 外部 | `upstream` | 参考 |\n',
        '.claude/skills/upstream/LICENSE': 'MIT\n',
      };
      expect(problemsOf(vendored)).toEqual([]);
      const loud = problemsOf({ ...vendored, '.claude/skills/upstream/SKILL.md': '---\nname: upstream\ndescription: x\n---\n[上游的](../gone/SKILL.md)\n' });
      expect(loud).toHaveLength(1);
      expect(loud[0]).toContain('skill 没过硬条件 1 处');
      expect(loud[0]).toContain('disable-model-invocation');
    });
  });

  it('开发约定小节：缺了报出来；高风险、禁改的路径匹配不到文件报出来', () => {
    expect(devProfile(PROFILE)).toEqual({ 快测: ['npx vitest run tests/{target}.test.ts'], 门禁: ['npm test'], 高风险: ['src/server/migrations/', 'src/shared/money.ts'], 禁改: ['miniprogram/'] });
    expect(devProfile('# 没有这一节\n')).toBeNull();
    expect(problemsOf({ 'AGENTS.md': '# AGENTS.md\n' }).some((p) => p.includes('oil-dev'))).toBe(true);
    const moved = problemsOf({ 'src/shared/money.ts': null });
    expect(moved).toHaveLength(1);
    expect(moved[0]).toContain('高风险：src/shared/money.ts');
    expect(patternToRegExp('src/server/modules/wallet*.ts').test('src/server/modules/wallet-core.ts')).toBe(true);
    expect(patternToRegExp('src/server/modules/wallet*.ts').test('src/server/modules/x/wallet.ts')).toBe(false);
    expect(patternToRegExp('src/server/auth/**').test('src/server/auth/a/b.ts')).toBe(true);
    expect(patternToRegExp('scripts/*.sh').test('scripts/lib/common.sh')).toBe(false);
    expect(patternToRegExp('miniprogram/').test('miniprogram/src/app.ts')).toBe(true);
  });

  test('决定编号不撞号（第 7 项，进化线 E13）', async ({ step }) => {
    const table = (rows: string[]) => ['| 编号 | 事项 | 默认 |', '| ---- | ---- | ---- |', ...rows.map((id) => `| ${id} | 事项 | 默认 |`)].join('\n');
    const doc = (...groups: [string, string[]][]) => ['# 待确认经营事项', '', ...groups.flatMap(([title, ids]) => [`### ${title}`, '', table(ids), ''])].join('\n');

    await step('E1 那一次：新开的一组用了别的组已经用过的前缀 JX，报出来，指出两组和行号', () => {
      const text = doc(['8.0.20 那一批', ['JX1', 'JX2', 'JX3']], ['进化线', ['JX1', 'JX2']]);
      const problems = decisionPrefixProblems(text, 'docs/PENDING_DECISIONS.md', {});
      expect(problems.some((p) => p.includes('前缀 JX 撞号') && p.includes('「8.0.20 那一批」') && p.includes('「进化线」'))).toBe(true);
      expect(problems.some((p) => p.startsWith('编号 JX1 写了 2 遍'))).toBe(true);
      // 不同的前缀就放过
      expect(decisionPrefixProblems(doc(['8.0.20 那一批', ['JX1', 'JX2', 'JX3']], ['进化线', ['JH1', 'JH2']]), undefined, {})).toEqual([]);
    });
    await step('编号范围叠在一起也算撞（新组从 JX2 编起，没有一模一样的编号）；同一组里同一个编号写两遍也报', () => {
      expect(decisionPrefixProblems(doc(['甲', ['JX1', 'JX5']], ['乙', ['JX2', 'JX3']]), undefined, {})).toEqual([expect.stringContaining('前缀 JX 撞号')]);
      expect(decisionPrefixProblems(doc(['甲', ['M1', 'M2', 'M01']]), undefined, {})).toEqual([expect.stringContaining('编号 M1 写了 2 遍')]);
    });
    await step('放得过：接着编号的续篇、带后缀的子条目、表头、代码块里的样例', () => {
      const text = [
        doc(['人脸 2.0', ['FV1', 'FV9']], ['食堂刷脸', ['FV10', 'FV14']], ['改录入', ['FV15', 'FV19']]),
        doc(['复核', ['V71-a', 'V71-b', '**CX00**', 'CX01']]),
        '```',
        table(['FV1', 'FV2']),
        '```',
      ].join('\n');
      expect(decisionPrefixProblems(text, undefined, {})).toEqual([]);
      const ids = decisionIds(text);
      expect(ids.map((x) => x.key)).toEqual(['FV1', 'FV9', 'FV10', 'FV14', 'FV15', 'FV19', 'V71-a', 'V71-b', 'CX0', 'CX1']);
      expect(ids[2]?.group.title).toBe('食堂刷脸');
    });
    await step('历史基线里的前缀只核对组数与重复次数：不超过放过，再开一组或再写一遍报出来', () => {
      const baseline = { V: { groups: 2, repeat: 2, why: '原有' } };
      const old = doc(['8.0.7', ['V1', 'V2']], ['8.0.18', ['V1', 'V2']]);
      expect(decisionPrefixProblems(old, undefined, baseline)).toEqual([]);
      expect(decisionPrefixProblems(`${old}\n${doc(['新的一组', ['V1']])}`, undefined, baseline)).toEqual([
        expect.stringContaining('前缀 V 出现在 3 组里，超过历史基线 2 组'),
        expect.stringContaining('编号 V1 写了 3 遍，超过历史基线 2 遍'),
      ]);
    });
    await step('仓库里现有的 docs/PENDING_DECISIONS.md 全部通过、历史基线一条都不多给；末尾再开一组 JX 就报', () => {
      const real = readFileSync('docs/PENDING_DECISIONS.md', 'utf8');
      expect(decisionPrefixProblems(real)).toEqual([]);
      for (const [prefix, entry] of Object.entries(DECISION_PREFIX_BASELINE)) {
        expect(decisionPrefixProblems(real, undefined, { ...DECISION_PREFIX_BASELINE, [prefix]: { ...entry, groups: entry.groups - 1 } }).length, `${prefix} 的组数基线`).toBeGreaterThan(0);
        expect(decisionPrefixProblems(real, undefined, { ...DECISION_PREFIX_BASELINE, [prefix]: { ...entry, repeat: entry.repeat - 1 } }).length, `${prefix} 的重复基线`).toBeGreaterThan(0);
      }
      expect(decisionPrefixProblems(`${real}\n${doc(['进化线（重开）', ['JX1', 'JX2']])}`)).toEqual(expect.arrayContaining([expect.stringContaining('前缀 JX 撞号')]));
    });
    await step('接进整套检查：撞号的决定文档让 check:docs 不过', () => {
      const clash = doc(['8.0.20 那一批', ['JX1']], ['进化线', ['JX1']]);
      expect(problemsOf({ 'docs/PENDING_DECISIONS.md': clash })).toEqual([expect.stringContaining('docs/PENDING_DECISIONS.md 的决定编号撞号 2 处')]);
      expect(problemsOf({ 'docs/PENDING_DECISIONS.md': doc(['进化线', ['JH1']]) })).toEqual([]);
    });
  });
});
