// 测试体检（店主 2026-12-02，docs/REVIEW.md 第 8 节）：用例在变多变慢的地方、该评一次的重点观察、可以合并或删掉的候选。
// 只读、不要数据库、秒级；只报告不拦（CI 静态检查 job 把报告写进摘要）。
//
//   npm run test:health            看报告
//   npm run test:health -- --json  输出 JSON（给脚本用）
//
// 看什么：
//   1. 三档（秒级 / 集成 / 浏览器）各多少个文件、上次全量多少秒（scripts/ci/timings.json）；最慢的文件。
//   2. 用时表里有、仓库里已经没有的文件（用时表该更新了）；仓库里有、用时表里没有的（新用例，分组时按中位数估）。
//      秒级这一档（不要数据库，scripts/test-tiers.mjs）不进 CI 的集成分组、本来就不记用时，不算「没有用时记录」（8.3.40，测试会话提议）。
//   3. 「重点观察」标记：`// 重点观察：<要拦住什么>；到期 YYYY-MM-DD；来源 PR #号`，列出到期的，等人评一次是转长期还是删掉。
//   4. 以版本号命名的用例（xxx-v8117、xxx-808、upgrade-…）：多半是某一版修缺陷时加的，是合并或删掉的头号候选。

import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTimings } from './ci/shards.mjs';
import { needsDatabase } from './test-tiers.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');

export const FOCUS = /重点观察[:：]\s*([^；;\n]*)[；;]\s*到期\s*(\d{4}-\d{2}-\d{2})(?:[；;]\s*来源\s*([^\n]*))?/;
export const VERSIONED = /(-v?\d{3,4}[a-z]?|-v0\d+|^upgrade-[^/]*)\.(test|spec)\.ts$/;
const TOP = 10;

/** 一个用例文件里的重点观察标记（只看前 20 行） */
export function focusMarker(text) {
  const head = text.split('\n').slice(0, 20).join('\n');
  const m = FOCUS.exec(head);
  return m ? { what: m[1].trim(), due: m[2], source: (m[3] ?? '').trim() } : null;
}

/**
 * playwright.config.ts 默认不收、要设开关才跑的浏览器用例（演示数据 job 的场景块核对、要开小程序端口的原路退回）：
 * 认 testIgnore 里 `**\/${常量}` 引用的、值是「xxx.spec.ts」的常量。这几个不进平时的浏览器验收，也就不会有用时记录
 */
export function optInSpecs(configText) {
  const names = {};
  for (const m of configText.matchAll(/const (\w+) = '([\w.-]+\.spec\.ts)'/g)) names[m[1]] = m[2];
  const ignore = /const testIgnore = (.*)/.exec(configText)?.[1] ?? '';
  return [...ignore.matchAll(/\*\*\/\$\{(\w+)\}/g)]
    .map((m) => names[m[1]])
    .filter(Boolean)
    .map((f) => `e2e/${f}`);
}

/**
 * 体检（纯函数，方便单测）。
 * files: { tests: string[], specs: string[], unit?: string[], optIn?: string[] }（unit：tests 里不要数据库的秒级用例；optIn：要设开关才跑的浏览器用例，不算没有用时记录）；timings: { vitest, e2e }（e2e 的键是「尺寸|文件」）；markers: { [file]: { what, due, source } }；today：YYYY-MM-DD
 */
