// 审查档位（店主 2026-12-02，docs/REVIEW.md 第 3 节）：按这次改了什么、改了多少，定 Codex 审查的轮数上限（店主 2026-12-03 起开发侧不再开子代理自审）。
// 档位看改动本身，不看是谁写的；只能往严里调（PR 加 review:deep 标签或提交信息写 [review deep]），不能往松里调。
//
//   node scripts/review-tier.mjs                       本机：相对 origin/main 的改动（交 PR 前看）
//   node scripts/review-tier.mjs --base A --head B     任意两个提交之间
//   node scripts/review-tier.mjs --json                输出 JSON（给脚本用）
//   node scripts/review-tier.mjs --ci --base HEAD^1 --head HEAD   CI 的「测试计划」job：写 GITHUB_OUTPUT 与步骤摘要（REVIEW_FORCE=deep 强制深审）
//
// 三档（每个 PR 的 Codex 审查含开 PR 时那一次，硬上限 MAX_ROUNDS = 3 轮）：
//   快审 quick     1 轮：只改文档、AI 说明、小程序包；或一般代码改得少（不超过 QUICK_LINES 行、QUICK_FILES 个文件）、没有写数据、没碰依赖
//   标准 standard  2 轮：其余
//   深审 deep      3 轮：碰到资金、账本、加锁幂等、权限登录、迁移、CI 与运维脚本、审查规则本身；或改得很多（超过 DEEP_LINES 行 / DEEP_FILES 个代码文件）

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyFile, hasDataWrite, matchGlob } from './plan-rules.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');

/** 每个 PR 的 Codex 审查硬上限（店主 2026-12-02：原来 5 轮，改成最多 3 轮） */
export const MAX_ROUNDS = 3;
export const TIERS = {
  quick: { label: '快审', rounds: 1 },
  standard: { label: '标准', rounds: 2 },
  deep: { label: '深审', rounds: 3 },
};
export const QUICK_LINES = 200;
export const QUICK_FILES = 8;
export const DEEP_LINES = 1500;
export const DEEP_FILES = 40;

/** 碰到就深审：漏掉一个缺陷的代价远高于多审一轮（与 AGENTS.md「高风险」一致，另加 CI、部署与审查规则本身） */
export const DEEP_PATHS = [
  { glob: 'src/server/migrations/**', why: '迁移' },
  { glob: 'src/server/migrate.ts', why: '迁移' },
  { glob: 'src/server/db.ts', why: '数据库连接与事务' },
  { glob: 'src/server/modules/wallet*', why: '会员钱包' },
  { glob: 'src/server/modules/ledger.ts', why: '账本' },
  { glob: 'src/server/modules/frontdesk/**', why: '前台收银' },
  { glob: 'src/server/modules/shifts.ts', why: '交班' },
  { glob: 'src/server/modules/settlement.ts', why: '日结' },
  { glob: 'src/server/auth/**', why: '登录与会话' },
  { glob: 'src/server/lib/idempotency.ts', why: '操作编号' },
  { glob: 'src/server/lib/fences.ts', why: '确认作废' },
  { glob: 'src/shared/permissions.ts', why: '权限表' },
  { glob: 'src/shared/money.ts', why: '金额' },
  { glob: 'src/shared/deduction.ts', why: '扣款规则' },
  { glob: 'src/server/ops/**', why: '运维（备份、对账、自检）' },
  { glob: 'scripts/*.sh', why: '运维脚本' },
  { glob: 'scripts/lib/**', why: '运维脚本' },
  { glob: '.github/workflows/**', why: 'CI 工作流' },
  { glob: '.github/actions/**', why: 'CI 工作流' },
  { glob: 'Dockerfile', why: '镜像' },
  { glob: 'compose*.yaml', why: '部署编排' },
  { glob: 'scripts/review-*.mjs', why: '审查规则本身' },
];

/** 不算「代码行数」的：锁文件、用时表、生成的数据字典（改得再多也不代表开发强度） */
const NOT_COUNTED = ['package-lock.json', '*/package-lock.json', 'scripts/ci/timings.json', 'scripts/governance-baseline.json'];

const matchAny = (file, globs) => globs.some((g) => matchGlob(file, g));

/** package.json 的改动有没有动依赖：增删的行里有「"包名": "^1.2.3"」这样的版本号（"version" 本身发版每次都改，不算；scripts 里的命令不算） */
export function changesDependencies(patch = '') {
  const lines = patch.split('\n').filter((l) => /^[+-](?![+-])/.test(l));
  return lines.some((l) => /^[+-]\s*"[^"]+":\s*"(?:[\^~]|[<>]=?|npm:|workspace:)?\d[^"]*",?\s*$/.test(l) && !/^[+-]\s*"version":/.test(l));
}

/**
 * 档位（纯函数，方便单测）。
 * files: [{ path, additions, deletions, patch? }]；force：'deep' 时直接深审（标签 / 提交信息）
 */
