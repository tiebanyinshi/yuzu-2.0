// 测试计划与审查档位共用的归类规则（docs/TESTING.md 第 6 节、docs/REVIEW.md 第 3 节）：改到的文件算哪一级、改动里有没有写数据。
// 只用 Node 自带的模块、不要依赖：审查名额的工作流（.github/workflows/review-budget.yml）不装依赖直接跑。

import { DATA_WRITE_PATTERNS, DOCS_ONLY, HIGH_RISK, MP_PACKAGE, STAFFMP_PACKAGE } from './test-plan.config.mjs';

/** glob → 正则：** 跨目录，* 与 ? 不跨目录 */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += glob[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

const globCache = new Map();
export function matchGlob(file, glob) {
  if (!globCache.has(glob)) globCache.set(glob, globToRegExp(glob));
  return globCache.get(glob).test(file);
}
export const matchAny = (file, globs) => globs.some((g) => matchGlob(file, g));

/** 一个改动文件的风险：high（全量）/ docs（不跑运行时用例）/ mp、staffmp（只跑那个小程序 job）/ code（按影响挑） */
export function classifyFile(file) {
  for (const rule of HIGH_RISK) if (matchGlob(file, rule.glob) && !(rule.unless && rule.unless.test(file))) return { level: 'high', why: rule.why };
  if (matchAny(file, MP_PACKAGE)) return { level: 'mp', why: '小程序包（只跑小程序 job）' };
  if (matchAny(file, STAFFMP_PACKAGE)) return { level: 'staffmp', why: '员工小程序包（只跑员工小程序 job）' };
  if (matchAny(file, DOCS_ONLY)) return { level: 'docs', why: '文档' };
  if (/^(src|tests|e2e|e2e-canteen|scripts)\//.test(file)) return { level: 'code', why: '代码' };
  // 认不出来的（根目录的新文件等）：拿不准就全量
  return { level: 'high', why: '认不出归属（拿不准按全量）' };
}

/** 这段改动（增删的行）里有没有写数据的语句 */
export function hasDataWrite(diffText) {
  const lines = diffText.split('\n').filter((l) => /^[+-](?![+-])/.test(l));
  return lines.some((l) => DATA_WRITE_PATTERNS.some((p) => p.test(l)));
}
