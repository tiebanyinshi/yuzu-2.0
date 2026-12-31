// 测试计划：按这次改了什么、风险多高，挑出该跑的用例（docs/TESTING.md 第 6 节）。
// 开发会话、测试会话、Codex、Gemini 与 CI 用的是同一份计划，谁来测都不会漏掉同一批关键用例。
//
//   node scripts/test-plan.mjs                      本机：相对 origin/main 的改动（含没提交的）
//   node scripts/test-plan.mjs --base v8.1.17       验收：相对上一个版本标签（测试 AI 用）
//   node scripts/test-plan.mjs --base A --head B    任意两个提交之间
//   node scripts/test-plan.mjs --json               输出 JSON（给脚本用）
//   node scripts/test-plan.mjs --ci                 CI 的「测试计划」job：写 GITHUB_OUTPUT、步骤摘要与 test-plan.json
//
// 规则（参照 Nx affected、Bazel、pytest-testmon 与 Google TAP 的「提交前挑选、合并后全量」）：
//   1. 只改文档：不跑集成测试与浏览器验收（静态检查照跑）。
//   2. 改到高风险的文件（资金、账本、加锁、权限、迁移、演示数据、测试与 CI 本身，见 test-plan.config.mjs）：全量。
//   3. 其余：顺着导入关系找受影响的文件（不经过登记处与入口），再按模块名找沾边的用例；加上每次都跑的核心回归。
//      改的内容里有写数据的语句，另加数据一致性的几组用例，计划里单列「数据写入」。
//      影响面太广（模块数超过上限）：整个计划按全量（mode、full 与升级 / 演示 / 食堂 / 小程序 job 一起）；
//      改了服务端却对不上集成测试、改了页面却找不到一条浏览器用例：那一样按全量。
//   4. main 上每次合并都全量（CI 的 push 事件），版本标签只打在全量通过的提交上；PR 上可以用 ci:full 标签或提交信息里写 [ci full] 要全量。

import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { mpFilesTouched, showPath } from './check-line-scope.mjs';
import { changesSince } from './ci/changes.mjs';
import { estimate, loadTimings, pack, shardCount } from './ci/shards.mjs';
import { AFFECT_DEPTH, ALWAYS, AREAS, BROAD_KEYWORDS, BROAD_SHARE, CANTEEN, DATA_WRITE_TESTS, HUBS, PACKAGE_JOBS } from './test-plan.config.mjs';
import { classifyFile, hasDataWrite, isVersionOnlyPackageChange, matchAny } from './plan-rules.mjs';
import { renderTouched, repoReader, skillsTouchedBy } from './check-skills.mjs';
import { matchItems, renderMarkdown, renderText } from './reliability.mjs';

// 归类与匹配的规则放在 plan-rules.mjs（不要依赖，审查名额的工作流不装依赖也能用），这里照旧导出给用例与别的脚本
export { classifyFile, globToRegExp, hasDataWrite, isVersionOnlyPackageChange, matchGlob } from './plan-rules.mjs';
import { matchesKeyword, needsDatabase, resolveImport, runtimeImports } from './test-tiers.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');

/**
 * 改到的文件 → 模块名（找沾边的用例用）：目录下的文件给目录名和文件名两个；
 * 去掉 -v8117、-808 这类版本后缀；带连字符的再给第一段（coupon-campaigns → coupon）。
 */
export function moduleKeywords(file) {
  const patterns = [
    /^src\/server\/modules\/([^/.]+)(?:\/([^/.]+))?/,
    /^src\/server\/(?:lib|ops|auth|integrations|devices|floorplan)\/([^/.]+)()/,
    /^src\/shared\/([^/.]+)(?:\/([^/.]+))?/,
    /^src\/client\/features\/([^/.]+)()/,
    /^src\/client\/lib\/([^/.]+)()/,
    /^tests\/([^/.]+)\.test\.ts$()/,
    /^e2e\/([^/.]+)\.spec\.ts$()/,
  ];
  for (const p of patterns) {
    const m = p.exec(file);
    if (!m) continue;
    const words = new Set();
    for (const raw of [m[1], m[2]]) {
      if (!raw || raw === 'index' || raw === 'routes') continue;
      const name = raw.toLowerCase();
      const base = name.replace(/-(?:v?\d{3,5}|core|ops|shared|routes|admin)$/, '');
      words.add(name).add(base);
      if (base.includes('-')) words.add(base.split('-')[0]);
    }
    return [...words];
  }
  return [];
}

/** 用例文件名和模块名沾不沾边：长词照 test-tiers 的规则；mp 这样的短词只认文件名开头的「mp-」 */
export function nameMatches(testFile, keyword) {
  if (keyword.length < 3) return posix.basename(testFile).startsWith(`${keyword}-`);
  return matchesKeyword(testFile, keyword);
}

