// 验证记分卡（docs/VERIFICATION.md 第 9 节）：验证体系自己好不好用，从 GitHub 上实际发生的事算出来——
//   · main 的 CI 一次过了多少、哪一项靠重跑才过（不稳定的用例）、哪些问题 PR 上没拦住、合进 main 才红（漏检，台账记了没有）
//   · 有没有没等 CI 出结论就合并的、审查超没超三轮、verify 那一行贴了没有
//   · 可靠性清单哪条太吵、哪条从不命中
//   · 哪个工作流自己坏了没人知道（只报告不拦的检查，坏了不会有人被拦住）
// 末尾列「该做的事」。只读 GitHub 接口；只报告，不拦任何东西。
//
//   npm run scorecard                          最近 7 天，打印 Markdown
//   npm run scorecard -- --days 14 --json
//   npm run scorecard -- --quick               只看 main 的 CI 与各工作流（不逐个 PR 取数据，十几秒）
//   node scripts/scorecard.mjs --post          更新 Issue「验证记分卡」（.github/workflows/scorecard.yml 每周跑一次）
// 要 gh 命令行并且登录过（CI 里用 GH_TOKEN）。只用 Node 自带的模块、不要依赖。
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RELIABILITY } from './reliability.config.mjs';
import { matchItems } from './reliability.mjs';
import { countRounds } from './review-budget.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const MARKER = '<!-- yuzu-scorecard:v1 -->';
export const ISSUE_TITLE = '验证记分卡（每周自动更新）';
export const DEFAULT_DAYS = 7;
/** 验证规则生效的那天（AGENTS.md「验证规则」，店主 2026-12-05）：这之后开的 PR 才算「verify 贴了没有」 */
export const RULES_SINCE = '2026-12-06T00:00:00Z';
/** 审查的硬上限（docs/REVIEW.md） */
export const MAX_ROUNDS = 3;
/** 一条清单命中了多大比例的 PR 算太吵（至少看过 NOISY_MIN 个 PR 才下结论） */
export const NOISY_SHARE = 0.6;
export const NOISY_MIN = 10;
/** 趋势留几期 */
export const HISTORY_KEEP = 12;
/** 逐个取改动与审查的 PR 最多几个（最近合并的；CI 里的令牌每小时 1000 次接口调用，合并前的 CI 结论每个 PR 都看） */
export const DETAIL_PULLS = 60;

const GREEN = new Set(['success', 'skipped', 'neutral']);
/** 汇总类的 job：别的红了它跟着红，不单算 */
const DERIVED = /汇总|CI 结论/;

// ───────────────────────── 纯函数（tests/scorecard.test.ts） ─────────────────────────

/** job 名去掉分组细节：「浏览器验收（6/9：门店电脑 2/12、门店电脑 7/12）」→「浏览器验收」 */
export const jobFamily = (name = '') => name.replace(/\s*[（(].*$/, '').trim();

/** 第一次跑里真的没过的 job（取消的、汇总类的不算） */
export const failedJobs = (jobs = []) => jobs.filter((j) => (j.conclusion === 'failure' || j.conclusion === 'timed_out') && !DERIVED.test(j.name ?? ''));

/**
 * main 上一次 CI 的结局：
 *   first 一次过 · rerun 第一次有失败、重跑才过 · recancel 第一次被取消、重跑通过 · failed 没过 · cancelled 取消了 · running 还在跑
 * firstJobs：第一次跑的各 job（只有重跑过的才需要给）
 */
export function classifyRun(run, firstJobs = []) {
  if (run.status !== 'completed') return 'running';
  if (run.conclusion === 'cancelled') return 'cancelled';
  if (run.conclusion !== 'success') return 'failed';
  if ((run.run_attempt ?? 1) <= 1) return 'first';
  return failedJobs(firstJobs).length ? 'rerun' : 'recancel';
}

const ANSI = /\u001b\[[0-9;]*m/g;
const shorten = (title) => {
  const t = title.replace(/\s+>\s+/g, ' › ').trim();
  return t.length > 60 ? `${t.slice(0, 60)}…` : t;
};

/**
 * 从 job 的日志里读出没过的用例：['e2e/devices.spec.ts › 设备 › 本机终端…', 'tests/x.test.ts › …']。
 * 认 Playwright list 报告的「✘ 6 [门店电脑] › e2e/x.spec.ts:106:3 › 标题 (13.6s)」与 vitest 的「FAIL tests/x.test.ts > 分组 > 标题」。
 */
export function parseFailures(log = '') {
  const out = new Set();
  for (const raw of log.split('\n')) {
    const line = raw.replace(ANSI, '').replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s/, '');
    const m = /✘\s+\d+\s+(?:\[[^\]]+\]\s+›\s+)?(\S+\.spec\.ts):\d+:\d+\s+›\s+(.+?)(?:\s+\(\d[\d.]*m?s\))?\s*$/.exec(line) ?? /^\s*FAIL\s+(\S+\.test\.ts)\s+>\s+(.+?)\s*$/.exec(line);
    // 用例标题要写进 Issue：@ 换成全角的，免得提醒到人
    if (m) out.add(`${m[1]} › ${shorten(m[2])}`.replace(/@/g, '＠'));
  }
  return [...out];
}

