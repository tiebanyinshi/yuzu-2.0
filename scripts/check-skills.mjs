#!/usr/bin/env node
// skill 体检（店主 2026-12-12：「你作为我在 yuzu 项目上的 skill 管理员……每周自我迭代一下 skill，把低质量 skill 替换掉」，docs/SKILLS.md）。
//
// 两层：
//   硬条件（✗）：不过就是坏的，npm run check:docs 第 6 项同样查（CI 跑，挂了不能合）——
//     1. .claude/skills/ 下每个目录都有 SKILL.md，开头的 frontmatter 有 name（= 目录名，小写字母、数字、连字符）与 description（不超过 1024 个字）；
//     2. 来历清楚：项目自己的叫 yuzu-*，没有 SOURCE.md；第三方原样副本有 SOURCE.md 与许可文件；两样都不是的不许放进来（docs/GOVERNANCE.md ZL5：第三方的东西先审再进）；
//     3. 第三方原样副本一律 disable-model-invocation: true：只在点名或经 yuzu-* skill 指过去时读，不自己抢着触发（它们的规矩和项目冲突的地方见 docs/UI_CRAFT.md）；
//     4. 项目 skill 的 description 写了「不用于」（什么时候别用它，防误触发）；
//     5. 项目 skill 里写到的仓库路径、`npm run` 命令、`yuzu-*` skill 名都指得到。
//   软指标（！，只报告、不拦）：周检会话据此打分、挑低质量的改写或替换——体积、过期的说法、引用的文件在 skill 之后又改过几次、
//     与别的会自动触发的 skill 触发描述重叠。
//
// 用法：npm run check:skills [-- --json | --markdown]
// 退出码：0 硬条件都过；1 有 ✗。软指标不影响退出码。

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');
export const SKILLS_DIR = '.claude/skills/';
/** 项目自己的 skill 名字的前缀 */
export const PROJECT_PREFIX = 'yuzu-';
/** description 的上限（Agent Skills 规范：1024 个字符） */
export const DESCRIPTION_MAX = 1024;
/** SKILL.md 超过这么多行算偏长（Anthropic 的 skill 写法建议：正文 500 行以内，细节拆到同目录的参考文件） */
export const SKILL_LINES_SOFT_MAX = 500;
/** 许可文件认这几个名字 */
const LICENSE_NAMES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt'];
/** 算「引用的文件后来改过」时不看的：一直在往里追加别的事、改动次数说明不了 skill 过期 */
const ALWAYS_GROWING = new Set(['docs/PENDING_DECISIONS.md', 'docs/ROADMAP.md', 'docs/README.md', 'CHANGELOG.md']);
/** 只有写做法的文件改了才可能让 skill 的步骤过期；src/、tests/ 下写到的多半是举例 */
const HOWTO_ROOTS = ['docs/', 'scripts/', '.github/', '.claude/', 'AGENTS.md'];
/** 仓库路径认这几个开头（项目 skill 里写到的） */
const PATH_ROOTS = ['docs/', 'scripts/', 'tests/', 'src/', 'e2e/', '.github/', '.claude/', 'changelog.d/'];

/**
 * 已经退役或暂停的说法（AGENTS.md「Review guidelines」第一条：2026-12-10 起 Codex、Antigravity 退役、审查暂停）。
 * 项目 skill 里出现了只报 ！：可能是在说「不再这么做」，周检会话逐条看上下文，过期了就改。
 */
export const RETIRED_TERMS = [
  { re: /Codex 审查/g, why: 'Codex 2026-12-10 退役、审查暂停（AGENTS.md「Review guidelines」）' },
  { re: /@codex review/g, why: '同上：不再发' },
  { re: /@agy review/g, why: 'Antigravity 2026-12-10 退役' },
  { re: /Antigravity/g, why: 'Antigravity 2026-12-10 退役' },
];

const MARK = { ok: '✓', fail: '✗', warn: '！' };

// ───────────────────────── 解析 ─────────────────────────