/** 浏览器用例文件名和模块名沾不沾边（与集成测试同一个规则） */
export function specMatches(specFile, keyword) {
  return nameMatches(specFile.replace(/\.spec\.ts$/, '.test.ts'), keyword);
}

/** 仓库里的导入关系：file → 它运行时引到的仓库文件 */
export function buildGraph(files, read, exists) {
  const graph = new Map();
  for (const file of files) {
    const code = read(file);
    if (code === null) continue;
    const deps = [];
    for (const spec of runtimeImports(file, code)) {
      const target = resolveImport(file, spec, exists);
      if (target) deps.push(target);
    }
    graph.set(file, deps);
  }
  return graph;
}

/**
 * 受影响的文件：从改到的文件出发，沿「谁引了我」往上找，不经过登记处与入口（HUBS），至多 depth 层。
 * 这套代码的模块互相引得很多，一路找到顶几乎就是全部（静态导入比实际执行到的宽得多）；
 * 用例 → 模块 → 模块 → 改到的文件这样三层以内的，才算真正用到。更远的靠每次合并后 main 上的全量兜底。
 */
export function affectedBy(changed, graph, hubs = HUBS, depth = AFFECT_DEPTH) {
  const reverse = new Map();
  for (const [file, deps] of graph) for (const d of deps) (reverse.get(d) ?? reverse.set(d, []).get(d)).push(file);
  const seen = new Set(changed);
  let frontier = [...changed];
  for (let level = 0; level < depth && frontier.length; level++) {
    const next = [];
    for (const file of frontier) {
      if (level > 0 && matchAny(file, hubs)) continue;
      for (const parent of reverse.get(file) ?? []) {
        if (seen.has(parent)) continue;
        seen.add(parent);
        next.push(parent);
      }
    }
    frontier = next;
  }
  return seen;
}

/** PR 阶段纯后端改动时跳过的平板视口（main 合并全量与 ci:full 照跑全部 5 套尺寸） */
export const TABLET_PROJECTS = ['平板横屏', '平板竖屏'];

/**
 * 改动是否可能影响前端页面/样式/浏览器验收本身（fail-closed：拿不准就返回 true，保留平板两套尺寸）。
 * src/shared/** 有平板模板与金额显示等前端也使用的代码，保留平板两套尺寸。
 * 纯后端（src/server/**、migrations、tests/**、ops 脚本、文档、纯版本号）返回 false。
 */
export function affectsClientLayout(perFile) {
  return perFile.some((f) => {
    const file = f.file;
    if (file.startsWith('src/client/') || file.startsWith('src/shared/') || file.startsWith('e2e/')) return true;
    if (/^(?:playwright(?:\.[^/]+)?\.config\.ts|vite\.config\.ts|tailwind[^/]*|postcss[^/]*|index\.html)$/.test(file)) return true;
    if (file.startsWith('.github/') && file !== '.github/pull_request_template.md') return true;
    if (file.startsWith('scripts/ci/')) return true;
    if (/^scripts\/(?:test-plan.*\.mjs|plan-rules\.mjs|test-tiers\.mjs)$/.test(file)) return true;
    if ((file === 'package.json' || file === 'package-lock.json') && f.level === 'high') return true;
    if (String(f.why ?? '').includes('认不出归属')) return true;
    return false;
  });
}

/**
 * 计划（纯函数，方便单测）。
 * input: { changed: string[], diffs: { [file]: string }, packageContents?: { [file]: { base: string | null, head: string | null } },
 *          tests: string[], unitTests: string[], specs: string[], e2eUnits: { project, file }[], graph: Map | (() => Map),
 *          forceFull?: string, draft?: boolean, skipTabletOnBackend?: boolean }
 */