/** 日志没取到时写在那一项后面的话（记分卡自己出了毛病，和「日志里没读出是哪条用例」分开写） */
export const LOG_MISSED = '日志没取到';

/** 一个没过的 job 具体红在哪：日志里读得出用例的写用例，读不出的写 job 的名字（去掉分组细节）；log 给 null 是日志没取到 */
export function failureUnits(job, log = '') {
  if (log === null) return [`${jobFamily(job.name)}（${LOG_MISSED}）`];
  const units = parseFailures(log);
  return units.length ? units : [`${jobFamily(job.name)}（日志里没读出是哪条用例）`];
}

/** 接口报错里要写进日志、Issue 的那一句：只留第一行，带签名的地址去掉问号后面的，限长 */
export const errorLine = (error) =>
  String(error?.stderr || error?.message || error || '')
    .trim()
    .split('\n')[0]
    .replace(/\?[^\s"')]+/g, '?…')
    .slice(0, 160);

/** 这次报错是不是「老版 gh 不认 --allow-escape-sequences」（是的话去掉参数再取一次） */
export const needsPlainRetry = (error) => /unknown flag: --allow-escape-sequences/.test(String(error?.stderr || error?.message || ''));

/** 合并提交的标题里的 PR 号（「Merge pull request #238…」） */
export const prOfTitle = (title = '') => {
  const m = /#(\d+)/.exec(title);
  return m ? Number(m[1]) : null;
};

/** 漏检台账（docs/VERIFICATION.md 第 6 节）里提到过的 PR 号 */
export function ledgerRefs(markdown = '') {
  const start = markdown.search(/^## 6\. /m);
  if (start < 0) return new Set();
  const rest = markdown.slice(start + 1);
  const end = rest.search(/^## /m);
  const section = end < 0 ? rest : rest.slice(0, end);
  return new Set([...section.matchAll(/#(\d+)/g)].map((m) => Number(m[1])));
}

/**
 * 合并那一刻最后一个提交上的 CI：green 全过了 · early 还没出结论就合并了 · red 有没过的 · none 没有 CI
 * （检查没取到的不进这个函数，记成 unknown）
 * checkRuns：最后一个提交上的检查（只看 GitHub Actions 的）
 */
export function mergeState(pull, checkRuns = []) {
  const ci = checkRuns.filter((c) => (c.app?.slug ?? 'github-actions') === 'github-actions');
  if (!ci.length) return 'none';
  // 合并那一刻的样子：只看合并以前开始的，同名的只看最后一次——
  // 重跑过的看重跑那次；「线范围」这类每来一个事件就顶掉上一次的，被顶掉（取消）的那次不算；合并以后才又跑的不算
  // （和合并同一秒才开始的是合并这个动作带起来的，也不算）
  const atMerge = latestByName(ci.filter((c) => !c.started_at || c.started_at < pull.merged_at));
  // 一项都还没开始就合并了、最后一次被取消了没人再跑、合并时还没跑完：都是没出结论
  if (!atMerge.length || atMerge.some((c) => c.status !== 'completed' || c.conclusion === 'cancelled' || (c.completed_at ?? '') > pull.merged_at)) return 'early';
  return atMerge.every((c) => GREEN.has(c.conclusion)) ? 'green' : 'red';
}

/** 同名的检查只留最后开始的那一次（开始时间一样的看编号） */
export function latestByName(checkRuns = []) {
  const latest = new Map();
  for (const c of checkRuns) {
    const prev = latest.get(c.name);
    const [a, b] = [c.started_at ?? '', prev?.started_at ?? ''];
    if (!prev || a > b || (a === b && (c.id ?? 0) > (prev.id ?? 0))) latest.set(c.name, c);
  }
  return [...latest.values()];
}

/** PR 说明里 verify 那一行：pass ✓ · fail ✗ · blocked 受阻未测 · skip 不用起应用 · none 没贴 */
export function verifyState(body = '') {
  const m = /验证（verify）：\s*(✓|✗|受阻未测|不用起应用)/.exec(body ?? '');
  return m ? { '✓': 'pass', '✗': 'fail', 受阻未测: 'blocked', 不用起应用: 'skip' }[m[1]] : 'none';
}

/** 可靠性清单在这批 PR 上的表现。prFiles：[{ number, files: [{ path, patch, status }] }] */
export function checklistStats(prFiles, items = RELIABILITY) {
  const hits = new Map(items.map((i) => [i.id, 0]));
  const perPr = [];
  for (const pr of prFiles) {
    const matched = matchItems(pr.files, items);
    perPr.push(matched.length);
    for (const m of matched) hits.set(m.item.id, hits.get(m.item.id) + 1);
  }
  const n = prFiles.length;
  const sorted = [...perPr].sort((a, b) => a - b);
  const byId = new Map(items.map((i) => [i.id, i]));
  const ranked = [...hits].map(([id, count]) => ({ id, title: byId.get(id).title, count })).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  return {
    prs: n,
    mean: n ? Math.round((perPr.reduce((a, b) => a + b, 0) / n) * 10) / 10 : 0,
    median: n ? sorted[Math.floor((n - 1) / 2)] : 0,
    max: n ? sorted[n - 1] : 0,
    top: ranked.filter((r) => r.count > 0).slice(0, 5),
    noisy: n >= NOISY_MIN ? ranked.filter((r) => r.count / n > NOISY_SHARE) : [],
    silent: ranked.filter((r) => r.count === 0).map((r) => r.id),
  };
}

/**
 * 工作流自己坏了没有：同一个工作流的同一种触发事件，最近连着 3 次以上跑完的都没成功（跳过、取消的不算）就报。
 * runs：[{ name, path, event, status, conclusion, created_at }]，新的在前
 */
export function workflowHealth(runs = []) {
  const groups = new Map();
  for (const r of runs) {
    if (r.status !== 'completed' || r.conclusion === 'skipped' || r.conclusion === 'cancelled') continue;
    const key = `${r.path}|${r.event}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const broken = [];
  for (const list of groups.values()) {
    let streak = 0;
    while (streak < list.length && list[streak].conclusion !== 'success') streak += 1;
    if (streak >= 3)
      broken.push({ name: list[0].name, path: list[0].path, event: list[0].event, streak, all: streak === list.length, conclusion: list[0].conclusion, since: list[streak - 1].created_at });
  }
  return broken.sort((a, b) => b.streak - a.streak);
}

/** 一处红了很多条时只列前几条（一个迁移坏了能带红十几条用例，全列出来没法读） */
export const MAX_UNITS = 3;
export const someUnits = (units = []) => `${units.slice(0, MAX_UNITS).join('、')}${units.length > MAX_UNITS ? ` 等 ${units.length} 条` : ''}`;

const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const day = (iso) => (iso ?? '').slice(0, 10);

/** 把各部分的数字合成一份记分卡（纯数据），并列出「该做的事」 */
export function buildScorecard({ since, until, runs = [], pulls = null, workflows = [], ledger = new Set(), quick = false, logs = { asked: 0, missed: 0, reason: '' } }) {
  const count = (kind) => runs.filter((r) => r.kind === kind).length;
  const concluded = runs.filter((r) => ['first', 'rerun', 'recancel', 'failed'].includes(r.kind));
  const main = {
    total: concluded.length,
    first: count('first'),
    rerun: count('rerun'),
    recancel: count('recancel'),
    failed: count('failed'),
    cancelled: count('cancelled'),
    running: count('running'),
  };

  // 哪一项最常红：重跑才过的（不稳定）与没过的（漏检或没人重跑）分开数
  const unstable = new Map();
  for (const r of runs.filter((x) => x.kind === 'rerun')) for (const u of new Set(r.units ?? [])) unstable.set(u, (unstable.get(u) ?? 0) + 1);
  const flaky = [...unstable].map(([unit, times]) => ({ unit, times })).sort((a, b) => b.times - a.times || a.unit.localeCompare(b.unit));
  const escapes = runs.filter((r) => r.kind === 'failed').map((r) => ({ pr: r.pr, sha: r.sha, at: r.at, units: [...new Set(r.units ?? [])], recorded: r.pr !== null && ledger.has(r.pr) }));

  const todo = [];
  // 记分卡自己读不到日志：下面「哪条用例」就都是空的，先修这个
  if (logs.missed) todo.push(`修记分卡：没过的 job 的日志 ${logs.asked} 份里有 ${logs.missed} 份没取到（${logs.reason || '没有报错内容'}）——下面写「${LOG_MISSED}」的读不出是哪条用例`);
  // 日志没取到的那几项不知道是不是同一条用例，不当成「同一条用例两次」
  for (const f of flaky.filter((x) => x.times >= 2 && !x.unit.endsWith(`（${LOG_MISSED}）`))) todo.push(`当缺陷修掉（规则 ④，不靠重跑过关）：${f.unit}——这段时间在 main 上 ${f.times} 次靠重跑才过`);
  // 规则 ⑥ 生效以前红的只列出来，不算欠账
  for (const e of escapes.filter((x) => !x.recorded && x.at >= RULES_SINCE))
    todo.push(`补一样能拦住同类的东西并记进漏检台账（规则 ⑥）：${e.pr ? `#${e.pr}` : e.sha.slice(0, 8)} 合进 main 以后红在 ${someUnits(e.units) || '（没取到是哪一项）'}`);
  const broken = workflowHealth(workflows);
  for (const w of broken)
    todo.push(
      `修工作流：「${w.name}」的 ${w.event} 事件最近连着 ${w.streak}${w.all ? ' 次以上' : ' 次'}没成功（${w.conclusion}，${w.all ? '至少' : ''}从 ${day(w.since)} 起）——它只报告不拦，坏了不会有人被拦住`,
    );

  let merge = null;
  let verify = null;
  let reviews = null;
  let checklist = null;
  if (pulls) {
    const early = pulls.filter((p) => p.merge === 'early').map((p) => p.number);
    const red = pulls.filter((p) => p.merge === 'red').map((p) => p.number);
    const stateCount = (state) => pulls.filter((p) => p.merge === state).length;
    merge = { total: pulls.length, green: stateCount('green'), early, red, none: stateCount('none'), unknown: stateCount('unknown') };
    // 规则生效以后合并的才算欠账，以前的只列在下面
    const ruledNumbers = new Set(pulls.filter((p) => p.mergedAt >= RULES_SINCE).map((p) => p.number));
    const owed = (numbers) => numbers.filter((n) => ruledNumbers.has(n));
    if (owed(early).length) todo.push(`没等 CI 出结论就合并了（规则 ④）：${prList(owed(early))}——回头看一眼 main 上那次全量过了没有`);
    if (owed(red).length) todo.push(`最后一个提交上 CI 有没过的就合并了：${prList(owed(red))}`);

    const ruled = pulls.filter((p) => p.createdAt >= RULES_SINCE);
    const states = (s) => ruled.filter((p) => p.verify === s).length;
    verify = { total: ruled.length, pass: states('pass'), fail: states('fail'), blocked: states('blocked'), skip: states('skip'), none: ruled.filter((p) => p.verify === 'none').map((p) => p.number) };

    const rounds = pulls.filter((p) => p.rounds !== null);
    const over = rounds.filter((p) => p.rounds > MAX_ROUNDS).map((p) => ({ number: p.number, rounds: p.rounds }));
    reviews = { total: rounds.length, mean: rounds.length ? Math.round((rounds.reduce((a, p) => a + p.rounds, 0) / rounds.length) * 10) / 10 : 0, over };
    for (const o of over.filter((x) => ruledNumbers.has(x.number))) todo.push(`审查超过 ${MAX_ROUNDS} 轮（docs/REVIEW.md 的硬上限）：#${o.number} 审了 ${o.rounds} 轮`);

    checklist = checklistStats(pulls.filter((p) => p.files).map((p) => ({ number: p.number, files: p.files })));
    for (const n of checklist.noisy) todo.push(`收紧触发条件（太吵的清单没人看）：${n.id} ${n.title} 命中了 ${n.count}/${checklist.prs} 个 PR`);
  }

  return { since, until, quick, main, firstPassRate: main.total ? main.first / main.total : null, flaky, escapes, broken, merge, verify, reviews, checklist, logs, todo };
}

/** 趋势里的一行 */
export const historyEntry = (card) => ({
  until: day(card.until),
  days: Math.round((Date.parse(card.until) - Date.parse(card.since)) / 86_400_000),
  runs: card.main.total,
  first: card.main.first,
  rerun: card.main.rerun,
  failed: card.main.failed,
  todo: card.todo.length,
});

/** 从上一期的 Issue 正文里取出趋势，接上这一期（同一天重跑只留最后一次），最多留 HISTORY_KEEP 期 */
export function mergeHistory(previousBody, entry) {
  let history = [];
  const m = /<!-- yuzu-scorecard-history:(\[.*?\]) -->/s.exec(previousBody ?? '');
  if (m) {
    try {
      history = JSON.parse(m[1]);
    } catch {
      history = [];
    }
  }
  return [...history.filter((h) => h.until !== entry.until), entry].slice(-HISTORY_KEEP);
}

/** 远端地址里的「所有者/仓库」（https://github.com/a/b.git、git@github.com:a/b.git、代理地址 …/git/a/b 都认） */
export const repoOfRemote = (url = '') => /([\w.-]+\/[\w.-]+?)(?:\.git)?\s*$/.exec(url)?.[1] ?? '';

const prList = (numbers) => numbers.map((n) => `#${n}`).join('、');

/** 记分卡的 Markdown（终端、CI 摘要、Issue 正文都用它） */
export function renderScorecard(card, history = []) {
  const m = card.main;
  const lines = [
    MARKER,
    `## 验证记分卡（${day(card.since)} 至 ${day(card.until)}）`,
    '',
    '从 GitHub 上实际发生的事算出来（`npm run scorecard`，说明见 docs/VERIFICATION.md 第 9 节）。只报告，不拦任何东西。',
    '',
    '### 该做的事',
    '',
    ...(card.todo.length ? card.todo.map((t) => `- [ ] ${t}`) : ['没有。']),
    '',
    '### main 的 CI',
    '',
    `出了结论的 ${m.total} 次：一次过 ${m.first}（${pct(m.first, m.total)}）、第一次有失败重跑才过 ${m.rerun}、第一次被取消重跑通过 ${m.recancel}、没过 ${m.failed}；另有取消 ${m.cancelled}、还在跑 ${m.running}。`,
  ];
  if (card.flaky.length) lines.push('', '靠重跑才过的（同一项出现两次就当缺陷修）：', '', ...card.flaky.slice(0, 10).map((f) => `- ${f.unit}：${f.times} 次`));
  if (card.escapes.length)
    lines.push(
      '',
      'PR 上没拦住、合进 main 才红的：',
      '',
      ...card.escapes.map(
        (e) =>
          `- ${e.pr ? `#${e.pr}` : e.sha.slice(0, 8)}（${day(e.at)}）：${someUnits(e.units) || '没取到是哪一项'}——台账${e.recorded ? '记了' : e.at >= RULES_SINCE ? '**还没记**' : '没记（规则 ⑥ 生效以前）'}`,
      ),
    );
  lines.push('', '### 工作流自己', '');
  lines.push(
    ...(card.broken.length
      ? card.broken.map((w) => `- 「${w.name}」的 ${w.event} 事件：最近连着 ${w.streak}${w.all ? ' 次以上' : ' 次'}没成功（${w.conclusion}，${w.all ? '至少' : ''}从 ${day(w.since)} 起）`)
      : ['各工作流最近都有成功的。']),
  );
  if (card.merge) {
    const g = card.merge;
    lines.push(
      '',
      '### 合并',
      '',
      `合进 main 的 PR ${g.total} 个：最后一个提交上 CI 全过再合并的 ${g.green} 个${g.early.length ? `、没等出结论的 ${prList(g.early)}` : ''}${g.red.length ? `、有没过的 ${prList(g.red)}` : ''}${g.none ? `、没有 CI 的 ${g.none} 个` : ''}${g.unknown ? `、检查没取到的 ${g.unknown} 个` : ''}。`,
    );
    const r = card.reviews;
    lines.push(
      `Codex 审查：${r.total} 个 PR 平均 ${r.mean} 轮${r.over.length ? `，超过 ${MAX_ROUNDS} 轮的 ${r.over.map((o) => `#${o.number}（${o.rounds} 轮）`).join('、')}` : `，没有超过 ${MAX_ROUNDS} 轮的`}。`,
    );
    const v = card.verify;
    lines.push(
      v.total
        ? `verify 那一行（${day(RULES_SINCE)} 以后开的 ${v.total} 个 PR）：✓ ${v.pass}、✗ ${v.fail}、受阻未测 ${v.blocked}、不用起应用 ${v.skip}、没贴 ${v.none.length}${v.none.length ? `（${prList(v.none.slice(0, 15))}${v.none.length > 15 ? ' 等' : ''}）` : ''}。`
        : `verify 那一行：这段时间没有 ${day(RULES_SINCE)} 以后开的 PR。`,
    );
    const c = card.checklist;
    lines.push('', '### 可靠性清单', '', `在这 ${c.prs} 个 PR 上回放：平均每个 PR 命中 ${c.mean} 条（中位数 ${c.median}、最多 ${c.max}）。`);
    if (c.top.length) lines.push(`命中最多的：${c.top.map((t) => `${t.id} ${t.title}（${t.count}）`).join('、')}。`);
    if (c.silent.length) lines.push(`这段时间一次没命中的 ${c.silent.length} 条：${c.silent.join('、')}（时间短的不说明问题；连着几期都不命中的看看触发条件是不是写死了）。`);
  } else lines.push('', '（`--quick`：没有逐个 PR 取数据，合并、审查、verify、清单这几部分没算。）');
  if (history.length) {
    lines.push('', '### 趋势', '', '| 截至 | 天数 | main 出结论 | 一次过 | 重跑才过 | 没过 | 该做的事 |', '| --- | --- | --- | --- | --- | --- | --- |');
    for (const h of history) lines.push(`| ${h.until} | ${h.days} | ${h.runs} | ${h.first}（${pct(h.first, h.runs)}） | ${h.rerun} | ${h.failed} | ${h.todo} |`);
    lines.push('', `<!-- yuzu-scorecard-history:${JSON.stringify(history)} -->`);
  }
  return lines.join('\n');
}

// ───────────────────────── GitHub（只读） ─────────────────────────

function gh(args, input) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, input, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
}
const api = (path) => JSON.parse(gh(['api', path]));
const tryApi = (path, fallback) => {
  try {
    return api(path);
  } catch {
    return fallback;
  }
};
/** gh 认不认 --allow-escape-sequences：null 还没试过 */
let escapeFlag = null;
/**
 * 取一段原样的文本（job 的日志，带终端颜色码）。新版 gh 见到颜色码默认不肯输出（the response contains terminal escape sequences），
 * 要加 --allow-escape-sequences；老版 gh 不认这个参数（unknown flag）。先带着试，不认就记住、以后不带。
 */
function ghText(path) {
  if (escapeFlag !== false)
    try {
      const out = gh(['api', '--allow-escape-sequences', path]);
      escapeFlag = true;
      return out;
    } catch (e) {
      if (escapeFlag === true || !needsPlainRetry(e)) throw e;
      escapeFlag = false;
    }
  return gh(['api', path]);
}
/** 取一段文本（job 的日志）；取不到返回 null，原因交给 onError */
const tryText = (path, onError = () => {}) => {
  try {
    return ghText(path);
  } catch (e) {
    onError(errorLine(e));
    return null;
  }
};
/** 一页一页取（不用 --paginate：有的环境里它取完第一页就停）。pick：从一页的结果里拿出数组；keep：返回 false 就不再往后取 */
function pages(path, { pick = (x) => x, keep = () => true, max = 20 } = {}) {
  const out = [];
  for (let page = 1; page <= max; page += 1) {
    const items = pick(api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`));
    out.push(...items);
    if (items.length < 100 || !keep(items)) break;
  }
  return out;
}

function collect(repo, since, { quick }) {
  const note = (text) => process.stderr.write(`${text}\n`);
  const date = since.slice(0, 10);

  note(`取 main 的 CI（${date} 起）…`);
  const logs = { asked: 0, missed: 0, reason: '' };
  const mainRuns = pages(`repos/${repo}/actions/workflows/ci.yml/runs?branch=main&event=push&created=%3E%3D${date}`, { pick: (x) => x.workflow_runs }).filter((r) => r.created_at >= since);
  const runs = mainRuns.map((run) => {
    const rerun = (run.run_attempt ?? 1) > 1;
    const needJobs = rerun || (run.status === 'completed' && run.conclusion !== 'success' && run.conclusion !== 'cancelled');
    // 重跑过的看第一次跑的；没过的看最后一次
    const jobs = needJobs ? tryApi(`repos/${repo}/actions/runs/${run.id}${rerun ? '/attempts/1' : ''}/jobs?per_page=100`, { jobs: [] }).jobs : [];
    const units = failedJobs(jobs).flatMap((job) => {
      logs.asked += 1;
      const log = tryText(`repos/${repo}/actions/jobs/${job.id}/logs`, (reason) => {
        logs.missed += 1;
        logs.reason ||= reason;
      });
      return failureUnits(job, log);
    });
    return { kind: classifyRun(run, jobs), sha: run.head_sha, at: run.created_at, pr: prOfTitle(run.display_title), units };
  });
  if (logs.missed) note(`⚠ 没过的 job 的日志 ${logs.asked} 份里有 ${logs.missed} 份没取到：${logs.reason || '没有报错内容'}`);

  note('取各工作流最近的运行…');
  const workflows = tryApi(`repos/${repo}/actions/workflows?per_page=100`, { workflows: [] })
    .workflows.filter((w) => w.state === 'active' && w.path.startsWith('.github/workflows/'))
    .flatMap((w) =>
      tryApi(`repos/${repo}/actions/workflows/${w.id}/runs?per_page=100`, { workflow_runs: [] }).workflow_runs.map((r) => ({
        name: w.name,
        path: w.path,
        event: r.event,
        status: r.status,
        conclusion: r.conclusion,
        created_at: r.created_at,
      })),
    );

  let pulls = null;
  if (!quick) {
    const merged = pages(`repos/${repo}/pulls?state=closed&base=main&sort=updated&direction=desc`, { keep: (items) => items[items.length - 1].updated_at >= since })
      .filter((p) => p.merged_at && p.merged_at >= since)
      .sort((x, y) => (x.merged_at < y.merged_at ? 1 : -1));
    note(`逐个取这段时间合并的 ${merged.length} 个 PR（检查、改动、审查）…`);
    const missedChecks = { count: 0, reason: '' };
    pulls = merged.map((p, index) => {
      // filter=all：重跑过的连以前那几次一起要（默认只给每一项的最后一次，合并以后才重跑的就看不出合并那一刻是红的）
      const checkRuns = () => pages(`repos/${repo}/commits/${p.head.sha}/check-runs?filter=all`, { pick: (x) => x.check_runs, max: 5 });
      let checks = null;
      try {
        checks = checkRuns();
      } catch {
        // 接口偶尔失败一次：再取一次；还取不到的单记「检查没取到」，不混进「没有 CI 的」
        try {
          checks = checkRuns();
        } catch (e) {
          missedChecks.count += 1;
          missedChecks.reason ||= errorLine(e);
        }
      }
      let files = null;
      let rounds = null;
      if (index < DETAIL_PULLS)
        try {
          files = pages(`repos/${repo}/pulls/${p.number}/files`).map((f) => ({ path: f.filename, status: f.status, patch: f.patch }));
          rounds = countRounds({ reviews: pages(`repos/${repo}/pulls/${p.number}/reviews`), comments: pages(`repos/${repo}/issues/${p.number}/comments`), draft: false }).outcomes.length;
        } catch {
          // 取不到的这一个 PR 不算进清单与审查两部分
        }
      return { number: p.number, createdAt: p.created_at, mergedAt: p.merged_at, merge: checks ? mergeState(p, checks) : 'unknown', verify: verifyState(p.body), rounds, files };
    });
    if (missedChecks.count) note(`⚠ ${missedChecks.count} 个 PR 的检查没取到：${missedChecks.reason || '没有报错内容'}`);
  }
  return { runs, workflows, pulls, logs };
}

function main() {
  const argv = process.argv.slice(2);
  const arg = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);
  const days = Number(arg('--days', DEFAULT_DAYS));
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    console.error('✗ --days 写 1 到 90 的整数');
    process.exit(2);
  }
  const repo = arg('--repo', process.env.GITHUB_REPOSITORY ?? '') || repoOfRemote(execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: ROOT, encoding: 'utf8' }));
  if (!repo) {
    console.error('✗ 认不出是哪个仓库：加 --repo 所有者/仓库');
    process.exit(2);
  }
  const until = new Date();
  const since = new Date(until.getTime() - days * 86_400_000).toISOString();
  const quick = argv.includes('--quick');
  let ledger = new Set();
  try {
    ledger = ledgerRefs(readFileSync(resolve(ROOT, 'docs/VERIFICATION.md'), 'utf8'));
  } catch {
    // 没有这份文档（只检出了 scripts）：台账当空的
  }
  const card = buildScorecard({ since, until: until.toISOString(), quick, ledger, ...collect(repo, since, { quick }) });
  if (argv.includes('--json')) return console.log(JSON.stringify(card, null, 2));
  if (!argv.includes('--post')) return console.log(renderScorecard(card));

  // 更新那一条 Issue（没有就开一条）；趋势从上一期的正文里接上
  const existing = pages(`repos/${repo}/issues?state=open&sort=updated&direction=desc`, { max: 3 }).find((i) => !i.pull_request && (i.body ?? '').includes(MARKER));
  const body = renderScorecard(card, mergeHistory(existing?.body, historyEntry(card)));
  if (existing) gh(['api', '-X', 'PATCH', `repos/${repo}/issues/${existing.number}`, '--input', '-'], JSON.stringify({ body }));
  else gh(['api', '-X', 'POST', `repos/${repo}/issues`, '--input', '-'], JSON.stringify({ title: ISSUE_TITLE, body }));
  console.log(body);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