/**
 * SKILL.md 开头的 frontmatter：只读顶格的「键: 值」（缩进的子项跳过），值两头的引号去掉。
 * 返回 { fields, bodyStart }；没有 frontmatter 返回 null。
 */
export function parseFrontmatter(text) {
  const lines = String(text ?? '').split('\n');
  if (lines[0]?.trim() !== '---') return null;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end < 0) return null;
  const fields = {};
  for (const line of lines.slice(1, end)) {
    const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
      if (m[2].trim().startsWith('"')) value = value.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    fields[m[1]] = value;
  }
  return { fields, bodyStart: end + 1 };
}

/** 正则里的特殊字符都转义（含反斜杠），拼进 RegExp 时当普通字符 */
export function escapeRegExp(text) {
  return String(text).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

/** 文字里写到的仓库路径（docs、scripts 等目录下的文件或目录）。后面紧跟 < * { $ 的是模板或通配（`docs/HANDOFF_*.md`），不算 */
export function repoPaths(text) {
  const out = new Set();
  const re = new RegExp(`(?<![\\w./-])((?:${PATH_ROOTS.map(escapeRegExp).join('|')})[\\w./-]*)`, 'g');
  for (const m of String(text).matchAll(re)) {
    const next = text[m.index + m[0].length];
    if (next && /[<*{$]/.test(next)) continue;
    let p = m[1].replace(/\.+$/, '');
    if (p.endsWith('/')) p = p.slice(0, -1);
    if (!p || PATH_ROOTS.some((r) => r.replace(/\/$/, '') === p)) continue;
    out.add(p);
  }
  return [...out].sort();
}

/** 文字里写到的 `npm run <名字>` */
export function npmScripts(text) {
  const out = new Set();
  for (const m of String(text).matchAll(/\bnpm run ([\w:.-]+)/g)) {
    const next = text[m.index + m[0].length];
    if (next && /[<*{$]/.test(next)) continue; // `npm run check:*` 这类通配不算
    out.add(m[1].replace(/[.:]+$/, ''));
  }
  return [...out].sort();
}

/** 文字里用反引号写到的 yuzu-* skill 名 */
export function skillNames(text) {
  return [...new Set([...String(text).matchAll(/`(yuzu-[a-z0-9-]+)`/g)].map((m) => m[1]))].sort();
}

/** .claude/skills/ 下的 skill 目录名（从文件清单推） */
export function skillDirs(files) {
  const dirs = new Set();
  for (const f of files) {
    if (!f.startsWith(SKILLS_DIR)) continue;
    const name = f.slice(SKILLS_DIR.length).split('/')[0];
    if (name && f.length > SKILLS_DIR.length + name.length) dirs.add(name);
  }
  return [...dirs].sort();
}

/** 第三方原样副本的目录（有 SOURCE.md 的），给 check-docs 跳过它们里面指向上游没收的文件的链接 */
export function vendoredSkillDirs(files) {
  return skillDirs(files).filter((d) => files.includes(`${SKILLS_DIR}${d}/SOURCE.md`));
}

/** 两段文字的相似度：字的二元组（中文按字、英文按词）的 Jaccard */
export function similarity(a, b) {
  const grams = (s) => {
    const tokens =
      String(s)
        .toLowerCase()
        .match(/[a-z0-9]+|[一-鿿]/g) ?? [];
    const set = new Set();
    for (let i = 0; i + 1 < tokens.length; i++) set.add(`${tokens[i]} ${tokens[i + 1]}`);
    return set;
  };
  const A = grams(a);
  const B = grams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const g of A) if (B.has(g)) inter++;
  return inter / (A.size + B.size - inter);
}

// ───────────────────────── 读一个 skill ─────────────────────────

/** 读出一个 skill 的基本情况。files = 仓库文件清单，read(path) 取内容（不在返回 null） */
export function describeSkill(dir, files, read) {
  const base = `${SKILLS_DIR}${dir}/`;
  const own = files.filter((f) => f.startsWith(base));
  const text = read(`${base}SKILL.md`);
  const fm = text === null ? null : parseFrontmatter(text);
  const fields = fm?.fields ?? {};
  const vendored = own.includes(`${base}SOURCE.md`);
  return {
    dir,
    path: `${base}SKILL.md`,
    text,
    fields,
    hasFrontmatter: fm !== null,
    kind: dir.startsWith(PROJECT_PREFIX) && !vendored ? 'project' : vendored ? 'vendored' : 'unknown',
    vendored,
    hasLicense: LICENSE_NAMES.some((n) => own.includes(`${base}${n}`)),
    autoInvoke: String(fields['disable-model-invocation'] ?? '').toLowerCase() !== 'true',
    lines: text === null ? 0 : text.split('\n').length,
    files: own.length,
  };
}

// ───────────────────────── 硬条件 ─────────────────────────

/**
 * 硬条件：返回问题清单（空 = 通过），每条一行。files = 仓库文件清单，read(path) 取内容，pkgScripts = package.json 的 scripts 名字。
 * check-docs 第 6 项直接调它。
 */
export function skillProblems(files, read, pkgScripts) {
  const present = [...new Set(files)];
  const fileSet = new Set(present);
  const dirSet = new Set();
  for (const f of present) for (let d = posix.dirname(f); d !== '.'; d = posix.dirname(d)) dirSet.add(d);
  const exists = (p) => fileSet.has(p) || dirSet.has(p);
  const dirs = skillDirs(present);
  const problems = [];
  for (const dir of dirs) {
    const s = describeSkill(dir, present, read);
    const where = s.path;
    if (s.text === null) {
      problems.push(`${SKILLS_DIR}${dir}/ 没有 SKILL.md`);
      continue;
    }
    if (!s.hasFrontmatter) {
      problems.push(`${where}：开头没有 frontmatter（--- 包起来的 name、description）`);
      continue;
    }
    const { name, description } = s.fields;
    if (!name) problems.push(`${where}：frontmatter 缺 name`);
    else if (name !== dir) problems.push(`${where}：name「${name}」和目录名「${dir}」不一样（点名、引用都按目录名找）`);
    else if (!/^[a-z0-9-]{1,64}$/.test(name)) problems.push(`${where}：name 只能是小写字母、数字、连字符，64 个字以内`);
    if (!description) problems.push(`${where}：frontmatter 缺 description（模型靠它判断什么时候用）`);
    else if ([...description].length > DESCRIPTION_MAX) problems.push(`${where}：description 有 ${[...description].length} 个字，超过 ${DESCRIPTION_MAX}`);
    if (s.kind === 'unknown') {
      problems.push(`${where}：来历不清——项目自己的 skill 名字以「${PROJECT_PREFIX}」开头；第三方的要带 SOURCE.md（仓库、提交、许可、收了什么）与许可文件，先审再放（docs/SKILLS.md 第 5 节）`);
      continue;
    }
    if (s.kind === 'vendored') {
      if (!s.hasLicense) problems.push(`${where}：第三方副本缺许可文件（${LICENSE_NAMES.join(' / ')}）`);
      if (s.autoInvoke) problems.push(`${where}：第三方副本要加 disable-model-invocation: true（只在点名或经 yuzu-* skill 指过去时读，docs/SKILLS.md 第 3 节）`);
      continue;
    }
    // 项目 skill
    if (description && !description.includes('不用于')) problems.push(`${where}：description 没写「不用于……」（什么时候别用它，防误触发）`);
    const body = s.text;
    for (const p of repoPaths(body)) {
      if (exists(p)) continue;
      // 写的是某个 skill 目录里的相对路径（比如 ui-ux-pro-max 的 scripts/search.py）也算
      if (dirs.some((d) => exists(`${SKILLS_DIR}${d}/${p}`))) continue;
      problems.push(`${where}：写到的「${p}」在仓库里找不到（改名或删掉以后没跟着改）`);
    }
    for (const n of npmScripts(body)) if (!pkgScripts.includes(n)) problems.push(`${where}：写到的「npm run ${n}」在 package.json 里没有`);
    for (const n of skillNames(body)) if (!dirs.includes(n)) problems.push(`${where}：写到的 skill「${n}」不存在`);
  }
  return problems;
}

// ───────────────────────── 软指标 ─────────────────────────

/**
 * 软指标：每个 skill 一份 { dir, kind, autoInvoke, lines, warnings: [文字] }。
 * history(path) 返回 { since: 这个 skill 上次修改的提交时间（秒）或 null（浅克隆截断，没法算）, isNew: 还没提交过, changedAfter(file, since) => 次数 }；不给就不算「过期」这一项。
 */
export function skillReport(files, read, { history = null } = {}) {
  const present = [...new Set(files)];
  const dirs = skillDirs(present);
  const skills = dirs.map((d) => describeSkill(d, present, read));
  const auto = skills.filter((s) => s.autoInvoke && s.fields.description);
  return skills.map((s) => {
    const warnings = [];
    if (s.lines > SKILL_LINES_SOFT_MAX) warnings.push(`SKILL.md ${s.lines} 行，超过 ${SKILL_LINES_SOFT_MAX}：细节拆到同目录的参考文件，正文只留步骤`);
    const desc = s.fields.description ?? '';
    if (desc && [...desc].length < 60) warnings.push(`description 只有 ${[...desc].length} 个字：写清什么时候用、什么时候别用`);
    if (s.autoInvoke) {
      for (const o of auto) {
        if (o.dir === s.dir) continue;
        const sim = similarity(desc, o.fields.description);
        if (sim >= 0.18) warnings.push(`触发描述和「${o.dir}」重叠（相似度 ${sim.toFixed(2)}）：两个都会自动触发时模型可能挑错`);
      }
    }
    if (s.kind === 'project' && s.text) {
      for (const { re, why } of RETIRED_TERMS) {
        const lines = [];
        s.text.split('\n').forEach((l, i) => {
          if (l.match(re)) lines.push(i + 1);
        });
        if (lines.length) warnings.push(`写到「${re.source.replace(/\\/g, '')}」（第 ${lines.join('、')} 行）：${why}；看上下文是不是还在照旧流程做`);
      }
      if (history) {
        const h = history(s.path);
        if (h.isNew) {
          // 还没提交过的新 skill：没有「之后又改过」可言
        } else if (h.since === null) warnings.push('上次修改的时间读不到（浅克隆）：git fetch --shallow-since="60 days ago" origin main 后再算「引用的文件后来改过」');
        else {
          const refs = repoPaths(s.text).filter((p) => present.includes(p) && HOWTO_ROOTS.some((r) => p.startsWith(r)) && !ALWAYS_GROWING.has(p));
          const changed = refs.map((p) => ({ p, n: h.changedAfter(p, h.since) })).filter((x) => x.n > 0);
          if (changed.length) warnings.push(`引用的文件在这份 skill 上次修改后又改过：${changed.map((x) => `${x.p}（${x.n} 次）`).join('、')}——核对步骤还对不对`);
        }
      }
    }
    if (s.kind === 'vendored' && s.text !== null) {
      const src = read(`${SKILLS_DIR}${s.dir}/SOURCE.md`) ?? '';
      if (!/[0-9a-f]{40}/.test(src)) warnings.push('SOURCE.md 没记上游的完整提交号：以后对不了版本');
    }
    return { dir: s.dir, kind: s.kind, autoInvoke: s.autoInvoke, lines: s.lines, warnings };
  });
}

/**
 * 机器分（docs/SKILLS.md 第 4 节）：硬条件有一条没过就是 0；否则 100 起，每条软指标扣 10，扣到 0 为止。
 * 只是周检挑「低质量候选」的起点：低于 70 的一定看，最后判不判低质量还要过第 4 节的四道判断题。
 */
export function machineScore(hardCount, warningCount) {
  if (hardCount > 0) return 0;
  return Math.max(0, 100 - 10 * warningCount);
}

// ───────────────────────── 命令行 ─────────────────────────

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
}

function listFiles() {
  return git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean);
}

