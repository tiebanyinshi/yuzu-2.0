// 文档检查（工程治理一期，docs/GOVERNANCE.md）：CI 跑，挂了不能合。npm run check:docs
//   1. AGENTS.md 不超过体积预算：它是每个 AI 会话开工都整份读的入口，专题内容放 docs/ 里的专题文档；
//   2. Markdown 里的相对链接都指得到文件；
//   3. 源码、文档里写到的 docs 目录下的文档都存在（文档改名、删掉以后别处还引用着的）；
//   4. docs/README.md 的文档索引是最新的：每份文档都在里面、标题一致（npm run check:docs -- --fix 重新生成）；
//   5. AGENTS.md 的「快测、门禁与高风险目录（oil-dev）」小节条目齐全，高风险、禁改的每条路径都匹配得到文件；
//   6. .claude/skills/ 下的 skill 过硬条件（scripts/check-skills.mjs，docs/SKILLS.md 第 3 节）：格式对、来历清楚、第三方副本不自动触发、写到的路径与命令都在；
//   7. docs/PENDING_DECISIONS.md 的决定编号不撞号：同一个编号不写两遍，新开一组决定不用别的组已经用过的前缀（JX、JH、M……）。
// 小程序线自己的目录（miniprogram/）与品牌资料（brand/）不查。退出码：0 通过，1 有问题。

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { skillProblems, vendoredSkillDirs } from './check-skills.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');

/** AGENTS.md 的体积预算（字节）。拆之前是 88 KB；要加规则先想能不能放专题文档，入口只加一行指路 */
export const AGENTS_BUDGET_BYTES = 24 * 1024;

/** 不查的目录：小程序线自己的、品牌资料、依赖与产物 */
const SKIP_PREFIXES = ['miniprogram/', 'brand/', 'node_modules/', 'dist/'];
// 第三方 skill 的原样副本（带 SOURCE.md 的目录，docs/SKILLS.md）里的链接指向上游没收的文件，不查；项目自己的 yuzu-* skill 照查。
// 原来是手写的 8 个名字（2026-12-04 的 5 套 UI skill）；2026-12-12 起按 SOURCE.md 认，周检换掉或新收一套不用回来改这里，来历由第 6 项把关。
/** 故意写着不存在的文档名的文件（用例里造的路径） */
const REF_FIXTURES = new Set(['tests/line-scope.test.ts', 'tests/check-docs.test.ts', 'tests/check-skills.test.ts']);

export const INDEX_START = '<!-- docs-index:start（由 npm run check:docs -- --fix 生成，不要手改） -->';
export const INDEX_END = '<!-- docs-index:end -->';

/** 索引里的分组与顺序 */
export const DOC_GROUPS = [
  ['core', '现行规范（写代码前按需读，随代码更新）'],
  ['module', '模块设计与专题（设计稿与实现说明；模块改了要跟着改）'],
  ['ops', '部署、发版与环境'],
  ['mp', '小程序线（Gemini 维护）'],
  ['plan', '排期、规划、调研与路线图分卷（当时的计划与记录，不随代码更新）'],
  ['handoff', '交接说明（发版当时的快照，不随代码更新；与专题文档不一致时以专题文档为准）'],
  ['changelog', '更新记录分卷'],
  ['releases', '发版记录（每个 PR 一份，在 docs/releases/ 下按 PR 号找；这里只列说明，不逐份列）'],
];
/**
 * 现行规范这一组的文档与顺序：先是怎么协作（分工、交接、合并、审查、验证、路线与待确认），再是怎么写代码，然后是界面，最后是治理与技能。
 * 2026-12-25 补进 WORKSPACE、MERGE_FLOW、VERIFICATION、DEVELOPMENT、SKILLS、EVOLUTION：它们一直是现行的规矩，原来却排在两百多份模块设计里。
 */
