// skill 体检（scripts/check-skills.mjs，docs/SKILLS.md）：硬条件认得出坏的、放得过好的；软指标报得出过期与重叠。不要数据库。
import { describe, expect, it } from 'vitest';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import * as skillsCheck from '../scripts/check-skills.mjs';

type Report = { dir: string; kind: string; autoInvoke: boolean; lines: number; warnings: string[] }[];
type History = (path: string) => { since: number | null; isNew?: boolean; changedAfter: (file: string, since: number) => number };
const { escapeRegExp, parseFrontmatter, repoPaths, npmScripts, skillNames, skillDirs, vendoredSkillDirs, similarity, skillProblems, skillReport, machineScore, SKILL_LINES_SOFT_MAX } = skillsCheck as {
  escapeRegExp: (text: string) => string;
  parseFrontmatter: (text: string) => { fields: Record<string, string>; bodyStart: number } | null;
  repoPaths: (text: string) => string[];
  npmScripts: (text: string) => string[];
  skillNames: (text: string) => string[];
  skillDirs: (files: string[]) => string[];
  vendoredSkillDirs: (files: string[]) => string[];
  similarity: (a: string, b: string) => number;
  skillProblems: (files: string[], read: (p: string) => string | null, pkgScripts: string[]) => string[];
  skillReport: (files: string[], read: (p: string) => string | null, opts?: { history?: History | null }) => Report;
  machineScore: (hardCount: number, warningCount: number) => number;
  SKILL_LINES_SOFT_MAX: number;
};

const DEMO_DESC = '柚子 yuzu 演示用的项目 skill：往独立演示库里写演示数据、核对固定预期之前用，照着它选命令与数据集。不用于门店试用库与正式库，也不用于写功能。';
const PROJECT = ['---', 'name: yuzu-demo', `description: ${DEMO_DESC}`, '---', '', '# 演示', '', '规则在 `docs/DEMO.md`，跑 `npm run check:docs`；交 PR 用 `yuzu-demo`。'].join('\n');
const VENDORED = [
  '---',
  'name: upstream',
  'description: "Upstream skill for building things that feel right: use it when asked to polish an interface or review its details."',
  'disable-model-invocation: true',
  '---',
  '',
  '# Upstream',
  '',
  'See [missing](../other/SKILL.md).',
].join('\n');

/** 一个刚好能过硬条件的小仓库 */
function repo(overrides: Record<string, string | null> = {}) {
  const base: Record<string, string> = {
    'docs/DEMO.md': '# 演示\n',
    '.claude/skills/yuzu-demo/SKILL.md': PROJECT,
    '.claude/skills/upstream/SKILL.md': VENDORED,
    '.claude/skills/upstream/SOURCE.md': '# 来源\n\n- 提交：0123456789abcdef0123456789abcdef01234567\n',
    '.claude/skills/upstream/LICENSE': 'MIT\n',
  };
  const files: Record<string, string | null> = { ...base, ...overrides };
  const list = Object.keys(files).filter((f) => files[f] !== null);
  return { list, read: (p: string) => files[p] ?? null };
}
const problemsOf = (overrides: Record<string, string | null> = {}, scripts = ['check:docs']) => {
  const r = repo(overrides);
  return skillProblems(r.list, r.read, scripts);
};

