// 可靠性清单（docs/VERIFICATION.md 第 3 节）：读这次的改动，只列命中的那几条。
// 清单本身在 scripts/reliability.config.mjs（每条：编号、要核对什么、从改动里读得出来的触发条件、来源）。
// 谁用：
//   · 开发会话：`npm run test:plan` 的输出末尾就带着；单独看 `npm run check:reliability`（不拦提交，只列出来）
//   · Codex 审查：`node scripts/reliability.mjs --base <基线> --head <SHA>`，PR 上「审查名额」评论里也列着
//   · 测试 AI 验收：`node scripts/reliability.mjs --base <上一版本标签> --head <SHA>`
// 只用 Node 自带的模块、不要依赖：审查名额的工作流（.github/workflows/review-budget.yml）不装依赖直接跑。
//
// 用法：
//   node scripts/reliability.mjs                          # 相对 origin/main 的已提交 + 没提交 + 没跟踪的
//   node scripts/reliability.mjs --base v8.3.80 --head <SHA>
//   node scripts/reliability.mjs --all                    # 整份清单
//   node scripts/reliability.mjs --json | --md
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchAny } from './plan-rules.mjs';
import { RELIABILITY } from './reliability.config.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 一条命中最多带几处位置（够找到地方就行，不把评论撑长） */
export const MAX_HITS = 3;

/**
 * 改动里新增的行：[{ n: 新文件里的行号, text }]。
 * 认三种来源：git diff（带文件头与 @@）、GitHub 接口的 patch（只有 @@ 起的内容）、没跟踪的新文件（整份内容每行前面加 +，没有 @@）。
 */
export function addedLines(patch = '') {
  const lines = patch.split('\n');
  const hasHunks = lines.some((l) => l.startsWith('@@'));
  const out = [];
  let n = hasHunks ? 0 : 1;
  let inHunk = !hasHunks;
  for (const line of lines) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      n = Number(hunk[1]);
      inHunk = true;
    } else if (!inHunk) {
      // 文件头（diff --git、index、---、+++）：不是内容
    } else if (line.startsWith('+')) {
      out.push({ n, text: line.slice(1) });
      n += 1;
    } else if (line.startsWith(' ')) n += 1;
  }
  return out;
}

/** 是不是这次新加的文件（GitHub 接口给 status；git diff 的文件头有 new file mode；没跟踪的文件整份内容每行前面加 +，没有文件头也没有 @@） */
export function isNewFile(file) {
  if (file.status) return file.status === 'added';
  const patch = file.patch ?? '';
  return Boolean(file.untracked) || /^new file mode /m.test(patch) || (patch.startsWith('+') && !/^(@@ |diff --git )/m.test(patch));
}

