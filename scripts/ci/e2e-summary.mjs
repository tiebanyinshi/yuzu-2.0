// 浏览器验收拆成几个并行 job 之后的汇总核对（CI 用，docs/TESTING.md 第 6、8.3 节）：
//   · 测试计划里的每一组都交回了结果（缺了就是没跑完或被取消）；
//   · 每一组跑过的用例（通过 + 跳过 + 失败 + 重试）= 应跑数目，合起来一项不少；
//   · 优先复用测试计划（同一提交上 `playwright test --list --reporter=json`）写进 test-plan.json 的 expectedCounts，
//     并逐项核对每条通道实际报告里的 `尺寸|文件` 集合与用例数（防参数正则漏配、误配或跨通道重复），免去汇总 job 重装依赖与重跑 19 次 --list；
//     旧版 test-plan.json 没有 expectedCounts 时自动回退到逐条 `playwright test --list`；
//   · 全量时，各组应跑合起来 = 不拆分时的 `playwright test --list` 总数；
//   · 没有失败的用例，也没有「重试后才通过」的。
// 用法：node scripts/ci/e2e-summary.mjs <test-plan.json> <分组结果目录>
// 分组结果是 Playwright json reporter 的输出（PLAYWRIGHT_JSON_OUTPUT_FILE），每组一个文件。
import { exec } from 'node:child_process';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const [planPath, dir] = process.argv.slice(2);
if (!planPath || !dir) {
  console.error('用法：node scripts/ci/e2e-summary.mjs <test-plan.json> <分组结果目录>');
  process.exit(2);
}
const plan = JSON.parse(readFileSync(planPath, 'utf8'));
const shards = plan.shards.e2e;

const execAsync = promisify(exec);

