// 对比两份 load-test --json 结果。只读本机的统计文件，不连接门店或数据库。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const phases = [
  ['开牌', 'POST /api/frontdesk/checkins'],
  ['挂账', 'POST /api/frontdesk/visits/:id/charges'],
  ['核价', 'GET /api/frontdesk/checkout-preview'],
  ['结清', 'POST /api/frontdesk/checkouts'],
];

function validTiming(t) {
  return [t?.p50, t?.p95, t?.p99].every(Number.isFinite) && t.p50 >= 0 && t.p50 <= t.p95 && t.p95 <= t.p99;
}

function checkRun(r) {
  if (!r || typeof r.seed !== 'string' || !r.seed.trim() || ![r.users, r.tills, r.ramp, r.secs].every((v) => Number.isSafeInteger(v) && v >= 0) || !r.tills || !r.secs)
    throw new Error('需要带种子和收银台的压测结果');
  if (
    r.ok !== true ||
    r.consistent !== true ||
    // 旧版无此三项，带任意一项时须完整核对。
    (('submitted' in r || 'stored' in r || 'unacknowledged' in r) && (r.submitted !== r.completed || r.stored !== r.completed || r.unacknowledged !== 0)) ||
    r.acceptedPages !== r.users ||
    r.tillsDone !== r.tills ||
    r.unfinished !== 0 ||
    r.pending !== 0 ||
    !r.errors ||
    typeof r.errors !== 'object' ||
    Array.isArray(r.errors) ||
    Object.keys(r.errors).length
  )
    throw new Error('有请求失败、未完成、首屏未齐或账实未核对，不能用于速度比较');
  if (!Number.isSafeInteger(r.completed) || r.completed < r.tills || r.completed !== r.attempts || r.completed !== r.sales?.count || !Number.isSafeInteger(r.elapsedMs) || r.elapsedMs <= 0)
    throw new Error('结清笔数、尝试数或计时不符');
  if (!validTiming(r.sales) || !validTiming(r.all) || !Number.isSafeInteger(r.started) || r.started < 4 * r.completed || r.all.count !== r.started || r.all.p95 > 1000 || !Array.isArray(r.routes))
    throw new Error('请求样本或耗时不符合容量验收条件');
  if (r.routes.some((t) => !Number.isSafeInteger(t?.count) || t.count <= 0 || !validTiming(t)) || r.routes.reduce((sum, t) => sum + t.count, 0) !== r.started)
    throw new Error('分接口的完成数与普通请求数不符');
  if ('firstSales' in r || 'laterSales' in r) {
    const later = r.completed - r.tills;
    if (!validTiming(r.firstSales) || r.firstSales.count !== r.tills) throw new Error('首单样本与收银台数不符');
    if (later ? !validTiming(r.laterSales) || r.laterSales.count !== later : r.laterSales !== null) throw new Error('后续整单样本与结清笔数不符');
  }
  const stages = phases.map(([name, route]) => {
    const matches = r.routes.filter((t) => t?.route === route);
    if (matches.length !== 1 || matches[0].count !== r.completed || !validTiming(matches[0])) throw new Error(name + '样本与结清笔数不符');
    return matches[0].p95;
  });
  return [r.sales.p95, r.sales.p99, ...stages, r.all.p95, (r.completed * 1000) / r.elapsedMs, r.firstSales?.p95, r.firstSales?.p99, r.laterSales?.p95, r.laterSales?.p99];
}

function median(values) {
  const a = values.toSorted((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

/** 先用相同种子配对，再统计每一对的变化；绝不删除失败轮次或把不同负载凑在一起。 */
export function compareLoad(before, after) {
  if (!before.length || before.length !== after.length) throw new Error('两组轮次必须相等且非空');
  // 旧脚本只支持 0–1500 毫秒的随机间隔。不能拿连续收银和模拟人工节奏互比。
  const pause = (run) => (Object.hasOwn(run, 'tillPauseMs') ? run.tillPauseMs : 1500);
  const [a, b] = [before, after].map((runs) => {
    const matched = new Map();
    for (const run of runs) {
      const values = checkRun(run);
      if (['users', 'tills', 'ramp', 'secs'].some((k) => run[k] !== before[0][k])) throw new Error('人数、收银台、进场和持续时间必须一致');
      const ms = pause(run);
      if (!Number.isSafeInteger(ms) || ms < 0 || ms > 60000 || ms !== pause(before[0])) throw new Error('收银间隔上限必须有效且各轮一致');
      if (matched.has(run.seed)) throw new Error('同组种子重复');
      matched.set(run.seed, values);
    }
    return matched;
  });
  const pairs = [...a].map(([seed, values]) => {
    if (!b.has(seed)) throw new Error('对照和新版的种子必须逐一对应');
    return [values, b.get(seed)];
  });
  const labels = ['整单 P95', '整单 P99', ...phases.map(([name]) => name + ' P95'), '普通请求 P95', '每秒结清'];
  // 旧文件没有分组，短轮次可能每台只做一单。有一轮缺样本就不比较该列，不单独挑有数据的轮次。
  const rateIndex = labels.length - 1;
  const runs = before.concat(after);
  if (runs.every((r) => r.firstSales)) labels.push('每台首单 P95', '每台首单 P99');
  if (runs.every((r) => r.laterSales)) labels.push('后续整单 P95', '后续整单 P99');
  const rows = labels.map((label, i) => {
    const delta = pairs.map(([x, y]) => y[i] - x[i]);
    return {
      label,
      before: median(pairs.map(([x]) => x[i])),
      after: median(pairs.map(([, y]) => y[i])),
      change: median(delta),
      worse: delta.filter((d) => (i === rateIndex ? d < 0 : d > 0)).length,
    };
  });
  return { pairs: pairs.length, minimumSales: Math.min(...runs.map((r) => r.completed)), tills: before[0].tills, rows };
}

function readRuns(file) {
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line, i) => {
      try {
        return JSON.parse(line);
      } catch {
        throw new Error('第 ' + (i + 1) + ' 行不是单条 JSON 结果');
      }
    });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw new Error('用法 node scripts/compare-load.mjs 对照.jsonl 新版.jsonl');
    const report = compareLoad(readRuns(process.argv[2]), readRuns(process.argv[3]));
    console.log(`同负载 ${report.pairs} 对，每轮最少结清 ${report.minimumSales} 笔。耗时单位毫秒，变化取各对差值的中位数。`);
    console.table(report.rows.map((r) => ({ 指标: r.label, 对照: r.before.toFixed(2), 新版: r.after.toFixed(2), 变化: r.change.toFixed(2), 变差对数: r.worse })));
    if (report.pairs < 3 || report.minimumSales < 100) console.log('样本有限，尤其是 P99，只作排查线索。');
    if (!report.rows.some((r) => r.label === '每台首单 P95')) console.log('含旧版数据，无法单列首单和后续整单。');
    else {
      console.log(`每轮首单 ${report.tills} 笔，后续最少 ${report.minimumSales - report.tills} 笔。少于 100 笔时 P99 是最大值。`);
      if (report.minimumSales === report.tills) console.log('部分轮次没有后续整单，未作后续比较。');
    }
    if (report.rows[0].change > 0) console.log('注意，整单 P95 变慢。逐步对照开牌、挂账、核价与结清，不能用普通请求的耗时替代。');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