describe('skill 体检 · 解析', () => {
  it('frontmatter：顶格的键值读出来，引号去掉，缩进的子项跳过；没有 frontmatter 返回 null', () => {
    const fm = parseFrontmatter('---\nname: a\ndescription: "说 \\"好\\""\nmetadata:\n  x: 1\ndisable-model-invocation: true\n---\n正文');
    expect(fm?.fields).toEqual({ name: 'a', description: '说 "好"', metadata: '', 'disable-model-invocation': 'true' });
    expect(fm?.bodyStart).toBe(7);
    expect(parseFrontmatter('# 没有')).toBeNull();
    expect(parseFrontmatter('---\nname: a\n')).toBeNull();
  });

  it('仓库路径：反引号里、句子里的都认；网址里的、模板与通配不算；末尾的斜杠与句点去掉', () => {
    const text = [
      '规则在 `docs/REVIEW.md`（第 3 节），脚本 scripts/merge-pr.mjs，目录 `src/server/modules/mp/`。',
      '发版记录 `docs/releases/pr-<PR 号>.md`、`docs/HANDOFF_*.md`、`tests/{target}.test.ts`。',
      '链接 https://github.com/o/r/blob/main/docs/X.md 不算；句末 docs/END.md.',
    ].join('\n');
    expect(repoPaths(text)).toEqual(['docs/END.md', 'docs/REVIEW.md', 'scripts/merge-pr.mjs', 'src/server/modules/mp']);
  });

  it('拼正则时特殊字符（含反斜杠）都当普通字符', () => {
    const raw = 'a.b\\c*d(e)[f]{g}|h^i$j+k?';
    expect(new RegExp(`^${escapeRegExp(raw)}$`).test(raw)).toBe(true);
    expect(new RegExp(`^${escapeRegExp('changelog.d/')}$`).test('changelogXd/')).toBe(false);
  });

  it('npm 命令与 skill 名', () => {
    expect(npmScripts('先 `npm run lint && npm run check:gov -- --update`，再 npm run verify；`npm run check:*` 这类通配不算。')).toEqual(['check:gov', 'lint', 'verify']);
    expect(skillNames('照 `yuzu-review` 做，`yuzu-ui` 也行；yuzu-x 不带反引号不算')).toEqual(['yuzu-review', 'yuzu-ui']);
  });

  it('skill 目录与第三方副本目录从文件清单推（带 SOURCE.md 的是第三方）', () => {
    const { list } = repo();
    expect(skillDirs(list)).toEqual(['upstream', 'yuzu-demo']);
    expect(vendoredSkillDirs(list)).toEqual(['upstream']);
  });

  it('相似度：一样的是 1，毫不相干的是 0', () => {
    expect(similarity('写或改页面之前用', '写或改页面之前用')).toBe(1);
    expect(similarity('写或改页面之前用', 'database migration only')).toBe(0);
  });
});

describe('skill 体检 · 硬条件', () => {
  it('小仓库整套通过；第三方副本里指向上游没收的文件不查', () => {
    expect(problemsOf()).toEqual([]);
  });

  it('没有 SKILL.md、没有 frontmatter、name 与目录名不一样、缺 description、description 太长，都报出来', () => {
    expect(problemsOf({ '.claude/skills/yuzu-x/notes.md': '# x' })[0]).toContain('没有 SKILL.md');
    expect(problemsOf({ '.claude/skills/yuzu-demo/SKILL.md': '# 没有 frontmatter' })[0]).toContain('没有 frontmatter');
    expect(problemsOf({ '.claude/skills/yuzu-demo/SKILL.md': PROJECT.replace('name: yuzu-demo', 'name: yuzu-other') })[0]).toContain('和目录名「yuzu-demo」不一样');
    expect(problemsOf({ '.claude/skills/yuzu-demo/SKILL.md': PROJECT.replace(/description: .*/, 'description:') })[0]).toContain('缺 description');
    expect(problemsOf({ '.claude/skills/yuzu-demo/SKILL.md': PROJECT.replace(/description: .*/, `description: 不用于${'字'.repeat(1030)}`) })[0]).toContain('超过 1024');
  });

  it('来历不清的（不叫 yuzu-*、又没有 SOURCE.md）不许放进来', () => {
    const p = problemsOf({ '.claude/skills/random/SKILL.md': '---\nname: random\ndescription: something\n---\n' });
    expect(p).toHaveLength(1);
    expect(p[0]).toContain('来历不清');
  });

  it('第三方副本：缺许可文件、会自动触发，都报出来', () => {
    expect(problemsOf({ '.claude/skills/upstream/LICENSE': null })[0]).toContain('缺许可文件');
    expect(problemsOf({ '.claude/skills/upstream/LICENSE': null, '.claude/skills/upstream/LICENSE.md': 'MIT' })).toEqual([]);
    expect(problemsOf({ '.claude/skills/upstream/SKILL.md': VENDORED.replace('disable-model-invocation: true\n', '') })[0]).toContain('disable-model-invocation: true');
  });

  it('项目 skill：description 没写「不用于」、写到的路径 / npm 命令 / skill 名不存在，都报出来', () => {
    expect(problemsOf({ '.claude/skills/yuzu-demo/SKILL.md': PROJECT.replace('不用于门店试用库与正式库，也不用于写功能。', '') })[0]).toContain('不用于');
    expect(problemsOf({ 'docs/DEMO.md': null })[0]).toContain('「docs/DEMO.md」在仓库里找不到');
    expect(problemsOf({}, [])[0]).toContain('npm run check:docs');
    expect(problemsOf({ '.claude/skills/yuzu-demo/SKILL.md': `${PROJECT}\n再用 \`yuzu-gone\`。` })[0]).toContain('skill「yuzu-gone」不存在');
  });

  it('项目 skill 写的是某个 skill 目录里的相对路径（比如 scripts/search.py），在那个目录里找得到也算', () => {
    const body = `${PROJECT}\n检索用 \`scripts/search.py\`。`;
    expect(problemsOf({ '.claude/skills/yuzu-demo/SKILL.md': body })[0]).toContain('scripts/search.py');
    expect(problemsOf({ '.claude/skills/yuzu-demo/SKILL.md': body, '.claude/skills/upstream/scripts/search.py': 'print(1)' })).toEqual([]);
  });
});

