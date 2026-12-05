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

/** 是否为普通 JSON 对象（排除 null 与数组） */
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** 严格递归深度相等（区分数组与对象，忽略对象键顺序） */
function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
}

/**
 * 去掉 package.json 的顶层 version，或 package-lock.json 的顶层 version 与 packages[""].version。
 * 不是普通对象或不是这两个文件时返回 null（调用方按未归一化 / 高风险处理）。
 */
export function stripPackageVersion(file, obj) {
  if (!isPlainObject(obj)) return null;
  if (file === 'package.json') {
    const { version: _version, ...rest } = obj;
    return rest;
  }
  if (file === 'package-lock.json') {
    const { version: _version, ...rest } = obj;
    if (isPlainObject(rest.packages) && isPlainObject(rest.packages[''])) {
      const { version: _rootVersion, ...rootPkg } = rest.packages[''];
      rest.packages = { ...rest.packages, '': rootPkg };
    }
    return rest;
  }
  return null;
}

const isNonEmptyString = (v) => typeof v === 'string' && v.length > 0;

/**
 * package.json / package-lock.json 是否「仅改了根版本号」（发版 npm version X.Y.Z 每次都会改的那 1–2 行）。
 * 严格 fail-closed：任一侧缺失、不是合法 JSON 对象、缺少非空字符串 version，或任何依赖/脚本/配置字段有变化，一律返回 false（照旧高风险全量）。
 */
export function isVersionOnlyPackageChange(file, baseContent, headContent) {
  if (file !== 'package.json' && file !== 'package-lock.json') return false;
  if (typeof baseContent !== 'string' || typeof headContent !== 'string') return false;
  let baseObj;
  let headObj;
  try {
    baseObj = JSON.parse(baseContent);
    headObj = JSON.parse(headContent);
  } catch {
    return false;
  }
  if (!isPlainObject(baseObj) || !isPlainObject(headObj)) return false;
  if (!isNonEmptyString(baseObj.version) || !isNonEmptyString(headObj.version)) return false;
  if (file === 'package-lock.json') {
    const baseRoot = isPlainObject(baseObj.packages) && isPlainObject(baseObj.packages['']) ? baseObj.packages[''] : null;
    const headRoot = isPlainObject(headObj.packages) && isPlainObject(headObj.packages['']) ? headObj.packages[''] : null;
    const baseHasRootVer = Boolean(baseRoot && Object.prototype.hasOwnProperty.call(baseRoot, 'version'));
    const headHasRootVer = Boolean(headRoot && Object.prototype.hasOwnProperty.call(headRoot, 'version'));
    if (baseHasRootVer !== headHasRootVer) return false;
    if (baseHasRootVer && (!isNonEmptyString(baseRoot.version) || !isNonEmptyString(headRoot.version))) return false;
  }
  const normBase = stripPackageVersion(file, baseObj);
  const normHead = stripPackageVersion(file, headObj);
  return normBase !== null && normHead !== null && deepEqual(normBase, normHead);
}

/** 这段改动（增删的行）里有没有写数据的语句 */
export function hasDataWrite(diffText) {
  const lines = diffText.split('\n').filter((l) => /^[+-](?![+-])/.test(l));
  return lines.some((l) => DATA_WRITE_PATTERNS.some((p) => p.test(l)));
}