const CORE_DOCS = [
  'COLLAB.md',
  'WORKSPACE.md',
  'MERGE_FLOW.md',
  'REVIEW.md',
  'VERIFICATION.md',
  'ROADMAP.md',
  'PENDING_DECISIONS.md',
  'LOCKING.md',
  'CONVENTIONS.md',
  'COMMANDS.md',
  'DEVELOPMENT.md',
  'TESTING.md',
  'DEVICES.md',
  'DESIGN.md',
  'UI_V8016.md',
  'UI_CRAFT.md',
  'IA_V8017.md',
  'GOVERNANCE.md',
  'SKILLS.md',
  'EVOLUTION.md',
];

/** 一份文档（docs/ 下的相对路径）归到哪一组 */
export function classifyDoc(rel) {
  if (rel.startsWith('changelog/')) return 'changelog';
  if (rel.startsWith('releases/')) return 'releases';
  if (rel.startsWith('HANDOFF_')) return 'handoff';
  if (/^(MINIPROGRAM|MP_|DEPLOY_GATEWAY)/.test(rel)) return 'mp';
  if (/^(DEPLOY_|RELEASE_|TRIAL_RUN|EVALUATION|DEMO_DATA)/.test(rel)) return 'ops';
  // ROADMAP_ 开头的是路线图搬出来的分卷（历史记录、迁移号登记，docs/ROADMAP.md 开头）；ROADMAP.md 自己在现行规范里
  if (/^(SCHEDULE_|ROADMAP_|ERP_FINANCE_LEGAL_PLAN|GOVERNANCE_NOTES)/.test(rel)) return 'plan';
  if (CORE_DOCS.includes(rel)) return 'core';
  return 'module';
}

/**
 * 这份文档列不列进索引。发版记录每个 PR 一份（docs/releases/pr-<PR 号>.md），只列说明那一份：逐份列的话每个带发版记录的 PR
 * 都要改 docs/README.md 的同一段，两个 PR 各加一行就冲突，冲突解完又得在新的合并结果上重跑 CI（docs/MERGE_FLOW.md 第 3.3 节）。
 * 不列进索引的文档照旧要有一级标题、链接照旧查。
 */
export function inIndex(rel) {
  return !rel.startsWith('releases/') || rel === 'releases/README.md';
}

/** 文档的标题：第一个一级标题 */
export function docTitle(markdown) {
  const m = /^# +(.+?)\s*$/m.exec(markdown);
  return m ? m[1] : null;
}

/** 生成索引（两个标记之间的那一段）：docs = [{ rel, title }] */
export function buildIndex(docs) {
  const out = [];
  for (const [key, heading] of DOC_GROUPS) {
    const list = docs.filter((d) => classifyDoc(d.rel) === key && inIndex(d.rel));
    if (!list.length) continue;
    if (key === 'core') list.sort((a, b) => CORE_DOCS.indexOf(a.rel) - CORE_DOCS.indexOf(b.rel));
    else list.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    out.push(`## ${heading}`, '');
    for (const d of list) out.push(`- [\`${d.rel}\`](${d.rel})：${d.title}`);
    out.push('');
  }
  return out.join('\n').trimEnd();
}

/** 把索引放进 docs/README.md 的两个标记之间；没有标记返回 null */
export function replaceIndex(readme, index) {
  const a = readme.indexOf(INDEX_START);
  const b = readme.indexOf(INDEX_END);
  if (a < 0 || b < 0 || b < a) return null;
  return `${readme.slice(0, a + INDEX_START.length)}\n\n${index}\n\n${readme.slice(b)}`;
}