/** `playwright test --list` 的用例数（旧版 test-plan.json 无 expectedCounts 时的回退） */
async function listCount(args) {
  const { stdout } = await execAsync(`npx playwright test --list ${args}`, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const m = /Total: (\d+) tests?/.exec(stdout.trim().split('\n').at(-1) ?? '');
  if (!m) throw new Error(`读不出 --list 的总数：${args}`);
  return Number(m[1]);
}

/** 几条命令同时跑、至多「核数」条，结果按原顺序 */
async function mapLimit(items, fn, limit = Math.max(1, availableParallelism())) {
  const out = Array.from({ length: items.length });
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/** 从 Playwright json 报告的 suites 树统计每个 `project|file` 实际包含的用例数 */
function collectReportUnitCounts(report) {
  const counts = {};
  const normFile = (raw) => {
    const s = String(raw ?? '')
      .split('\\')
      .join('/');
    return s.startsWith('e2e/') ? s : `e2e/${s}`;
  };
  const walk = (suite, file) => {
    const f = suite.file ?? file;
    for (const spec of suite.specs ?? []) {
      const specFile = normFile(spec.file ?? f);
      for (const t of spec.tests ?? []) {
        const key = `${t.projectName}|${specFile}`;
        counts[key] = (counts[key] ?? 0) + 1;
      }
    }
    for (const child of suite.suites ?? []) walk(child, f);
  };
  for (const s of report.suites ?? []) walk(s, s.file);
  return counts;
}

const precomputed = plan.e2e?.expectedCounts ?? null;
let expectedById;
let unsplitTotal = null;
if (precomputed) {
  expectedById = precomputed.byLane ?? {};
  unsplitTotal = precomputed.total;
} else {
  // 全量时另数一次不拆分的总数（参数为空），与各条通道的一起排队
  const lists = await mapLimit([...shards.map((s) => s.args), ...(plan.e2e.all ? [''] : [])], listCount);
  expectedById = Object.fromEntries(shards.map((s, i) => [s.id, lists[i]]));
  if (plan.e2e.all) unsplitTotal = lists.at(-1);
}
const expected = shards.reduce((a, s) => a + (expectedById[s.id] ?? 0), 0);

const rows = [];
const reportUnitsById = {};
const sum = { expected: 0, skipped: 0, unexpected: 0, flaky: 0 };
const files = readdirSync(dir, { recursive: true })
  .map(String)
  .filter((f) => f.endsWith('.json'))
  .sort();
const seenIds = new Set();
for (const f of files) {
  const report = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  const s = report.stats ?? {};
  const id = f.replace(/^.*\//, '').replace(/\.json$/, '');
  if (seenIds.has(id)) {
    console.error(`::error::通道 ${id} 出现重复的结果文件：${f}`);
    process.exit(1);
  }
  seenIds.add(id);
  const row = { id, expected: s.expected ?? 0, skipped: s.skipped ?? 0, unexpected: s.unexpected ?? 0, flaky: s.flaky ?? 0, seconds: Math.round((s.duration ?? 0) / 1000) };
  rows.push(row);
  reportUnitsById[id] = collectReportUnitCounts(report);
  for (const k of Object.keys(sum)) sum[k] += row[k];
}
const ran = sum.expected + sum.skipped + sum.unexpected + sum.flaky;
const nameOf = Object.fromEntries(shards.map((s) => [s.id, s.name]));

const skippedProjects = plan.e2e?.skippedProjects ?? [];
const modeLabel = plan.mode === 'draft' ? '草稿快检' : plan.e2e.all ? '全量' : skippedProjects.length ? `按改动/跳过平板（${skippedProjects.join('、')}）` : '按改动挑选';
const lines = [
  '| 通道 | 通过 | 跳过（按尺寸，设计如此） | 失败 | 重试后通过 | 应跑 | 用时（秒） |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  ...rows.map((r) => `| ${nameOf[r.id] ?? r.id} | ${r.expected} | ${r.skipped} | ${r.unexpected} | ${r.flaky} | ${expectedById[r.id] ?? '—'} | ${r.seconds} |`),
  `| **合计** | **${sum.expected}** | **${sum.skipped}** | **${sum.unexpected}** | **${sum.flaky}** | **${expected}** | |`,
  '',
  `测试计划：${modeLabel}，${shards.length} 条通道（${plan.shards.e2eJobs?.length ?? shards.length} 台机器）；应跑 ${expected} 项，各条合计跑过 ${ran} 项${precomputed ? '（复用 plan 阶段 --list 清单并逐单元核对）' : ''}`,
];

const problems = [];
if (plan.e2e.all) {
  lines.push(`不拆分时的用例总数（playwright test --list）：${unsplitTotal}`);
  if (expected !== unsplitTotal) problems.push(`各组的 --list 合起来 ${expected} 项，与不拆分时的 ${unsplitTotal} 项不一致（分组漏了或重复了「尺寸 × 文件」）`);
}
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### 浏览器验收汇总\n\n${lines.join('\n')}\n`);

if (rows.length !== shards.length) problems.push(`应有 ${shards.length} 条通道的结果，只找到 ${rows.length} 条（有通道没跑完或被取消）`);
const seenUnits = new Map();
for (const r of rows) {
  const want = expectedById[r.id];
  const got = r.expected + r.skipped + r.unexpected + r.flaky;
  if (want === undefined) {
    problems.push(`结果 ${r.id} 不在测试计划里`);
    continue;
  }
  if (got !== want) problems.push(`${nameOf[r.id]} 跑过 ${got} 项，应跑 ${want} 项`);
  if (precomputed?.laneUnits && precomputed?.byUnit) {
    const expectedKeys = precomputed.laneUnits[r.id];
    if (!Array.isArray(expectedKeys)) {
      problems.push(`${nameOf[r.id]} 缺少预期单元清单`);
      continue;
    }
    const actualUnits = reportUnitsById[r.id] ?? {};
    const expectedSet = new Set(expectedKeys);
    for (const k of expectedKeys) {
      const wantCnt = precomputed.byUnit[k];
      const gotCnt = actualUnits[k] ?? 0;
      if (gotCnt !== wantCnt) problems.push(`${nameOf[r.id]} 的 ${k} 跑过 ${gotCnt} 项，应跑 ${wantCnt} 项`);
      const prev = seenUnits.get(k);
      if (prev) problems.push(`${k} 在多条通道重复执行（${prev}、${r.id}）`);
      else seenUnits.set(k, r.id);
    }
    for (const k of Object.keys(actualUnits)) {
      if (!expectedSet.has(k)) problems.push(`${nameOf[r.id]} 多跑了不在计划里的 ${k}（${actualUnits[k]} 项）`);
    }
  }
}
if (precomputed?.byUnit && rows.length === shards.length) {
  for (const k of Object.keys(precomputed.byUnit)) {
    if (!seenUnits.has(k)) problems.push(`计划里的 ${k} 没有出现在任何通道的结果中`);
  }
}
if (sum.unexpected > 0) problems.push(`有 ${sum.unexpected} 项失败`);
if (sum.flaky > 0) problems.push(`有 ${sum.flaky} 项重试后才通过（不算通过）`);
if (problems.length) {
  for (const p of problems) console.error(`::error::${p}`);
  process.exit(1);
}
console.log('浏览器验收汇总：计划里的分组都跑完，用例一项不少，没有失败。');