export function makePlan(input) {
  const { changed, diffs = {}, packageContents = {}, tests, unitTests, specs, e2eUnits, forceFull, draft = false, skipTabletOnBackend = false } = input;
  const reasons = [];
  const versionOnlyFiles = [];
  const perFile = changed.map((file) => {
    const pair = packageContents[file];
    if (pair && isVersionOnlyPackageChange(file, pair.base, pair.head)) {
      versionOnlyFiles.push(file);
      return { file, level: 'docs', why: '仅改版本号（依赖与脚本未变）' };
    }
    return { file, ...classifyFile(file) };
  });
  const high = perFile.filter((f) => f.level === 'high');
  const code = perFile.filter((f) => f.level === 'code');
  const dataWrites = code.filter((f) => f.file.startsWith('src/server/') && diffs[f.file] && hasDataWrite(diffs[f.file])).map((f) => f.file);
  const canteen = changed.some((f) => matchAny(f, CANTEEN));

  let risk = 'docs';
  if (perFile.length && perFile.every((f) => f.level === 'mp' || f.level === 'staffmp')) risk = 'mp';
  if (code.length) risk = dataWrites.length ? 'data' : 'code';
  if (high.length) risk = 'high';

  const hasAreaHit = changed.some((f) =>
    matchAny(
      f,
      AREAS.flatMap((a) => a.paths),
    ),
  );
  const isDraftMode = Boolean(draft) && !forceFull && (high.length > 0 || code.length > 0 || hasAreaHit);
  const full = !isDraftMode && (Boolean(forceFull) || risk === 'high');
  const mode = isDraftMode ? 'draft' : full ? 'full' : 'selective';

  if (forceFull) reasons.push(forceFull);
  if (versionOnlyFiles.length) reasons.push(`仅改版本号：${versionOnlyFiles.join('、')}（依赖与脚本未变，不因它触发全量；version-source 在秒级用例核对）`);
  for (const f of high) reasons.push(`高风险：${f.file}（${f.why}）`);

  // 秒级一档（不要数据库的用例）每次都在「静态检查」job 里全跑；这里只挑要数据库的集成测试
  const dbTests = tests.filter((t) => !unitTests.includes(t));
  const plan = {
    mode,
    draft: isDraftMode,
    risk,
    full,
    reasons,
    changed: perFile,
    dataWrites,
    integration: { all: false, files: [] },
    e2e: { all: false, units: [], skippedProjects: [] },
    jobs: { upgrade: full, demo: full, canteen: full || (!isDraftMode && canteen) },
  };

  /** 纯后端 PR（非 forceFull、非草稿）跳过平板两套尺寸（平板横屏 / 平板竖屏），合并 main 后全量跑齐 5 套 */
  const applyTabletFilter = (e2ePlan) => {
    if (!skipTabletOnBackend || forceFull || !e2ePlan.units.length || affectsClientLayout(perFile)) return e2ePlan;
    const tabletSet = new Set(TABLET_PROJECTS);
    const present = TABLET_PROJECTS.filter((proj) => e2ePlan.units.some((u) => u.project === proj));
    if (!present.length) return e2ePlan;
    const kept = e2ePlan.units.filter((u) => !tabletSet.has(u.project));
    if (!kept.length) return e2ePlan;
    reasons.push(`纯后端 PR（未改前端页面/样式/浏览器用例）：跳过平板尺寸（${present.join('、')}），保留门店电脑等尺寸；合并 main 全量跑齐 5 套`);
    return { all: false, units: kept, skippedProjects: present };
  };

  // 草稿 PR 快检（店主 2026-12-06，docs/TESTING.md 第 8.4 节）：只跑 static + 核心回归，转 Ready for review 后跑完整计划；加 ci:full 或 [ci full] 可提前全量
  if (isDraftMode) {
    reasons.push('草稿 PR 快检：仅跑静态检查、核心集成回归与门店电脑完整收银流程；转 Ready for review 后自动跑完整计划（要提前全量请加 ci:full 或 [ci full]）');
    plan.integration = { all: false, files: dbTests.filter((t) => ALWAYS.integration.includes(t)) };
    plan.e2e = { all: false, units: e2eUnits.filter((u) => u.project === '门店电脑' && ALWAYS.e2e.includes(u.file)), skippedProjects: [] };
    return plan;
  }

  if (full) {
    plan.integration = { all: true, files: dbTests };
    plan.e2e = applyTabletFilter({ all: true, units: [...e2eUnits], skippedProjects: [] });
    return plan;
  }
  if (!code.length && !hasAreaHit) {
    reasons.push(changed.length ? '只改了文档或小程序包：不跑集成测试与浏览器验收' : '没有改动');
    return plan;
  }

  // 受影响的文件：沿「谁引了我」一路往上（不经过登记处与入口），用例引到其中任何一个就跑
  const changedCode = code.map((f) => f.file);
  const graph = typeof input.graph === 'function' ? input.graph() : input.graph;
  const affected = affectedBy(changedCode, graph);
  // 模块名只取改到的文件与直接引它的文件（再往上就是半个系统，按名字找会把什么都带上）
  const near = new Set(changedCode);
  for (const [file, deps] of graph) if (!matchAny(file, HUBS) && deps.some((d) => changedCode.includes(d))) near.add(file);
  // 核心回归只在改了代码时加
  const integration = new Set(code.length ? ALWAYS.integration : []);
  const e2eFiles = new Set(code.length ? ALWAYS.e2e : []);
  let integrationAll = false;
  let e2eAll = false;
  const keywords = new Set([...near].flatMap(moduleKeywords));
  if (keywords.size > BROAD_KEYWORDS) {
    // 说「全量」就真按全量：mode、full、升级 / 演示 / 食堂 job 与小程序 job 一起（原来只把集成测试、浏览器验收设成全部，
    // 结果写 mode=selective、full=false，本机照计划跑少了那几样；本机运维 2026-12-11，v8.4.80→v8.4.81 的计划）
    reasons.push(`影响面太广：改到的文件与直接引它们的文件涉及 ${keywords.size} 个模块（上限 ${BROAD_KEYWORDS}），全量`);
    plan.mode = 'full';
    plan.full = true;
    plan.jobs = { upgrade: true, demo: true, canteen: true };
    plan.integration = { all: true, files: dbTests };
    plan.e2e = applyTabletFilter({ all: true, units: [...e2eUnits], skippedProjects: [] });
    return plan;
  }
  for (const t of tests) if (affected.has(t) || [...keywords].some((k) => nameMatches(t, k))) integration.add(t);
  for (const s of specs) if (affected.has(s) || [...keywords].some((k) => specMatches(s, k))) e2eFiles.add(s);
  for (const area of AREAS) {
    if (!changed.some((f) => matchAny(f, area.paths))) continue;
    reasons.push(`涉及「${area.name}」`);
    for (const t of tests) if (matchAny(t, area.tests)) integration.add(t);
    for (const s of specs) if (matchAny(s, area.e2e)) e2eFiles.add(s);
  }
  if (dataWrites.length) {
    reasons.push(`数据写入：${dataWrites.join('、')}（另跑数据一致性用例）`);
    for (const t of DATA_WRITE_TESTS) if (tests.includes(t)) integration.add(t);
  }
  // 改了服务端代码却一条集成测试都没对上（核心回归与秒级之外）：拿不准，集成测试全量
  const serverChanged = code.some((f) => f.file.startsWith('src/server/'));
  const matchedIntegration = [...integration].filter((t) => dbTests.includes(t) && !ALWAYS.integration.includes(t));
  if (serverChanged && !matchedIntegration.length) {
    reasons.push('改了服务端代码，按导入关系与模块名都没找到对应的集成测试：集成测试全量');
    integrationAll = true;
  }
  // 改了页面却一条浏览器用例都没对上：拿不准，浏览器验收全量
  // 员工食堂的页面另有一套浏览器验收（员工食堂 job），不算在这里
  const clientChanged = code.some((f) => f.file.startsWith('src/client/') && !matchAny(f.file, CANTEEN));
  if (clientChanged) for (const f of ALWAYS.e2eClient) if (specs.includes(f)) e2eFiles.add(f);
  const matchedSpecs = [...e2eFiles].filter((s) => !ALWAYS.e2e.includes(s) && !ALWAYS.e2eClient.includes(s));
  if (clientChanged && !matchedSpecs.length) {
    reasons.push('改了页面，按模块名找不到对应的浏览器用例：浏览器验收全量');
    e2eAll = true;
  }
  // 改了用例文件本身：跑它
  for (const f of changed) {
    if (tests.includes(f)) integration.add(f);
    if (specs.includes(f)) e2eFiles.add(f);
  }

  // 挑出来的已经占了大半：直接全量（省得漏掉剩下的那一小半）
  if (!integrationAll && [...integration].filter((t) => dbTests.includes(t)).length > dbTests.length * BROAD_SHARE) {
    reasons.push(`挑出的集成测试超过 ${Math.round(BROAD_SHARE * 100)}%：集成测试全量`);
    integrationAll = true;
  }
  if (!e2eAll && e2eUnits.filter((u) => e2eFiles.has(u.file)).length > e2eUnits.length * BROAD_SHARE) {
    reasons.push(`挑出的浏览器用例超过 ${Math.round(BROAD_SHARE * 100)}%：浏览器验收全量`);
    e2eAll = true;
  }
  plan.integration = integrationAll ? { all: true, files: dbTests } : { all: false, files: dbTests.filter((t) => integration.has(t)) };
  plan.e2e = applyTabletFilter(e2eAll ? { all: true, units: [...e2eUnits], skippedProjects: [] } : { all: false, units: e2eUnits.filter((u) => e2eFiles.has(u.file)), skippedProjects: [] });
  if (integrationAll || e2eAll) plan.jobs.demo = plan.jobs.demo || e2eAll;
  return plan;
}