export function healthReport({ tests, specs, unit = [], optIn = [], timings, markers = {}, today }) {
  const e2eByFile = {};
  for (const [k, s] of Object.entries(timings.e2e)) {
    const file = k.split('|')[1] ?? k;
    e2eByFile[file] = (e2eByFile[file] ?? 0) + s;
  }
  const sum = (o) => Math.round(Object.values(o).reduce((a, b) => a + b, 0));
  const top = (o) =>
    Object.entries(o)
      .sort((a, b) => b[1] - a[1])
      .slice(0, TOP)
      .map(([file, seconds]) => ({ file, seconds: Math.round(seconds) }));
  const base = (f) => f.split('/').pop();
  const testSet = new Set(tests);
  const specSet = new Set(specs);
  const unitSet = new Set(unit);
  const optInSet = new Set(optIn);
  const versioned = [...tests, ...specs].filter((f) => VERSIONED.test(base(f)));
  const versionedSeconds = Math.round(versioned.reduce((a, f) => a + (timings.vitest[f] ?? 0) + (e2eByFile[f] ?? 0), 0));
  const focus = Object.entries(markers).map(([file, m]) => ({ file, ...m, expired: m.due < today }));
  return {
    integration: { files: tests.length, seconds: sum(timings.vitest), slowest: top(timings.vitest) },
    e2e: { files: specs.length, seconds: sum(e2eByFile), slowest: top(e2eByFile) },
    staleTimings: [...Object.keys(timings.vitest).filter((f) => !testSet.has(f)), ...Object.keys(e2eByFile).filter((f) => !specSet.has(f))],
    unit: { files: unit.length },
    untimed: [...tests.filter((f) => !unitSet.has(f) && !(f in timings.vitest)), ...specs.filter((f) => !optInSet.has(f) && !(f in e2eByFile))],
    focus: { active: focus.filter((f) => !f.expired), expired: focus.filter((f) => f.expired) },
    versioned: { files: versioned.length, seconds: versionedSeconds, list: versioned },
  };
}

export function describeHealth(r) {
  const lines = [];
  lines.push(
    `用例文件 ${r.integration.files} 个（其中秒级 ${r.unit.files} 个不要数据库、不记用时），上次全量约 ${r.integration.seconds} 秒（单进程合计）；浏览器验收 ${r.e2e.files} 个文件、约 ${r.e2e.seconds} 秒`,
  );
  lines.push(`最慢的集成测试：${r.integration.slowest.map((x) => `${x.file.replace('tests/', '')} ${x.seconds}s`).join('、')}`);
  lines.push(`最慢的浏览器用例：${r.e2e.slowest.map((x) => `${x.file.replace('e2e/', '')} ${x.seconds}s`).join('、')}`);
  lines.push(`以版本号命名的用例 ${r.versioned.files} 个、约 ${r.versioned.seconds} 秒：合并进模块用例或删掉的头号候选（docs/REVIEW.md 第 8 节）`);
  if (r.focus.expired.length) {
    lines.push(`到期的重点观察 ${r.focus.expired.length} 个（评一次：还在拦真问题的转长期，被设计或检查覆盖了的删掉）：`);
    for (const f of r.focus.expired) lines.push(`  · ${f.file}：${f.what}（到期 ${f.due}${f.source ? `，${f.source}` : ''}）`);
  }
  if (r.focus.active.length) lines.push(`重点观察中 ${r.focus.active.length} 个：${r.focus.active.map((f) => `${f.file.split('/').pop()}（${f.due}）`).join('、')}`);
  if (r.staleTimings.length) lines.push(`用时表里已经没有的文件 ${r.staleTimings.length} 个（更新用时表，docs/TESTING.md 第 6.7 节）`);
  if (r.untimed.length) lines.push(`没有用时记录的新文件 ${r.untimed.length} 个（分组时按中位数估）`);
  return lines.join('\n');
}

function list(dir, pattern) {
  return readdirSync(resolve(ROOT, dir), { recursive: true })
    .map((f) => `${dir}/${String(f).split('\\').join('/')}`)
    .filter((f) => pattern.test(f))
    .sort();
}

function main() {
  const tests = list('tests', /\.test\.ts$/);
  const specs = list('e2e', /\.spec\.ts$/);
  const read = (f) => {
    try {
      return readFileSync(resolve(ROOT, f), 'utf8');
    } catch {
      return null;
    }
  };
  const unit = tests.filter((t) => !needsDatabase(t, read, (f) => read(f) !== null));
  const markers = {};
  for (const f of [...tests, ...specs]) {
    const m = focusMarker(readFileSync(resolve(ROOT, f), 'utf8'));
    if (m) markers[f] = m;
  }
  const optIn = optInSpecs(read('playwright.config.ts') ?? '');
  const report = healthReport({ tests, specs, unit, optIn, timings: loadTimings(), markers, today: new Date().toISOString().slice(0, 10) });
  if (process.argv.includes('--json')) return console.log(JSON.stringify(report, null, 2));
  const text = describeHealth(report);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY && process.argv.includes('--summary')) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### 测试体检（只报告，docs/REVIEW.md 第 8 节）\n\n\`\`\`\n${text}\n\`\`\`\n`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