/** 一份 Markdown 里的相对链接：[{ line, target }]（不含网址、页内锚点；代码块里的不算） */
export function relativeLinks(markdown) {
  const found = [];
  let fenced = false;
  markdown.split('\n').forEach((text, i) => {
    if (/^\s*(```|~~~)/.test(text)) fenced = !fenced;
    if (fenced) return;
    const line = text.replace(/`[^`]*`/g, (code) => ' '.repeat(code.length));
    for (const m of line.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
      const target = m[1];
      if (/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target)) continue;
      found.push({ line: i + 1, target });
    }
  });
  return found;
}

/** 链接指到的仓库内路径（相对写它的那份文件）；指到仓库外面返回 null */
export function resolveLink(fromFile, target) {
  const clean = decodeURIComponent(target.split('#')[0].split('?')[0]);
  if (!clean) return fromFile;
  const joined = clean.startsWith('/') ? posix.normalize(clean.slice(1)) : posix.normalize(posix.join(posix.dirname(fromFile), clean));
  return joined.startsWith('..') ? null : joined.replace(/\/$/, '');
}

/** 一段文字里写到的 docs 目录下的 .md 路径 */
export function docRefs(text) {
  return [...text.matchAll(/(?<![\w./-])docs\/[A-Za-z0-9_./-]+\.md\b/g)].map((m) => m[0]);
}

/** 路径模式 → 正则：结尾的 / 是整个目录，** 跨目录，* 不跨目录 */
export function patternToRegExp(pattern) {
  const body = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\/?/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*');
  return new RegExp(`^${body}${pattern.endsWith('/') ? '.*' : ''}$`);
}

/** AGENTS.md 里标题带 oil-dev 的小节：{ 快测: [...], 门禁: [...], 高风险: [...], 禁改: [...] }；没有这一节返回 null */
export function devProfile(agents) {
  const lines = agents.split('\n');
  const start = lines.findIndex((l) => /^#{2,3} .*oil-dev/.test(l));
  if (start < 0) return null;
  const level = lines[start].match(/^#+/)[0].length;
  const profile = {};
  for (let i = start + 1; i < lines.length; i++) {
    const head = /^(#+) /.exec(lines[i]);
    if (head && head[1].length <= level) break;
    const m = /^- \**([^：:*]+)\**[：:](.*)$/.exec(lines[i]);
    if (m) profile[m[1].trim()] = [...m[2].matchAll(/`([^`]+)`/g)].map((x) => x[1]);
  }
  return profile;
}

export const DECISIONS_DOC = 'docs/PENDING_DECISIONS.md';

/**
 * 决定编号撞号的历史基线（进化线 E13，2026-12-13 实测）：这几个前缀在开这项检查之前就已经跨组重号了。
 * 已写进文档、别处引用着的编号不改（改了出处就断），只许不变或变少：groups 是这个前缀最多出现在几组，repeat 是同一个编号最多写几遍。
 * 别的前缀一律按规则查；这里不再往里加新的前缀。
 */
export const DECISION_PREFIX_BASELINE = {
  V: { groups: 3, repeat: 2, why: '8.0.7 与 8.0.18 两组各列一遍 V1–V16' },
  GJ: { groups: 4, repeat: 2, why: '8.0.15 的 GJ12 与管家部 8.0.12 的 GJ12' },
  PC: { groups: 2, repeat: 2, why: '8.1.14 品牌部的 PC1–PC4 与价目表录入的 PC1–PC37' },
  SP: { groups: 2, repeat: 2, why: '员工小程序的默认表与结论表各列一遍 SP01–SP18，第三版另起 SP3-1–SP3-4' },
  MV: { groups: 2, repeat: 2, why: '采购商城 v0.2 与 8.2.12 两组各列一遍 MV1–MV12' },
};

/**
 * 读出决定表里的编号：表格行第一格是「前缀 + 数字」（JX1、SP01、V71-a、**CX00**）的算一条；
 * 一组 = 它上面最近的二到四级标题。代码块里的不算。
 */
export function decisionIds(markdown) {
  const ids = [];
  let group = { title: '（文档开头）', line: 0 };
  let fenced = false;
  markdown.split('\n').forEach((text, i) => {
    if (/^\s*(```|~~~)/.test(text)) fenced = !fenced;
    if (fenced) return;
    const heading = text.match(/^#{2,4}\s+(.+?)\s*$/);
    if (heading) {
      group = { title: heading[1], line: i + 1 };
      return;
    }
    const row = text.match(/^\|\s*\**([A-Z][A-Za-z]*)(\d+)((?:[.-][0-9A-Za-z]+)*)\**\s*\|/);
    if (row) ids.push({ prefix: row[1], num: Number(row[2]), key: `${row[1]}${Number(row[2])}${row[3]}`, raw: `${row[1]}${row[2]}${row[3]}`, line: i + 1, group });
  });
  return ids;
}

/**
 * 决定编号撞号（进化线 E13：统筹会话派 E1 时用了 8.0.20 已经占用的 JX）。返回问题清单：
 *   - 同一个编号写了两遍；
 *   - 同一个前缀出现在几组里、编号范围又叠在一起：新开的一组用了别的组的前缀（接着编号的续篇，如 FV1–FV9 之后另起一节写 FV10–FV14，不算）。
 * 基线里的前缀只核对组数与重复次数不超过基线。
 */
export function decisionPrefixProblems(markdown, file = DECISIONS_DOC, baseline = DECISION_PREFIX_BASELINE) {
  const byPrefix = new Map();
  for (const id of decisionIds(markdown)) {
    if (!byPrefix.has(id.prefix)) byPrefix.set(id.prefix, []);
    byPrefix.get(id.prefix).push(id);
  }
  const at = (g) => `${file}:${g.line}「${g.title.length > 40 ? `${g.title.slice(0, 40)}…` : g.title}」`;
  const problems = [];
  for (const [prefix, ids] of byPrefix) {
    const groups = new Map();
    for (const id of ids) {
      if (!groups.has(id.group.line)) groups.set(id.group.line, { group: id.group, ids: [] });
      groups.get(id.group.line).ids.push(id);
    }
    const counts = new Map();
    for (const id of ids) counts.set(id.key, [...(counts.get(id.key) ?? []), id]);
    const known = Object.hasOwn(baseline, prefix) ? baseline[prefix] : null;
    if (known) {
      if (groups.size > known.groups)
        problems.push(
          `前缀 ${prefix} 出现在 ${groups.size} 组里，超过历史基线 ${known.groups} 组（${known.why}）：新开的一组换一个没用过的前缀。各组：${[...groups.values()].map((g) => at(g.group)).join('、')}`,
        );
      for (const [key, same] of counts)
        if (same.length > known.repeat) problems.push(`编号 ${key} 写了 ${same.length} 遍，超过历史基线 ${known.repeat} 遍：${same.map((x) => `${file}:${x.line}`).join('、')}`);
      continue;
    }
    for (const [key, same] of counts) if (same.length > 1) problems.push(`编号 ${key} 写了 ${same.length} 遍（同一个编号只能指一条决定）：${same.map((x) => `${file}:${x.line}`).join('、')}`);
    const ranges = [...groups.values()].map((g) => ({ group: g.group, min: Math.min(...g.ids.map((x) => x.num)), max: Math.max(...g.ids.map((x) => x.num)) }));
    for (let a = 0; a < ranges.length; a++)
      for (let b = a + 1; b < ranges.length; b++) {
        const [x, y] = [ranges[a], ranges[b]];
        if (x.min <= y.max && y.min <= x.max)
          problems.push(
            `前缀 ${prefix} 撞号：${at(x.group)} 用了 ${prefix}${x.min}–${prefix}${x.max}，${at(y.group)} 又用 ${prefix}${y.min}–${prefix}${y.max}。新开一组决定先在全文搜一下前缀，换一个没用过的；确实是接着同一组往下写，编号接着上一组的最大号编`,
          );
      }
  }
  return problems;
}

function listFiles() {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out.split('\0').filter(Boolean);
}

/** 全部检查：返回问题清单（空数组 = 通过）。files 是仓库里的文件，read(path) 取内容 */
export function checkDocs(files, read) {
  const problems = [];
  // 去重：合并冲突时 git ls-files 会把没解决的文件列三遍（stage 1/2/3），索引里同一份文档就出现三次（第三次了：635069d、#117、#119）
  const present = [...new Set(files)].filter((f) => read(f) !== null);
  const fileSet = new Set(present);
  const dirSet = new Set();
  for (const f of present) for (let d = posix.dirname(f); d !== '.'; d = posix.dirname(d)) dirSet.add(d);
  const skipPrefixes = [...SKIP_PREFIXES, ...vendoredSkillDirs(present).map((d) => `.claude/skills/${d}/`)];
  const inScope = (f) => !skipPrefixes.some((p) => f.startsWith(p));
  const exists = (p) => p === '' || p === '.' || fileSet.has(p) || dirSet.has(p);

  // 1. 入口的体积
  const agents = read('AGENTS.md') ?? '';
  const size = Buffer.byteLength(agents, 'utf8');
  if (size > AGENTS_BUDGET_BYTES)
    problems.push(
      `AGENTS.md 有 ${size} 字节，超过预算 ${AGENTS_BUDGET_BYTES} 字节：它是每个会话都整份读的入口，专题内容放进 docs/ 里对应的专题文档（加锁顺序 → docs/LOCKING.md，命令 → docs/COMMANDS.md，其余约定 → docs/CONVENTIONS.md），这里只留一行指路`,
    );

  // 2. 相对链接
  const dead = [];
  for (const f of present.filter((x) => x.endsWith('.md') && inScope(x))) {
    for (const { line, target } of relativeLinks(read(f))) {
      const to = resolveLink(f, target);
      if (to === null || !exists(to)) dead.push(`${f}:${line}  ${target}`);
    }
  }
  if (dead.length) problems.push(`指不到文件的相对链接 ${dead.length} 处：\n  ${dead.join('\n  ')}`);

  // 3. 写到的 docs 目录下的文档都存在
  const missing = [];
  for (const f of present.filter((x) => /\.(md|ts|tsx|mjs|cjs|js|sh|ya?ml|sql|css|json)$/.test(x) && inScope(x) && x !== 'package-lock.json' && !REF_FIXTURES.has(x))) {
    const text = read(f);
    if (!text.includes('docs/')) continue;
    text.split('\n').forEach((lineText, i) => {
      for (const ref of docRefs(lineText)) if (!fileSet.has(ref)) missing.push(`${f}:${i + 1}  ${ref}`);
    });
  }
  if (missing.length) problems.push(`引用了不存在的文档 ${missing.length} 处（文档改名或删掉以后这里没跟着改）：\n  ${missing.join('\n  ')}`);

  // 4. 文档索引
  const docs = [];
  const untitled = [];
  for (const f of present.filter((x) => x.startsWith('docs/') && x.endsWith('.md') && x !== 'docs/README.md').sort()) {
    const title = docTitle(read(f));
    if (title) docs.push({ rel: f.slice('docs/'.length), title });
    else untitled.push(f);
  }
  if (untitled.length) problems.push(`没有一级标题的文档 ${untitled.length} 份（第一行写成「# 标题」，索引用它）：\n  ${untitled.join('\n  ')}`);
  const readme = read('docs/README.md');
  const wanted = readme === null ? null : replaceIndex(readme, buildIndex(docs));
  if (wanted === null) problems.push('docs/README.md 不在或缺了索引的两个标记（docs-index:start / docs-index:end）');
  else if (wanted !== readme) problems.push('docs/README.md 的文档索引不是最新的（有文档新加、删掉或改了标题）：跑 npm run check:docs -- --fix 重新生成');

  // 5. 开发约定小节
  const profile = devProfile(agents);
  if (!profile) problems.push('AGENTS.md 没有标题带「oil-dev」的开发约定小节（快测、门禁、高风险目录、禁改目录）');
  else {
    for (const key of ['快测', '门禁', '高风险']) if (!profile[key]?.length) problems.push(`AGENTS.md 的开发约定小节（oil-dev）缺「${key}」`);
    const unmatched = [];
    for (const key of ['高风险', '禁改']) {
      for (const pattern of profile[key] ?? []) {
        const re = patternToRegExp(pattern);
        if (!present.some((f) => re.test(f))) unmatched.push(`${key}：${pattern}`);
      }
    }
    if (unmatched.length) problems.push(`AGENTS.md 开发约定小节里匹配不到任何文件的路径 ${unmatched.length} 条（目录改名了就跟着改）：\n  ${unmatched.join('\n  ')}`);
  }

  // 6. skill 的硬条件（npm run check:skills 看全部，含软指标）
  let pkgScripts = [];
  try {
    pkgScripts = Object.keys(JSON.parse(read('package.json') ?? '{}').scripts ?? {});
  } catch {
    problems.push('package.json 读不出来（skill 里写的 npm run 命令没法核对）');
  }
  const skillIssues = skillProblems(present, read, pkgScripts);
  if (skillIssues.length) problems.push(`skill 没过硬条件 ${skillIssues.length} 处（npm run check:skills 看详情，docs/SKILLS.md 第 3 节）：\n  ${skillIssues.join('\n  ')}`);

  // 7. 决定编号不撞号
  const decisions = read(DECISIONS_DOC);
  if (decisions !== null) {
    const clashes = decisionPrefixProblems(decisions);
    if (clashes.length) problems.push(`${DECISIONS_DOC} 的决定编号撞号 ${clashes.length} 处：\n  ${clashes.join('\n  ')}`);
  }
  return { problems, docs, wantedReadme: wanted };
}

/** 还有没解决的合并冲突的文件（git ls-files -u） */
function unmergedFiles() {
  const out = execFileSync('git', ['ls-files', '-u', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return [
    ...new Set(
      out
        .split('\0')
        .filter(Boolean)
        .map((line) => line.split('\t')[1]),
    ),
  ];
}

function main() {
  const fix = process.argv.includes('--fix');
  if (fix) {
    const unmerged = unmergedFiles();
    if (unmerged.length) {
      console.error(`还有没解决的合并冲突，先解决再重新生成索引：\n  ${unmerged.join('\n  ')}`);
      process.exit(1);
    }
  }
  const files = listFiles();
  const cache = new Map();
  const read = (path) => {
    if (!cache.has(path)) {
      try {
        cache.set(path, readFileSync(resolve(ROOT, path), 'utf8'));
      } catch {
        cache.set(path, null);
      }
    }
    return cache.get(path);
  };
  let result = checkDocs(files, read);
  if (fix && result.wantedReadme !== null && result.wantedReadme !== read('docs/README.md')) {
    writeFileSync(resolve(ROOT, 'docs/README.md'), result.wantedReadme);
    cache.delete('docs/README.md');
    console.log('已重新生成 docs/README.md 的文档索引');
    result = checkDocs(files, read);
  }
  if (result.problems.length) {
    console.error(`✗ 文档检查没过：\n\n${result.problems.join('\n\n')}`);
    process.exit(1);
  }
  const size = Buffer.byteLength(read('AGENTS.md') ?? '', 'utf8');
  console.log(
    `✓ 文档检查通过：AGENTS.md ${size} 字节（预算 ${AGENTS_BUDGET_BYTES}）、相对链接与文档引用都指得到、索引里 ${result.docs.filter((d) => inIndex(d.rel)).length} 份文档（另有 ${result.docs.filter((d) => !inIndex(d.rel)).length} 份发版记录不逐份列）、开发约定小节齐全、决定编号不撞号`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