/** 两个小程序 job 跑不跑（docs/REVIEW.md 第 6 节）：全量时都跑；否则改到自己的包或共用类型才跑 */
export function packageJobs(changed, full) {
  const out = {};
  for (const [job, globs] of Object.entries(PACKAGE_JOBS)) out[job] = Boolean(full) || changed.some((f) => matchAny(f, globs));
  return out;
}

/** 文件名与尺寸名会拼进 CI 的命令行：只认字母、数字、中文与 ./_-，别的一律拒绝 */
const SAFE = /^[\w./\-\u4e00-\u9fff]+$/;
function assertSafe(values) {
  for (const v of values) if (!SAFE.test(v)) throw new Error(`名字里有不能放进命令行的字符：${JSON.stringify(v)}`);
}

/**
 * 浏览器验收怎么分（8.3.6，docs/TESTING.md 第 7 节）：先分成「通道」（每条一个库、一个应用、按顺序跑一份用例），再把通道放上机器（CI 的 job），
 * 一台机器同时跑 lanesPerJob 条。每条通道约 laneSeconds 秒（按用时表），门店电脑至多 storeLanes 条，其余每个尺寸至多 otherLanes 条。
 * 每台 2 条是本机实测定的（4 核，与 GitHub 的运行机一样）：2 条同时跑每条慢约 15%，3 条慢约 38%（用例里等页面的超时只有 10 秒，不往上加）。
 */