export function reviewTier(files, { force = '' } = {}) {
  const reasons = [];
  let codeLines = 0;
  let codeFiles = 0;
  const deep = [];
  const dataWrites = [];
  let deps = false;
  for (const f of files) {
    const level = classifyFile(f.path).level;
    const hit = DEEP_PATHS.find((d) => matchGlob(f.path, d.glob));
    if (hit) deep.push(`${f.path}（${hit.why}）`);
    if (f.path === 'package.json' || f.path.endsWith('/package.json')) {
      if (f.patch == null || changesDependencies(f.patch)) deps = true;
      continue;
    }
    if (level === 'docs' || level === 'mp' || level === 'staffmp' || matchAny(f.path, NOT_COUNTED)) continue;
    codeFiles += 1;
    codeLines += (f.additions ?? 0) + (f.deletions ?? 0);
    // 没拿到改动内容（GitHub 对超大文件不给 patch）：拿不准就当写了数据
    if (f.path.startsWith('src/server/') && (f.patch == null || hasDataWrite(f.patch))) dataWrites.push(f.path);
  }
  const stats = { files: files.length, codeFiles, codeLines, dataWrites: dataWrites.length, deps };

  let tier = 'standard';
  if (force === 'deep') {
    tier = 'deep';
    reasons.push('指定深审（review:deep 标签或 [review deep]）');
  } else if (deep.length) {
    tier = 'deep';
    reasons.push(`碰到要深审的：${deep.slice(0, 5).join('、')}${deep.length > 5 ? ` 等 ${deep.length} 个` : ''}`);
  } else if (codeLines > DEEP_LINES || codeFiles > DEEP_FILES) {
    tier = 'deep';
    reasons.push(`改得多：代码 ${codeLines} 行、${codeFiles} 个文件（超过 ${DEEP_LINES} 行或 ${DEEP_FILES} 个文件）`);
  } else if (codeFiles === 0 && !deps) {
    tier = 'quick';
    reasons.push('只改文档、AI 说明或小程序包');
  } else if (codeLines <= QUICK_LINES && codeFiles <= QUICK_FILES && !dataWrites.length && !deps) {
    tier = 'quick';
    reasons.push(`改得少：代码 ${codeLines} 行、${codeFiles} 个文件，没有写数据`);
  } else {
    if (dataWrites.length) reasons.push(`写数据：${dataWrites.slice(0, 3).join('、')}${dataWrites.length > 3 ? ' 等' : ''}`);
    if (deps) reasons.push('依赖变了（package.json 不只是版本号）');
    reasons.push(`代码 ${codeLines} 行、${codeFiles} 个文件`);
  }
  const rounds = Math.min(TIERS[tier].rounds, MAX_ROUNDS);
  return { tier, label: TIERS[tier].label, rounds, maxRounds: MAX_ROUNDS, reasons, stats };
}

export function describeTier(t) {
  return `审查档位：${t.label}（Codex 审查最多 ${t.rounds} 轮，含开 PR 时那一次；硬上限 ${t.maxRounds}）　${t.reasons.join('；')}`;
}

// ───────────────────────── 读仓库（本机） ─────────────────────────

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** 两个提交之间（或相对 base 的分叉点、含没提交的）改了哪些文件、各多少行、改动内容 */
export function collectFiles(base, head) {
  const range = head ? [`${base}...${head}`] : [git(['merge-base', base, 'HEAD']).trim()];
  const files = [];
  // 本机：没跟踪的新文件也算（还没 git add 的）
  if (!head)
    for (const path of git(['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean)) {
      const text = readFileSync(resolve(ROOT, path), 'utf8');
      files.push({ path, additions: text.split('\n').length, deletions: 0, patch: text.replace(/^/gm, '+') });
    }
  for (const line of git(['diff', '--numstat', ...range]).split('\n')) {
    if (!line.trim()) continue;
    const [a, d, path] = line.split('\t');
    files.push({ path, additions: a === '-' ? 0 : Number(a), deletions: d === '-' ? 0 : Number(d), patch: git(['diff', '-U0', ...range, '--', path]) });
  }
  return files;
}

function main() {
  const argv = process.argv.slice(2);
  const arg = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);
  const base = arg('--base', 'origin/main');
  const head = arg('--head', null);
  let files;
  try {
    files = collectFiles(base, head);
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
  const commits = head ? git(['log', '--format=%B', `${base}..${head}`]) : '';
  const force = process.env.REVIEW_FORCE === 'deep' || /\[review deep\]/i.test(commits) ? 'deep' : '';
  const t = reviewTier(files, { force });
  console.log(argv.includes('--json') ? JSON.stringify(t, null, 2) : describeTier(t));
  if (!argv.includes('--ci')) return;
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `review_tier=${t.tier}\nreview_rounds=${t.rounds}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### 审查档位\n\n${describeTier(t)}\n\n名额与复审见 PR 上的「审查名额」评论（docs/REVIEW.md）\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