/** 读 git 历史：skill 上次修改的提交时间；那个提交是浅克隆的边界（历史截断）时返回 null */
function gitHistory() {
  let shallow = new Set();
  try {
    const shallowFile = git(['rev-parse', '--git-path', 'shallow']);
    const abs = resolve(ROOT, shallowFile);
    if (existsSync(abs)) shallow = new Set(readFileSync(abs, 'utf8').split('\n').filter(Boolean));
  } catch {
    // 读不到就当不是浅克隆
  }
  return (path) => {
    const [sha, ts] = (git(['log', '-1', '--format=%H %ct', '--', path]) || ' ').split(' ');
    const since = !sha || shallow.has(sha) ? null : Number(ts);
    return { since, isNew: !sha, changedAfter: (file, t) => Number(git(['rev-list', '--count', `--since=${t + 1}`, 'HEAD', '--', file]) || 0) };
  };
}

function main() {
  const asJson = process.argv.includes('--json');
  const asMarkdown = process.argv.includes('--markdown');
  const files = listFiles();
  const cache = new Map();
  const read = (p) => {
    if (!cache.has(p)) {
      try {
        cache.set(p, readFileSync(resolve(ROOT, p), 'utf8'));
      } catch {
        cache.set(p, null);
      }
    }
    return cache.get(p);
  };
  const pkgScripts = Object.keys(JSON.parse(read('package.json') ?? '{}').scripts ?? {});
  const problems = skillProblems(files, read, pkgScripts);
  const report = skillReport(files, read, { history: gitHistory() }).map((s) => {
    const hard = problems.filter((p) => p.startsWith(`${SKILLS_DIR}${s.dir}/`));
    return { ...s, hard, score: machineScore(hard.length, s.warnings.length) };
  });
  const kindName = (k) => (k === 'project' ? '项目' : k === 'vendored' ? '原样副本' : '来历不清');
  if (asJson) {
    console.log(JSON.stringify({ problems, skills: report }, null, 2));
  } else if (asMarkdown) {
    const out = ['| skill | 类别 | 自动触发 | 行数 | 机器分 | 硬条件 | 软指标 |', '| --- | --- | --- | --- | --- | --- | --- |'];
    for (const s of report) {
      out.push(
        `| \`${s.dir}\` | ${kindName(s.kind)} | ${s.autoInvoke ? '是' : '否'} | ${s.lines} | ${s.score} | ${s.hard.length ? `${MARK.fail} ${s.hard.length}` : MARK.ok} | ${s.warnings.length ? s.warnings.map((w) => `${MARK.warn} ${w}`).join('<br>') : MARK.ok} |`,
      );
    }
    if (problems.length) out.push('', '硬条件没过：', ...problems.map((p) => `- ${MARK.fail} ${p}`));
    console.log(out.join('\n'));
  } else {
    for (const s of report) {
      console.log(
        `${s.hard.length ? MARK.fail : s.warnings.length ? MARK.warn : MARK.ok} ${s.dir}（${kindName(s.kind)}，${s.autoInvoke ? '自动触发' : '只在点名时用'}，${s.lines} 行，机器分 ${s.score}）`,
      );
      for (const p of s.hard) console.log(`    ${MARK.fail} ${p.slice(p.indexOf('：') + 1)}`);
      for (const w of s.warnings) console.log(`    ${MARK.warn} ${w}`);
    }
    const loose = problems.filter((p) => !report.some((s) => p.startsWith(`${SKILLS_DIR}${s.dir}/`)));
    for (const p of loose) console.log(`${MARK.fail} ${p}`);
    console.log(problems.length ? `\n${MARK.fail} 硬条件没过 ${problems.length} 条（npm run check:docs 同样会拦）` : `\n${MARK.ok} 硬条件都过；！是周检会话要看的软指标（docs/SKILLS.md 第 4 节）`);
  }
  if (problems.length) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