export const E2E_LAYOUT = { laneSeconds: 240, storeLanes: 12, otherLanes: 2, lanesPerJob: 2 };

/**
 * 通道 → 机器：至少 ceil(通道数 / lanesPerJob) 台；按用时从长到短蛇形放置（第 1 轮 0→n-1，第 2 轮 n-1→0……），
 * 保证每台通道数相差不超过 1、最长的 n 条分在不同的机器上，且最重的通道优先配最轻的通道（或独占一台），减少 4 核 CPU 争抢。
 * 同样的输入一定得到同样的分法。
 */
export function laneJobs(lanes, lanesPerJob = E2E_LAYOUT.lanesPerJob) {
  if (!lanes.length) return [];
  const sorted = [...lanes].sort((a, b) => b.seconds - a.seconds || a.id.localeCompare(b.id));
  const n = Math.ceil(sorted.length / Math.max(1, lanesPerJob));
  const jobs = Array.from({ length: n }, () => []);
  sorted.forEach((lane, i) => {
    const round = Math.floor(i / n);
    const pos = i % n;
    jobs[round % 2 === 0 ? pos : n - 1 - pos].push(lane);
  });
  return jobs.map((ls, j) => ({
    id: `b${j + 1}`,
    name: `${j + 1}/${n}：${ls.map((l) => l.name).join('、')}`,
    lanes: ls.map((l) => l.id),
    seconds: Math.max(...ls.map((l) => l.seconds)),
  }));
}

/** 计划 → CI 的分组（矩阵）：集成测试每组约 900 秒的单进程用时（组内 4 个进程并行，约 4 分钟）、至多 4 组；浏览器验收见 E2E_LAYOUT */
export function shardPlan(plan, timings) {
  assertSafe([...plan.integration.files, ...plan.e2e.units.flatMap((u) => [u.project, u.file])]);
  const integrationItems = estimate(plan.integration.files, timings.vitest);
  const iGroups = pack(integrationItems, shardCount(integrationItems, 900, 4));
  const integration = iGroups.map((g, i) => ({ id: `i${i + 1}`, name: `${i + 1}/${iGroups.length}`, files: g.keys.join(' '), seconds: Math.round(g.seconds) }));

  // 一条通道只跑一个尺寸（参数是「尺寸 × 文件」的交叉，混着写会多跑）：每个尺寸按用时分成几条，门店电脑在前（编号 s1…），其余尺寸按名字（o1…）。
  // 一个尺寸只有一条通道、又是全量时只写尺寸不列文件（新加的用例文件一定跑到）；分成几条时逐个列文件，汇总 job 核对合起来 = 不拆分时的总数
  const e2e = [];
  const STORE = '门店电脑';
  const byProject = new Map();
  for (const u of plan.e2e.units) (byProject.get(u.project) ?? byProject.set(u.project, []).get(u.project)).push(u);
  const projects = [...byProject.keys()].sort((a, b) => (a === STORE ? -1 : b === STORE ? 1 : a.localeCompare(b)));
  let others = 0;
  for (const project of projects) {
    const items = estimate(
      byProject.get(project).map((u) => `${u.project}|${u.file}`),
      timings.e2e,
    );
    const groups = pack(items, shardCount(items, E2E_LAYOUT.laneSeconds, project === STORE ? E2E_LAYOUT.storeLanes : E2E_LAYOUT.otherLanes));
    groups.forEach((g, i) => {
      const files = groups.length === 1 && plan.e2e.all ? [] : g.keys.map((k) => k.split('|')[1]);
      const id = project === STORE ? `s${i + 1}` : `o${++others}`;
      const name = groups.length === 1 ? project : `${project} ${i + 1}/${groups.length}`;
      e2e.push({ id, name, projects: [project], files, args: playwrightArgs([project], files), seconds: Math.round(g.seconds) });
    });
  }
  return { integration, e2e, e2eJobs: laneJobs(e2e) };
}

/** Playwright 的参数：尺寸 + 文件（文件按正则匹配，转义后锚在结尾，不会把 erp.spec.ts 对到 erp-807.spec.ts） */
export function playwrightArgs(projects, files) {
  const p = projects.map((x) => `--project=${x}`);
  const f = files.map((file) => `${file.replace(/[.+^${}()|[\]\\]/g, '\\$&')}$`);
  return [...p, ...f].map((a) => `'${a}'`).join(' ');
}

// ───────────────────────── 读仓库 ─────────────────────────

function listFiles(dir, pattern) {
  if (!existsSync(resolve(ROOT, dir))) return [];
  return readdirSync(resolve(ROOT, dir), { recursive: true })
    .map((f) => `${dir}/${String(f).split('\\').join('/')}`)
    .filter((f) => pattern.test(f))
    .sort();
}

