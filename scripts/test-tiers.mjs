// 测试分三档（工程治理三期，docs/TESTING.md 第 4 节）：
//   npm run test:unit    秒级：不要数据库的用例（看导入关系自动认，不用改文件名）。写代码途中随时跑。
//   npm run test:quick   快测：秒级那一档 + 测试计划挑出的集成测试（scripts/test-plan.mjs：按导入关系、模块名与风险挑，
//                        和 CI 的 PR 一样；改到高风险的文件就是全量）。写完一块跑一次。
//   npm run test:quick -- --all   本机复现全量，按单元和集成分档各跑一次。
//   npm test             门禁：全量，交 PR 前与 CI 跑。
// 加 --list 只列出会跑哪些文件、不跑。

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');

/** 引了这些文件之一，就算要数据库 */
const DB_MARKERS = new Set(['tests/helpers.ts', 'tests/test-db.ts', 'src/server/db.ts']);
/** 直接引了这些包之一，也算 */
const DB_PACKAGES = new Set(['postgres']);

/** 一个导入写法指到仓库里的哪个文件（第三方包返回 null） */
export function resolveImport(fromFile, specifier, exists) {
  let base = null;
  if (specifier.startsWith('.')) base = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
  else if (specifier.startsWith('@shared/')) base = `src/shared/${specifier.slice('@shared/'.length)}`;
  else if (specifier.startsWith('@client/')) base = `src/client/${specifier.slice('@client/'.length)}`;
  if (base === null) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}/index.ts`, `${base}/index.tsx`]) if (exists(candidate)) return candidate;
  return null;
}

/** 解析过的文件记一下：同一份源码一次计划里会被问很多遍（每个用例文件都顺着导入关系走一遍），只解析一次（原来测试计划一半的时间花在重复解析上） */
const importsCache = new Map();

/** 一份源码运行时会引到的模块（只引类型的不算：import type、全是 type 的花括号；动态 import() 算） */
export function runtimeImports(fileName, code) {
  const cached = importsCache.get(fileName);
  if (cached && cached.code === code) return cached.found;
  const found = parseRuntimeImports(fileName, code);
  importsCache.set(fileName, { code, found });
  return found;
}

function parseRuntimeImports(fileName, code) {
  const src = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, false, fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = [];
  for (const st of src.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const clause = st.importClause;
      const named = clause?.namedBindings;
      const typeOnly = clause?.isTypeOnly || (clause && !clause.name && named && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every((e) => e.isTypeOnly));
      if (!typeOnly) found.push(st.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) && !st.isTypeOnly) found.push(st.moduleSpecifier.text);
  }
  // 动态 import('…')：走一遍语法树找（字符串里写着 import( 的不算）
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) found.push(node.arguments[0].text);
    ts.forEachChild(node, visit);
  };
  visit(src);
  return found;
}

/** 一个用例文件要不要数据库：顺着导入关系找，碰到数据库连接、用例的公共准备（建库、迁移）就算要 */
export function needsDatabase(testFile, read, exists) {
  const seen = new Set();
  const stack = [testFile];
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (DB_MARKERS.has(file)) return true;
    const code = read(file);
    if (code === null) continue;
    for (const specifier of runtimeImports(file, code)) {
      if (DB_PACKAGES.has(specifier)) return true;
      const target = resolveImport(file, specifier, exists);
      if (target && /\.(ts|tsx|mjs)$/.test(target)) stack.push(target);
    }
  }
  return false;
}

/** 用例文件名和关键词沾不沾边：整个词或它的单数形式出现在文件名里（wallet 对上 wallet-limits，coupons 对上 mp-claim-coupon） */
export function matchesKeyword(testFile, keyword) {
  const name = posix
    .basename(testFile)
    .replace(/\.test\.ts$/, '')
    .toLowerCase();
  const stems = new Set([keyword, keyword.replace(/s$/, ''), keyword.replace(/ies$/, 'y')]);
  return [...stems].some((s) => s.length >= 3 && name.includes(s));
}

function localUnit() {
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
  const exists = (path) => existsSync(resolve(ROOT, path)) && read(path) !== null;
  // tests/ 下所有的用例文件（含子目录），与 vitest.config.ts 的 include 一致
  const tests = readdirSync(resolve(ROOT, 'tests'), { recursive: true })
    .map((f) => `tests/${String(f).split('\\').join('/')}`)
    .filter((f) => f.endsWith('.test.ts'))
    .sort();
  const unitTests = tests.filter((t) => !needsDatabase(t, read, exists));
  return { tests, unitTests };
}

// Vitest 没有文件参数时会跑全部测试。分开传明确的两份清单，空清单绝不启动。
export function quickFiles({ tests, unitTests }, { integration }) {
  const selected = new Set([...unitTests, ...integration.files]);
  if (selected.size !== unitTests.length + integration.files.length || (integration.all && (selected.size !== tests.length || tests.some((f) => !selected.has(f))))) {
    throw new Error('测试清单缺失或重复，请检查分档');
  }
  return { unit: unitTests, related: integration.files };
}

function run(files, options = []) {
  if (!files.length) return;
  const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...options, ...files], { cwd: ROOT, stdio: 'inherit' });
  if (result.status !== 0) {
    if (result.error) console.error('Vitest 启动失败', result.error.code);
    process.exit(result.status ?? 1);
  }
}

// 干净主线、离线恢复、版本号单改都能跑完整两档，不读取分支差异。
export function fullFiles(repo) {
  if (!repo.tests.length) throw new Error('没有找到测试文件');
  const unit = new Set(repo.unitTests);
  return quickFiles(repo, { integration: { all: true, files: repo.tests.filter((file) => !unit.has(file)) } });
}

export async function allTests(args, isolated = true) {
  if (args.length && (args.length !== 1 || args[0] !== '--list')) throw new Error('全量只支持 --all 或 --all --list');
  const { unit, related } = fullFiles(localUnit());
  console.log('本机全量 · 单元 ' + unit.length + ' 文件 · 集成 ' + related.length + ' 文件 · 不含浏览器验收');
  if (args.length) {
    for (const f of unit) console.log('单元 ' + f);
    for (const f of related) console.log('集成 ' + f);
    return;
  }
  return runSelected(unit, related, isolated);
}

export async function changedTests(args) {
  const selectedBase = args.find((arg) => arg.startsWith('--base='));
  const base = selectedBase?.slice(7) ?? 'origin/main';
  const list = args.includes('--list');
  if (!base || base.startsWith('-') || /\s/.test(base) || base.includes('\0') || args.length !== Number(list) + Number(selectedBase !== undefined))
    throw new Error('选测只支持 --list 和 --base=<Git 基线>');
  const { localFocus } = await import('./test-plan.mjs');
  const chosen = localFocus(base);
  const unit = chosen.filter((row) => !row.db).map((row) => row.file);
  const related = chosen.filter((row) => row.db).map((row) => row.file);
  console.log('本机开发选测 · 单元 ' + unit.length + ' 文件 · 集成 ' + related.length + ' 文件 · 未覆盖浏览器和正式门禁');
  for (const { file, reason, db } of chosen) console.log('  ' + (db ? '集成' : '单元') + '  ' + file + '  ← ' + reason);
  if (!chosen.length) {
    const message = '未匹配测试，未执行。可指定测试文件或运行 npm run test:quick -- --isolated。';
    if (list) return console.log(message);
    throw new Error(message);
  }
  if (list) return;
  return runSelected(unit, related, true);
}

async function main() {
  const [tier, ...rest] = process.argv.slice(2);
  const listOnly = rest.includes('--list');
  if (tier !== 'unit' && tier !== 'quick') {
    console.error('用法：node scripts/test-tiers.mjs unit|quick [--list] [--all] [--isolated]');
    process.exit(2);
  }
  const isolated = rest.includes('--isolated');
  const all = rest.includes('--all');
  if (rest.some((k) => k !== '--list' && k !== '--isolated' && k !== '--all') || ((isolated || all) && tier !== 'quick')) throw new Error('只支持 --list，quick 另支持 --all 和 --isolated');
  if (all) return allTests(listOnly ? ['--list'] : [], isolated);
  if (tier === 'unit') {
    const { tests, unitTests } = localUnit();
    console.log(`秒级这一档：${unitTests.length} 个文件不要数据库（一共 ${tests.length} 个用例文件）`);
    if (listOnly) return console.log(unitTests.join('\n'));
    return run(unitTests, ['-c', 'vitest.unit.config.ts']);
  }

  // 快测与 CI 共用一次收集结果。即使全量也只再跑需要数据库的那一份。
  const { collectRepo, makePlan, describePlan } = await import('./test-plan.mjs');
  const repo = await collectRepo({ base: 'origin/main', head: null });
  const plan = makePlan(repo);
  const { unit, related } = quickFiles(repo, plan);
  console.log(describePlan(plan));
  if (!listOnly) return runSelected(unit, related, isolated);
}

async function runSelected(unit, related, isolated) {
  run(unit, ['-c', 'vitest.unit.config.ts']);
  if (!related.length) return;
  if (isolated) return (await import('./workspace/lab.mjs')).lab(related);
  if (!process.env.TEST_DATABASE_URL) throw new Error('挑出的集成测试要数据库。加 --isolated 启动一次性 PostgreSQL 或设置 TEST_DATABASE_URL 指向独立测试库（会清空该库）');
  run(related);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((e) => {
    console.error(e?.cmd ? '外部命令失败，请检查 Git 或 Docker' : e.message);
    process.exitCode = 1;
  });