/** 整行都是注释（// … 、/* … 、 * … 、SQL 的 -- … 、脚本的 # …）：触发条件默认不看，免得一句说明就命中 */
export const isCommentLine = (text) => /^\s*(\/\/|\/\*|\*|--|#)/.test(text);

const isRemoved = (file) => file.status === 'removed' || /^deleted file mode /m.test(file.patch ?? '');

/** 一条清单在一个文件上命中的位置；没命中返回 null。只写了路径的条目命中时位置是 [{ path }] */
function hitsIn(item, file) {
  if (isRemoved(file)) return null;
  if (item.paths && !matchAny(file.path, item.paths)) return null;
  if (item.except && matchAny(file.path, item.except)) return null;
  if (item.newFile && !isNewFile(file)) return null;
  if (!item.added) return [{ path: file.path }];
  const hits = addedLines(file.patch)
    .filter((l) => (item.comments || !isCommentLine(l.text)) && item.added.some((re) => re.test(l.text)))
    .map((l) => ({ path: file.path, line: l.n }));
  return hits.length ? hits : null;
}

/**
 * 这次改动命中清单的哪几条：[{ item, hits: [{ path, line? }], files: 命中的文件数 }]，按清单里的先后。
 * files：[{ path, patch, status?, untracked? }]（scripts/review-tier.mjs 的 collectFiles、scripts/review-budget.mjs 的 loadPr 交回来的就是这个样子）
 */
export function matchItems(files, items = RELIABILITY) {
  const out = [];
  for (const item of items) {
    const hits = [];
    let count = 0;
    for (const file of files) {
      const found = hitsIn(item, file);
      if (!found) continue;
      count += 1;
      hits.push(...found);
    }
    if (count) out.push({ item, hits, files: count });
  }
  return out;
}

/** 「在哪」：前几处位置，多的写个数 */
export function describeHits(match) {
  const shown = match.hits.slice(0, MAX_HITS).map((h) => (h.line ? `${h.path}:${h.line}` : h.path));
  const more = match.hits.length - shown.length;
  return `${shown.join('、')}${more > 0 ? ` 等 ${match.hits.length} 处` : ''}`;
}

/** 给人读的清单（终端） */
export function renderText(matches) {
  if (!matches.length) return '可靠性清单：这次改动没有命中的条目';
  const lines = [`可靠性清单：这次改动命中 ${matches.length} 条（交 PR 前逐条核对；docs/VERIFICATION.md 第 3 节）`];
  for (const m of matches) {
    lines.push(`  ${m.item.id} ${m.item.title}　← ${describeHits(m)}`);
    lines.push(`      ${m.item.check}`);
  }
  return lines.join('\n');
}

/** PR 评论、CI 摘要里的那一段（Markdown）；没有命中的返回空串 */
export function renderMarkdown(matches) {
  if (!matches.length) return '';
  const lines = [
    `### 可靠性清单：这次改动命中 ${matches.length} 条`,
    '',
    '作者交 PR 前逐条核对，审查优先看这几条（清单与来源见 `scripts/reliability.config.mjs`，规则见 docs/VERIFICATION.md 第 3 节）：',
    '',
  ];
  for (const m of matches) lines.push(`- **${m.item.id} ${m.item.title}**（${describeHits(m)}）：${m.item.check}`);
  return lines.join('\n');
}

// ───────────────────────── 读仓库（本机） ─────────────────────────

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** 两个提交之间（给了 head），或相对 base 的分叉点、含没提交与没跟踪的（没给 head）：[{ path, patch, untracked? }] */
export function collectChanges(base, head) {
  const range = head ? `${base}...${head}` : git(['merge-base', base, 'HEAD']).trim();
  const files = git(['diff', '--name-only', range])
    .split('\n')
    .filter(Boolean)
    .map((path) => ({ path, patch: git(['diff', '-U0', range, '--', path]) }));
  if (!head) {
    for (const path of git(['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean)) {
      let text = '';
      try {
        text = readFileSync(resolve(ROOT, path), 'utf8');
      } catch {
        continue; // 目录、读不了的：不算
      }
      files.push({ path, patch: text.replace(/^/gm, '+'), untracked: true });
    }
  }
  return files;
}

function main() {
  const argv = process.argv.slice(2);
  const arg = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);
  if (argv.includes('--all')) {
    for (const item of RELIABILITY) console.log(`${item.id} ${item.title}（${item.line}）\n    核对：${item.check}\n    来源：${item.source}`);
    return;
  }
  const base = arg('--base', 'origin/main');
  const head = arg('--head', null);
  let files;
  try {
    files = collectChanges(base, head);
  } catch (e) {
    console.error(
      `✗ 比对失败（${
        String(e.stderr ?? e.message)
          .trim()
          .split('\n')[0]
      }）：先 git fetch 拿到 ${base}${head ? ` 与 ${head}` : ''}`,
    );
    process.exit(2);
  }
  const matches = matchItems(files);
  if (argv.includes('--json'))
    console.log(
      JSON.stringify(
        matches.map((m) => ({ id: m.item.id, title: m.item.title, line: m.item.line, check: m.item.check, source: m.item.source, files: m.files, hits: m.hits })),
        null,
        2,
      ),
    );
  else if (argv.includes('--md')) console.log(renderMarkdown(matches) || '可靠性清单：这次改动没有命中的条目');
  else console.log(renderText(matches));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