/** 改到的 package.json / package-lock.json 两侧原文（供纯版本号豁免严格比对；任一侧取不到记 null，触发 fail-closed 全量） */
const VERSION_EXEMPT_FILES = ['package.json', 'package-lock.json'];
function gitShowSafe(ref, file) {
  try {
    return execFileSync('git', ['show', `${ref}:${file}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    return null;
  }
}

/** 改到的文件与每个文件的改动内容：给了 head 用两个提交之间的；没给就是相对 base 的已提交 + 没提交 + 没跟踪的 */
function readChanges(base, head) {
  let result;
  try {
    result = changesSince(base, head);
  } catch (e) {
    throw new Error(
      '比对失败。请核对提交、完整历史与工作树。' +
        String(e.stderr || e.message)
          .trim()
          .split('\n')[0],
      { cause: e },
    );
  }
  const { fork, target, files } = result;
  const changed = files.map((f) => f.path);
  if (!head) changed.sort();
  const diffs = Object.fromEntries(files.map((f) => [f.path, f.patch]));
  const packageContents = {};
  for (const f of VERSION_EXEMPT_FILES) {
    if (changed.includes(f)) packageContents[f] = { base: gitShowSafe(fork, f), head: head ? gitShowSafe(target, f) : readFileSafe(f) };
  }
  return { changed, diffs, packageContents };
}

function readFileSafe(path) {
  try {
    return readFileSync(resolve(ROOT, path), 'utf8');
  } catch {
    return null;
  }
}

/** 浏览器用例的（尺寸, 文件）清单与精确用例数：Playwright --list；拿不到时返回 null（只给本机回退，CI 一定拿得到） */
async function listE2eCatalog() {
  try {
    const { stdout } = await promisify(execFile)(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--list', '--reporter=json'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
    const report = JSON.parse(stdout);
    const units = new Map();
    const unitCounts = {};
    let totalTests = 0;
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
          units.set(key, { project: t.projectName, file: specFile });
          unitCounts[key] = (unitCounts[key] ?? 0) + 1;
          totalTests += 1;
        }
      }
      for (const c of suite.suites ?? []) walk(c, f);
    };
    for (const s of report.suites ?? []) walk(s, s.file);
    return {
      units: [...units.values()].sort((a, b) => a.project.localeCompare(b.project) || a.file.localeCompare(b.file)),
      unitCounts,
      totalTests,
    };
  } catch {
    return null;
  }
}

/** 按 plan 阶段 --list 结果生成给 e2e-summary.mjs 核对的精确预期（免去汇总 job 重装依赖并重跑 19 次 playwright --list） */
export function buildExpectedE2eCounts(plan, shards, catalog) {
  if (!catalog) return null;
  const byUnit = {};
  for (const u of plan.e2e.units) {
    const key = `${u.project}|${u.file}`;
    byUnit[key] = catalog.unitCounts[key] ?? 0;
  }
  const byLane = {};
  const laneUnits = {};
  for (const lane of shards.e2e) {
    const project = lane.projects[0];
    const keys = lane.files.length
      ? lane.files.map((file) => `${project}|${file}`).sort()
      : plan.e2e.units
          .filter((u) => u.project === project)
          .map((u) => `${u.project}|${u.file}`)
          .sort();
    laneUnits[lane.id] = keys;
    byLane[lane.id] = keys.reduce((sum, k) => sum + (catalog.unitCounts[k] ?? 0), 0);
  }
  return { total: catalog.totalTests, byUnit, byLane, laneUnits };
}

function inventory(diff, local = false) {
  const cache = new Map();
  const read = (path) => {
    if (!cache.has(path)) cache.set(path, readFileSafe(path));
    return cache.get(path);
  };
  const exists = (path) => read(path) !== null;
  const testSources = listFiles('tests', /\.ts$/);
  const tests = testSources.filter((file) => file.endsWith('.test.ts'));
  // 开发时只改了测试文件，直接判定这些文件是否需要数据库。
  if (local && diff.changed.every((f) => /^tests\/.*\.test\.ts$/.test(f))) {
    const direct = tests.filter((t) => diff.changed.includes(t));
    return { ...diff, tests: direct, unitTests: direct.filter((t) => !needsDatabase(t, read, exists)), graph: new Map() };
  }
  const unitTests = tests.filter((t) => !needsDatabase(t, read, exists));
  const specs = listFiles('e2e', /\.spec\.ts$/);
  // 全量、草稿和仅文档等计划不沿导入关系选测。保留用例清单和数据库判定，按需读源码。
  const loadGraph = () => {
    const helpers = testSources.filter((file) => !file.endsWith('.test.ts'));
    const sources = [...listFiles('src', /\.(ts|tsx|mjs)$/), ...tests, ...helpers, ...specs];
    if (local) sources.push(...listFiles('scripts', /\.mjs$/));
    return buildGraph(sources, read, exists);
  };
  return { ...diff, tests, unitTests, specs, graph: local ? loadGraph() : loadGraph };
}

/** 本机开发时的一轮短反馈。与正式计划共用导入图、模块名和业务清单，不影响 CI 和发布选择。 */
export function focusedTests({ changed, graph, tests, unitTests }) {
  const reasons = new Map();
  const unit = new Set(unitTests);
  const targets = new Set(tests);
  const mark = (file, reason) => {
    if (!reasons.has(file)) reasons.set(file, reason);
  };
  for (const file of changed) if (targets.has(file)) mark(file, '改动文件');
  for (const file of affectedBy(changed, graph)) if (targets.has(file)) mark(file, '导入关系');
  const sources = changed.filter((f) => !f.startsWith('tests/'));
  const keywords = [...new Set(sources.flatMap(moduleKeywords))];
  for (const file of tests) if (keywords.some((k) => nameMatches(file, k))) mark(file, '模块名');
  for (const area of AREAS) {
    if (!sources.some((f) => matchAny(f, area.paths))) continue;
    for (const file of tests) if (matchAny(file, area.tests)) mark(file, '业务清单');
  }
  return tests.filter((file) => reasons.has(file)).map((file) => ({ file, reason: reasons.get(file), db: !unit.has(file) }));
}

export function localFocus(base) {
  return focusedTests(inventory(readChanges(base, null), true));
}

export async function collectRepo({ base, head }) {
  const diff = readChanges(base, head);
  // 先确认 Git 基线有效。Playwright 在子进程发现用例时，主进程同时按数据库依赖分档。
  const catalog = listE2eCatalog();
  const repo = inventory(diff);
  const e2eCatalog = await catalog;
  const e2eUnits = e2eCatalog?.units ?? repo.specs.map((file) => ({ project: '门店电脑', file }));
  return { ...repo, e2eUnits, e2eCatalog };
}

// ───────────────────────── 输出 ─────────────────────────

const RISK_LABEL = { docs: '只改文档', mp: '只改小程序包（顾客或员工小程序）', code: '一般代码', data: '数据写入', high: '高风险（全量）' };

const MODE_LABEL = { full: '全量', selective: '按改动挑选', draft: '草稿快检' };

export function describePlan(plan, shards) {
  const lines = [];
  const modeText = MODE_LABEL[plan.mode] ?? (plan.full ? '全量' : '按改动挑选');
  lines.push(`风险：${RISK_LABEL[plan.risk]}　方式：${modeText}　改到 ${plan.changed.length} 个文件`);
  for (const r of plan.reasons) lines.push(`  · ${r}`);
  const paths = plan.changed.map(({ file }) => ({ path: file }));
  const mp = mpFilesTouched(paths);
  if (mp.length) lines.push(`顾客小程序线（主线禁改）共 ${mp.length} 项 · ${mp.slice(0, 8).map(showPath).join('、')}`);
  const ocr = paths.filter(({ path }) => path.startsWith('src/client/public/concierge/ocr/'));
  if (ocr.length)
    lines.push(
      `第三方 OCR 资源禁止改动 · ${ocr
        .slice(0, 8)
        .map(({ path }) => showPath(path))
        .join('、')}`,
    );
  lines.push(`秒级用例（不要数据库）：每次全跑`);
  lines.push(`集成测试（要数据库）：${plan.integration.all ? '全量 ' : ''}${plan.integration.files.length} 个文件`);
  if (!plan.integration.all && plan.integration.files.length) lines.push(`  ${plan.integration.files.map((f) => posix.basename(f, '.test.ts')).join('、')}`);
  const specFiles = [...new Set(plan.e2e.units.map((u) => u.file))];
  const skipped = plan.e2e.skippedProjects ?? [];
  const skipNote = skipped.length ? `，跳过 ${skipped.join('、')}` : '';
  lines.push(`浏览器验收：${plan.e2e.all ? '全量 ' : ''}${specFiles.length} 个文件（${plan.e2e.units.length} 个尺寸 × 文件${skipNote}）`);
  if (!plan.e2e.all && specFiles.length) {
    if (specFiles.length <= 40) lines.push(`  ${specFiles.map((f) => posix.basename(f, '.spec.ts')).join('、')}`);
    else lines.push(`  （除 ${skipped.join('、') || '已跳过尺寸'} 外其余尺寸全量 ${specFiles.length} 个文件）`);
  }
  lines.push(`另外几个 job：升级 ${plan.jobs.upgrade ? '跑' : '不跑'}，演示数据 ${plan.jobs.demo ? '跑' : '不跑'}，员工食堂 ${plan.jobs.canteen ? '跑' : '不跑'}`);
  if (shards) {
    lines.push(
      `CI 分组：集成测试 ${shards.integration.length} 组（${shards.integration.map((s) => `${s.seconds}s`).join(' / ') || '—'}），浏览器验收 ${shards.e2e.length} 条通道（${shards.e2e.map((s) => `${s.seconds}s`).join(' / ') || '—'}），放在 ${shards.e2eJobs.length} 台机器上、每台同时跑 ${E2E_LAYOUT.lanesPerJob} 条`,
    );
  }
  return lines.join('\n');
}

/** 本机照着跑的命令 */
export function commandsFor(plan) {
  const { all, files: integrationFiles } = plan.integration;
  const cmds = [all ? 'npm run test:quick -- --all' : 'npm run test:unit'];
  if (!all && integrationFiles.length) cmds.push(`npx vitest run ${integrationFiles.join(' ')}`);
  const projects = [...new Set(plan.e2e.units.map((u) => u.project))];
  if (plan.e2e.units.length) {
    const files = plan.e2e.all ? [] : [...new Set(plan.e2e.units.map((u) => u.file))];
    cmds.push(`E2E_BASE_URL=http://127.0.0.1:<端口> npx playwright test ${playwrightArgs(projects, files)}`);
  }
  return cmds;
}

function parseArgs(argv) {
  const args = { base: 'origin/main', head: null, json: false, ci: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base') args.base = argv[++i];
    else if (a === '--head') args.head = argv[++i];
    else if (a === '--json') args.json = true;
    else if (a === '--ci') args.ci = true;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const forceFull = process.env.TEST_PLAN_FULL || '';
  const draft = process.env.TEST_PLAN_DRAFT === '1' || process.env.TEST_PLAN_DRAFT === 'true';
  const skipTabletOnBackend = process.env.TEST_PLAN_SKIP_TABLET === '1' || process.env.TEST_PLAN_SKIP_TABLET === 'true';
  let repo;
  try {
    repo = await collectRepo(args);
  } catch (e) {
    console.error(`✗ ${e.message}`);
    process.exit(2);
  }
  const plan = makePlan({ ...repo, forceFull, draft, skipTabletOnBackend });
  const shards = shardPlan(plan, loadTimings());
  if (args.json) return console.log(JSON.stringify({ ...plan, shards }, null, 2));
  const text = describePlan(plan, shards);
  console.log(text);
  // 这次改动命中的可靠性清单（scripts/reliability.mjs，docs/VERIFICATION.md 第 3 节）：只列出来，不拦
  const checklist = matchItems(repo.changed.map((path) => ({ path, patch: repo.diffs[path] ?? '' })));
  if (!args.ci) {
    const cmds = commandsFor(plan);
    if (cmds.length) console.log(`\n本机照着跑：\n${cmds.map((c) => `  ${c}`).join('\n')}`);
    console.log(`\n${renderText(checklist)}`);
    // 改到就提醒（docs/SKILLS.md 第 6 节）：改写了哪个 skill 依据的文件，只列出来，不拦
    const { files: repoFiles, read } = repoReader();
    const touched = skillsTouchedBy(
      repo.changed.map((path) => ({ path, deletions: ((repo.diffs[path] ?? '').match(/^-(?!--)/gm) ?? []).length })),
      repoFiles,
      read,
    );
    if (touched.length) console.log(`\n${renderTouched(touched)}`);
    return;
  }
  const expectedCounts = buildExpectedE2eCounts(plan, shards, repo.e2eCatalog);
  if (args.ci && shards.e2e.length && !expectedCounts) {
    console.error('✗ CI 模式下 playwright test --list --reporter=json 失败，无法生成浏览器验收预期用例数');
    process.exit(2);
  }
  const outputPlan = expectedCounts ? { ...plan, e2e: { ...plan.e2e, expectedCounts } } : plan;
  writeFileSync(resolve(ROOT, 'test-plan.json'), JSON.stringify({ ...outputPlan, shards }, null, 2));
  const out = process.env.GITHUB_OUTPUT;
  if (out) {
    const set = (k, v) => appendFileSync(out, `${k}=${v}\n`);
    set('mode', plan.mode ?? (plan.full ? 'full' : 'selective'));
    set('risk', plan.risk);
    set('integration', JSON.stringify(shards.integration));
    set('integration_count', String(shards.integration.length));
    // 矩阵按机器排（每台几条通道）；e2e_count 是通道数（0 = 不跑浏览器验收）
    set('e2e', JSON.stringify(shards.e2eJobs));
    set('e2e_count', String(shards.e2e.length));
    set('upgrade', String(plan.jobs.upgrade));
    set('demo', String(plan.jobs.demo));
    set('canteen', String(plan.jobs.canteen));
    // 两个小程序 job（docs/REVIEW.md 第 6 节）：没改到自己的包与共用类型就不跑
    const pkg = packageJobs(
      plan.changed.map((f) => f.file),
      plan.full,
    );
    set('miniprogram', String(pkg.miniprogram));
    set('staffmp', String(pkg.staffmp));
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### 测试计划\n\n\`\`\`\n${text}\n\`\`\`\n${checklist.length ? `\n${renderMarkdown(checklist)}\n` : ''}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