describe('skill 体检 · 软指标', () => {
  const reportOf = (overrides: Record<string, string | null> = {}, history: History | null = null) => {
    const r = repo(overrides);
    return skillReport(r.list, r.read, { history });
  };
  const of = (report: Report, dir: string) => report.find((s) => s.dir === dir)!;

  it('好的小仓库没有软指标；第三方副本标「只在点名时用」', () => {
    const r = reportOf();
    expect(of(r, 'yuzu-demo')).toMatchObject({ kind: 'project', autoInvoke: true, warnings: [] });
    expect(of(r, 'upstream')).toMatchObject({ kind: 'vendored', autoInvoke: false, warnings: [] });
  });

  it('太长、description 太短、写到退役的说法，都报 ！', () => {
    const long = `${PROJECT}\n${'行\n'.repeat(SKILL_LINES_SOFT_MAX)}`;
    expect(of(reportOf({ '.claude/skills/yuzu-demo/SKILL.md': long }), 'yuzu-demo').warnings[0]).toContain(`超过 ${SKILL_LINES_SOFT_MAX}`);
    const short = PROJECT.replace(/description: .*/, 'description: 短。不用于别的。');
    expect(of(reportOf({ '.claude/skills/yuzu-demo/SKILL.md': short }), 'yuzu-demo').warnings[0]).toContain('description 只有');
    const retired = `${PROJECT}\n收到 Codex 审查意见后发 \`@codex review\`。`;
    const w = of(reportOf({ '.claude/skills/yuzu-demo/SKILL.md': retired }), 'yuzu-demo').warnings;
    expect(w.some((x) => x.includes('Codex 审查') && x.includes('第 9 行'))).toBe(true);
    expect(w.some((x) => x.includes('@codex review'))).toBe(true);
  });

  it('两个会自动触发的 skill 触发描述几乎一样：报重叠；只在点名时用的不算', () => {
    const twin = PROJECT.replace('name: yuzu-demo', 'name: yuzu-twin');
    const r = reportOf({ '.claude/skills/yuzu-twin/SKILL.md': twin });
    expect(of(r, 'yuzu-demo').warnings[0]).toContain('和「yuzu-twin」重叠');
    const vendoredTwin = VENDORED.replace(/description: .*/, `description: ${DEMO_DESC}`);
    expect(of(reportOf({ '.claude/skills/upstream/SKILL.md': vendoredTwin }), 'yuzu-demo').warnings).toEqual([]);
  });

  it('引用的写做法的文件在 skill 之后又改过：报出来与次数；一直在追加的大文件不算；浅克隆读不到时间的说明白', () => {
    const body = `${PROJECT}\n另见 \`docs/PENDING_DECISIONS.md\`、\`src/x.ts\`。`;
    const files = { '.claude/skills/yuzu-demo/SKILL.md': body, 'docs/PENDING_DECISIONS.md': '# 待定\n', 'src/x.ts': '' };
    const history: History = () => ({ since: 100, changedAfter: (file) => (file === 'docs/DEMO.md' ? 2 : 50) });
    const w = of(reportOf(files, history), 'yuzu-demo').warnings;
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('docs/DEMO.md（2 次）');
    expect(w[0]).not.toContain('PENDING_DECISIONS');
    expect(w[0]).not.toContain('src/x.ts');
    const shallow = of(
      reportOf(files, () => ({ since: null, changedAfter: () => 0 })),
      'yuzu-demo',
    ).warnings;
    expect(shallow[0]).toContain('浅克隆');
    expect(
      of(
        reportOf(files, () => ({ since: null, isNew: true, changedAfter: () => 9 })),
        'yuzu-demo',
      ).warnings,
    ).toEqual([]);
  });

  it('机器分：硬条件有一条没过就是 0；否则每条软指标扣 10，扣到 0 为止', () => {
    expect(machineScore(0, 0)).toBe(100);
    expect(machineScore(0, 3)).toBe(70);
    expect(machineScore(0, 12)).toBe(0);
    expect(machineScore(1, 0)).toBe(0);
  });

  it('第三方副本的 SOURCE.md 没记完整提交号：报 ！', () => {
    expect(of(reportOf({ '.claude/skills/upstream/SOURCE.md': '# 来源\n\n- 提交：abc123\n' }), 'upstream').warnings[0]).toContain('完整提交号');
  });
});
