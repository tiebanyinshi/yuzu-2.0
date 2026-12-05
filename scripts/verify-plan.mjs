// verify 的纯函数（scripts/verify.mjs 用；不引数据库，用例 tests/verify.test.ts 在秒级一档）：挑哪些用例、库怎么起名、哪些库该清、结论怎么写。

import { posix } from 'node:path';
import { estimate } from './ci/shards.mjs';
import { ALWAYS } from './test-plan.config.mjs';

export const PROJECT = '门店电脑';
export const DEFAULT_BUDGET = 60;
export const DB_PREFIX = 'yuzu_verify_';
/** 一次性的库留多久算没人要了（秒）：上一次被杀掉、没来得及删的 */
const STALE_RUN_SECONDS = 3 * 3600;
const KEEP_TEMPLATES = 3;

/**
 * 从测试计划里挑本机要跑的浏览器用例（只看门店电脑）：离这次改动越近越先跑，估计用时加起来不超过上限。
 *   0 这次改到的用例文件本身；1 文件名和改到的模块对得上的；2 每次都跑的完整收银流程；3 计划里其余的（顺着导入关系带上的、跨页面的布局与视口）
 * 至少跑一条（最近的那条再长也跑）。计划是全量时（高风险、影响面太广）第 3 类不在本机跑：那是「全部」，不是「和这次改动有关的」。
 * 返回 { run: [{ file, seconds, why }], left: [file] }，left 是交给 CI 的。
 */
export function pickSpecs({ units, changed = [], keywords = [], matches = () => false, timings = {}, budget = DEFAULT_BUDGET, all = false }) {
  const files = [...new Set(units.filter((u) => u.project === PROJECT).map((u) => u.file))].sort();
  const seconds = Object.fromEntries(
    estimate(
      files.map((f) => `${PROJECT}|${f}`),
      timings,
    ).map((i) => [i.key.split('|')[1], Math.max(1, Math.round(i.seconds))]),
  );
  const tierOf = (file) => {
    if (changed.includes(file)) return { tier: 0, why: '这次改到的用例' };
    const hit = keywords.find((k) => matches(file, k));
    if (hit) return { tier: 1, why: `和改到的「${hit}」对得上` };
    if (ALWAYS.e2e.includes(file)) return { tier: 2, why: '完整收银流程（每次都跑）' };
    return { tier: 3, why: '测试计划带上的' };
  };
  const ranked = files
    .map((file) => ({ file, seconds: seconds[file], ...tierOf(file) }))
    .filter((item) => !(all && item.tier === 3))
    .sort((a, b) => a.tier - b.tier || a.seconds - b.seconds || a.file.localeCompare(b.file));
  const picked = [];
  let total = 0;
  for (const item of ranked) {
    if (picked.length && total + item.seconds > budget) continue;
    picked.push(item);
    total += item.seconds;
  }
  const chosen = new Set(picked.map((p) => p.file));
  return { run: picked.map(({ file, seconds: s, why }) => ({ file, seconds: s, why })), left: files.filter((f) => !chosen.has(f)), seconds: total };
}

/** 只连本机的数据库（红线：不碰门店、测试服、正式服的库） */
export function isLocalDatabase(url) {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

/** 同一个 PostgreSQL 服务里另一个库的地址 */
export function databaseUrl(base, name) {
  const u = new URL(base);
  u.pathname = `/${name}`;
  return u.toString();
}

export const runDbName = (nowMs, pid) => `${DB_PREFIX}run_${Math.floor(nowMs / 1000)}_${pid}`;
export const templateDbName = (key, nowMs) => `${DB_PREFIX}tpl_${key}_${Math.floor(nowMs / 1000)}`;

/**
 * 该清掉的库：三小时以前的一次性库（上一次没来得及删的），和最近三个以外的模板库。
 * 正在用的不会被清：一次性库只清三小时以前的；模板库只在复制的那零点几秒里被用到。
 */
export function staleDatabases(names, nowMs, keep = KEEP_TEMPLATES) {
  const stale = [];
  const templates = [];
  for (const name of names) {
    const runMatch = /^yuzu_verify_run_(\d+)_\d+$/.exec(name);
    if (runMatch && nowMs / 1000 - Number(runMatch[1]) > STALE_RUN_SECONDS) stale.push(name);
    const tplMatch = /^yuzu_verify_tpl_[0-9a-f]+_(\d+)$/.exec(name);
    if (tplMatch) templates.push({ name, at: Number(tplMatch[1]) });
    // 建到一半被杀掉的模板（名字带 building）：三小时以前的清掉
    const buildingMatch = /^yuzu_verify_building_(\d+)_\d+$/.exec(name);
    if (buildingMatch && nowMs / 1000 - Number(buildingMatch[1]) > STALE_RUN_SECONDS) stale.push(name);
  }
  templates.sort((a, b) => b.at - a.at);
  return [...stale, ...templates.slice(keep).map((t) => t.name)];
}

/** 模板库按这个时段算（演示数据跟着「今天」走）：上海时间的日期 + 每三小时一段 */
export function timeBucket(nowMs) {
  const shanghai = new Date(nowMs + 8 * 3600 * 1000);
  return `${shanghai.toISOString().slice(0, 10)}T${String(Math.floor(shanghai.getUTCHours() / 3) * 3).padStart(2, '0')}`;
}

/** Playwright 的文件参数：转义后锚在结尾（erp.spec.ts 不会对到 erp-807.spec.ts） */
export const specArg = (file) => `${file.replace(/[.+^${}()|[\]\\]/g, '\\$&')}$`;

/** Playwright json 报告 → { passed, failed, flaky, skipped, failures: [{ title, file, attachments }] } */
export function summarize(report) {
  const out = { passed: 0, failed: 0, flaky: 0, skipped: 0, failures: [] };
  const walk = (suite, trail) => {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        if (t.status === 'expected') out.passed += 1;
        else if (t.status === 'skipped') out.skipped += 1;
        else if (t.status === 'flaky') out.flaky += 1;
        else out.failed += 1;
        if (t.status === 'unexpected' || t.status === 'flaky') {
          const last = t.results?.[t.results.length - 1];
          out.failures.push({
            title: [...trail, spec.title].filter(Boolean).join(' › '),
            file: `${spec.file}:${spec.line}`,
            flaky: t.status === 'flaky',
            error: String(last?.error?.message ?? '')
              .split('\n')
              .slice(0, 3)
              .join(' ')
              .replace(/\u001b\[[0-9;]*m/g, '')
              .slice(0, 300),
            attachments: (last?.attachments ?? []).map((a) => a.path).filter(Boolean),
          });
        }
      }
    }
    for (const child of suite.suites ?? []) walk(child, child.title && child.title !== suite.file ? [...trail, child.title] : trail);
  };
  for (const s of report.suites ?? []) walk(s, []);
  return out;
}

/**
 * 贴进 PR 说明「测试」一栏的那一行。
 * result: { status: 'pass' | 'fail' | 'blocked' | 'skip', files, stats, check, seconds, sha, dirty, left, reason }
 */
export function verifyLine(r) {
  const base = `基于 ${r.sha ?? '?'}${r.dirty ? `（另有 ${r.dirty} 个没提交的文件）` : ''}`;
  if (r.status === 'skip') return `验证（verify）：不用起应用——${r.reason}；${base}`;
  if (r.status === 'blocked') return `验证（verify）：受阻未测——${r.reason}；${base}`;
  if (!r.stats) return `验证（verify）：✗ ${r.reason}；${base}`;
  const names = r.files.map((f) => posix.basename(f, '.spec.ts')).join('、');
  const s = r.stats;
  const counts = `${s.passed} 条通过${s.failed ? `、${s.failed} 条没过` : ''}${s.flaky ? `、${s.flaky} 条重试后才过（算没过）` : ''}${s.skipped ? `、按尺寸跳过 ${s.skipped}` : ''}`;
  const left = r.left?.length ? `；没在本机跑、交给 CI 的 ${r.left.length} 个文件` : '';
  return `验证（verify）：${r.status === 'pass' ? '✓' : '✗'} ${PROJECT} ${r.files.length} 个文件（${names}）${counts}；改过数据之后 cli check ${r.check ? '✓' : '✗'}；${r.seconds} 秒；${base}${left}`;
}
