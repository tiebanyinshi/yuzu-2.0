#!/usr/bin/env node
// 进化线的开工检查（店主 2026-12-11，docs/EVOLUTION.md「七道闸」第一道、docs/PENDING_DECISIONS.md JH6）：
// 「要保证后续执行绝对不能犯低级错误，比如代码和规则都不是最新的这类问题」。每个进化线会话开工先跑它，不过就停。
// 来由：统筹会话 2026-12-12 实测，本机的 origin/main 记录停在 v8.4.88，fetch 以后才是 v8.4.108——不 fetch 就开工，读的规则和代码都是旧的。
//
// 用法：npm run evolve:preflight -- --mode sense|dev [--quota-7d 0.42 --quota-5h 0.1 --resets-at 1765591200] [--rules-since <SHA>]
//       加 --before-push：推送前复检，只跑代码新鲜、规则新鲜、迁移号三项
//       加 --only rules：只跑规则新鲜一项（CI 的「规则新鲜（进化线）」用它：带「进化」标签的 PR 规则文件落后 main 就不过，E4）
//       加 --offline：不连网（不 fetch、不读 GitHub），连网的几项写「未查」，不算通过
//       加 --json / --markdown：机器可读的结果 / 能直接贴到台账 #441 的一段
// 退出码：0 全部通过；1 有 ✗；2 没有 ✗ 但有「未查」的项（不算通过）。！只提醒、不拦。

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ciVerdict } from './merge-pr.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');
export const REPO = 'tiebanyinshi/yuzu-2.0';
/** 进化线的台账（落地队列、每轮记录）；加了 PAUSE_LABEL 标签进化线全停 */
export const LEDGER_ISSUE = 441;
export const PAUSE_LABEL = '进化暂停';
export const EVOLVE_LABEL = '进化';
/** 迁移号登记（AGENTS.md「开发约定」：新迁移号先在这里评论占号） */
export const MIGRATION_ISSUE = 384;
/** 除了 AGENTS.md「按任务去哪看」链接到的，规则文件还有这几份 */
export const EXTRA_RULE_FILES = ['AGENTS.md', 'docs/EVOLUTION.md', '.claude/skills/yuzu-evolve/SKILL.md'];
const MIGRATIONS_DIR = 'src/server/migrations/';
/** 只看 HEAD 往上几个机器人的版本号提交找 CI 结论（直接合并以后 release-tag.yml 写的版本号提交带 [skip ci]，自己没有 CI） */
const RELEASE_COMMIT_RE = /^chore\(release\): v\d+\.\d+\.\d+\b/;

const MARK = { ok: '✓', fail: '✗', warn: '！', skip: '－' };

// ───────────────────────── 额度档位（docs/EVOLUTION.md「额度档位」） ─────────────────────────

/**
 * 按额度读数算「允许同时开几个开发会话」。u7 / u5 是 7 天、5 小时窗口的已用比例（0–1），resetsAt 是 7 天窗口重置的秒级时间戳。
 * 档位：7 天 <50% 2 个；50%–70% 1 个；70%–90% 0 个（只跑感知）；≥90% 全停。5 小时 ≥80% 开发等它过去（0 个）。
 * 离重置不到 24 小时、7 天窗口还剩一半以上（已用 ≤50%）的多开 1 个。
 * 返回 { allowed, stop, wait5h, bonus, reason }。
 */
export function quotaTier({ u7, u5 = null, resetsAt = null, nowSec }) {
  if (!(typeof u7 === 'number' && u7 >= 0 && u7 <= 1)) throw new Error(`7 天窗口读数不对：${u7}（要 0–1 的小数）`);
  if (u5 !== null && !(typeof u5 === 'number' && u5 >= 0 && u5 <= 1)) throw new Error(`5 小时窗口读数不对：${u5}（要 0–1 的小数）`);
  const pct = (x) => `${Math.round(x * 1000) / 10}%`;
  if (u7 >= 0.9) return { allowed: 0, stop: true, wait5h: false, bonus: 0, reason: `7 天窗口已用 ${pct(u7)} ≥ 90%：全停` };
  let allowed = u7 < 0.5 ? 2 : u7 < 0.7 ? 1 : 0;
  let reason = `7 天窗口已用 ${pct(u7)}：${u7 < 0.5 ? '<50%，最多 2 个' : u7 < 0.7 ? '50%–70%，最多 1 个' : '70%–90%，不开开发会话、只跑感知'}`;
  let bonus = 0;
  if (resetsAt !== null && allowed > 0 && u7 <= 0.5) {
    const left = resetsAt - nowSec;
    if (left > 0 && left < 24 * 3600) {
      bonus = 1;
      allowed += 1;
      reason += `；离重置不到 24 小时、还剩一半以上，多开 1 个`;
    }
  }
  if (u5 !== null && u5 >= 0.8) {
    return { allowed: 0, stop: false, wait5h: true, bonus: 0, reason: `${reason}；但 5 小时窗口已用 ${pct(u5)} ≥ 80%：开发等它过去` };
  }
  return { allowed, stop: false, wait5h: false, bonus, reason };
}

// ───────────────────────── 规则文件与指纹 ─────────────────────────

/** AGENTS.md「按任务去哪看」一节链接到的仓库内 .md（加上 EXTRA_RULE_FILES），排好序、去重 */
export function ruleFilesFromAgents(agentsMd) {
  const lines = agentsMd.split('\n');
  const start = lines.findIndex((l) => /^##\s+按任务去哪看/.test(l));
  if (start < 0) throw new Error('AGENTS.md 里找不到「按任务去哪看」一节：规则文件清单从那里来，不手抄');
  const files = new Set(EXTRA_RULE_FILES);
  for (let i = start + 1; i < lines.length && !/^##\s/.test(lines[i]); i++) {
    for (const m of lines[i].matchAll(/\]\(\s*<?([^)\s>]+)>?\s*\)/g)) {
      const target = m[1].split('#')[0];
      if (!target || /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/)/i.test(target)) continue;
      if (!target.endsWith('.md')) continue;
      const norm = posix.normalize(target);
      if (norm.startsWith('..')) continue;
      files.add(norm);
    }
  }
  return [...files].sort();
}

/** 规则指纹：按路径排序后对「路径 + 内容」算 sha256。entries = [{ path, content }]（content 为 null 表示这个提交上没有这份文件） */
export function rulesFingerprint(entries) {
  const hash = createHash('sha256');
  for (const e of [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    hash.update(`${e.path}\0${e.content === null ? '\u0001缺' : e.content}\0`);
  }
  return hash.digest('hex');
}

// ───────────────────────── 迁移号占号 ─────────────────────────

/**
 * 从 #384 的评论里读出占过的号。comments = [{ body }]，按发表先后。「占 `664`–`665`」「占 `983`」算占；
 * 「放回 `985`–`989`」把号放回去（之后别人还能再占）。返回 Set<number>。
 */
export function claimedMigrationNumbers(comments) {
  const claimed = new Set();
  const ranges = (text, verb) => {
    const out = [];
    const re = new RegExp(`${verb}\\s*\`(\\d{3})\`(?:\\s*[–—~-]\\s*\`(\\d{3})\`)?`, 'g');
    for (const m of text.matchAll(re)) {
      const a = Number(m[1]);
      const b = m[2] ? Number(m[2]) : a;
      for (let n = Math.min(a, b); n <= Math.max(a, b); n++) out.push(n);
    }
    return out;
  };
  for (const c of comments) {
    const body = String(c.body ?? '');
    for (const n of ranges(body, '占')) claimed.add(n);
    for (const n of ranges(body, '放回')) claimed.delete(n);
  }
  return claimed;
}

/** 新增迁移文件的编号：只认 src/server/migrations/NNN_*.sql */
export function migrationNumbers(paths) {
  const out = [];
  for (const p of paths) {
    if (!p.startsWith(MIGRATIONS_DIR)) continue;
    const m = /^(\d{3})_[^/]*\.sql$/.exec(p.slice(MIGRATIONS_DIR.length));
    if (m) out.push({ path: p, num: Number(m[1]) });
  }
  return out;
}

// ───────────────────────── 依赖 ─────────────────────────

/** Node 版本满不满足 engines（只认 package.json 里用到的 >=X[.Y[.Z]] 写法；别的写法当成不认识，报出来） */
export function nodeSatisfies(range, version) {
  const m = /^\s*>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?\s*$/.exec(String(range ?? ''));
  if (!m) return { ok: false, reason: `不认识 engines.node 的写法「${range}」` };
  const want = [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
  const have = String(version).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((have[i] ?? 0) > want[i]) return { ok: true };
    if ((have[i] ?? 0) < want[i]) return { ok: false, reason: `Node ${version} 不满足 ${range}` };
  }
  return { ok: true };
}

/** package-lock.json 与 npm 装好以后写的 node_modules/.package-lock.json 对不对得上：lock 要求装、没装或版本不同的，多装了 lock 里没有的 */
export function lockMismatches(lock, installed) {
  const want = lock?.packages ?? {};
  const have = installed?.packages ?? {};
  const out = [];
  for (const [key, v] of Object.entries(want)) {
    if (!key.startsWith('node_modules/') && !key.includes('/node_modules/')) continue;
    const h = have[key];
    if (!h) {
      if (!v.optional) out.push(`${key.replace(/^node_modules\//, '')} 没装`);
    } else if (h.version !== v.version) out.push(`${key.replace(/^node_modules\//, '')} 装的是 ${h.version}，lock 要 ${v.version}`);
  }
  for (const key of Object.keys(have)) if (!(key in want)) out.push(`${key.replace(/^node_modules\//, '')} lock 里没有`);
  return out;
}

// ───────────────────────── 跑一遍 ─────────────────────────

/** 默认的外部调用：git、gh、读文件。用例换成自己的（临时 git 仓、假的 GitHub） */
export function defaultDeps(cwd = ROOT) {
  // 规则文件里有好几百 KB 的（PENDING_DECISIONS.md），默认 1 MB 的输出上限不够用：超了会被当成「读不到」
  const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 }).trimEnd();
  const tryGit = (args) => {
    try {
      return { ok: true, out: git(args) };
    } catch (e) {
      return { ok: false, out: '', err: String(e.stderr || e.message).trim() };
    }
  };
  const gh = (path) => JSON.parse(execFileSync('gh', ['api', path], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }));
  /** 分页读完（每页 100 条；--paginate 会悄悄停在第一页，见 CLAUDE 环境说明） */
  const ghAll = (path) => {
    const all = [];
    for (let page = 1; page <= 50; page++) {
      const sep = path.includes('?') ? '&' : '?';
      const batch = gh(`${path}${sep}per_page=100&page=${page}`);
      all.push(...batch);
      if (batch.length < 100) break;
    }
    return all;
  };
  const read = (rel) => {
    const p = resolve(cwd, rel);
    return existsSync(p) ? readFileSync(p, 'utf8') : null;
  };
  return { git, tryGit, gh, ghAll, read, nowSec: () => Math.floor(Date.now() / 1000), nodeVersion: process.version };
}

/** 各项检查的名字（顺序就是打印的顺序） */
export const CHECKS = {
  code: '代码新鲜',
  rules: '规则新鲜',
  deps: '依赖',
  mainCi: 'main 状态',
  migrations: '迁移号',
  openPrs: '进化线开着的 PR',
  quota: '额度',
  pause: '暂停',
};
export const BEFORE_PUSH_CHECKS = ['code', 'rules', 'migrations'];
/** 落后 main 的规则文件怎么修（开工检查与 CI 的「规则新鲜（进化线）」共用这一句） */
export const RULES_FIX = '修法：git fetch origin main && git merge origin/main（推过的分支不改写历史），读完这几份再推送';

/**
 * 跑开工检查。opts = { mode: 'sense'|'dev', beforePush, offline, only, quota7d, quota5h, resetsAt, rulesSince }。
 * only = 只跑这几项（CHECKS 的键）；给了就不看 beforePush 的默认三项。
 * 返回 { mode, beforePush, offline, mainBefore, mainAfter, branch, head, fingerprint, ruleFiles, rulesSinceFiles, tier, checks, exitCode }。
 */
export function runPreflight(opts, deps = defaultDeps()) {
  const mode = opts.mode ?? 'sense';
  if (!['sense', 'dev'].includes(mode)) throw new Error(`--mode 只能是 sense 或 dev，收到「${mode}」`);
  if (opts.only) for (const k of opts.only) if (!(k in CHECKS)) throw new Error(`--only 不认识「${k}」，只能是 ${Object.keys(CHECKS).join('、')}`);
  const wanted = opts.only?.length ? opts.only : opts.beforePush ? BEFORE_PUSH_CHECKS : Object.keys(CHECKS);
  const checks = [];
  const add = (key, status, detail) => checks.push({ key, name: CHECKS[key], status, detail });
  const res = { mode, beforePush: !!opts.beforePush, offline: !!opts.offline, only: opts.only?.length ? [...opts.only] : null, checks };

  // ── 代码新鲜（fetch 总要做：后面几项都取 origin/main） ──
  const before = deps.tryGit(['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main']);
  res.mainBefore = before.ok ? before.out : null;
  let fetched = false;
  let fetchErr = null;
  if (!opts.offline) {
    const f = deps.tryGit(['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
    fetched = f.ok;
    if (!f.ok) fetchErr = f.err;
  }
  const after = deps.tryGit(['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main']);
  res.mainAfter = after.ok ? after.out : null;
  res.head = deps.tryGit(['rev-parse', 'HEAD']).out || null;
  res.branch = deps.tryGit(['rev-parse', '--abbrev-ref', 'HEAD']).out || null;
  const main = res.mainAfter;
  const short = (s) => (s ? s.slice(0, 7) : '（没有）');
  if (wanted.includes('code')) {
    const notes = [];
    if (res.mainBefore && main && res.mainBefore !== main) notes.push(`本机记录过期：${short(res.mainBefore)} → ${short(main)}`);
    if (!main) add('code', 'fail', `本机没有 origin/main${fetchErr ? `（fetch 失败：${fetchErr.split('\n')[0]}）` : ''}`);
    else if (!opts.offline && !fetched) add('code', 'fail', `git fetch origin main 失败：${(fetchErr ?? '').split('\n')[0]}——拿不到最新 main 不开工`);
    else {
      const contains = deps.tryGit(['merge-base', '--is-ancestor', main, 'HEAD']).ok;
      if (!contains) {
        const own = Number(deps.tryGit(['rev-list', '--count', `${main}..HEAD`]).out || 0);
        const behind = Number(deps.tryGit(['rev-list', '--count', `HEAD..${main}`]).out || 0);
        const fix =
          own > 0
            ? `本分支有 ${own} 个自己的提交：git merge origin/main（推过的分支不改写历史）`
            : `本分支没有自己的提交：git switch -C ${res.branch && res.branch !== 'HEAD' ? res.branch : '<分支>'} origin/main`;
        add('code', 'fail', [...notes, `HEAD ${short(res.head)} 落后 origin/main ${short(main)} ${behind} 个提交。${fix}`].join('；'));
      } else if (opts.offline) {
        add('code', 'skip', [...notes, `没有 fetch（--offline），只核对了本机记录：HEAD 包含本机的 origin/main ${short(main)}`].join('；'));
      } else add('code', 'ok', [...notes, `HEAD ${short(res.head)} 包含最新 origin/main ${short(main)}`].join('；'));
    }
  }

  // ── 规则新鲜 ──
  if (!wanted.includes('rules')) {
    // 不跑
  } else if (!opts.offline && !fetched && !wanted.includes('code')) {
    add('rules', 'fail', `git fetch origin main 失败：${(fetchErr ?? '').split('\n')[0]}——拿不到最新 main，核对不了规则`);
  } else if (main) {
    const showMain = (path) => {
      const r = deps.tryGit(['show', `${main}:${path}`]);
      if (r.ok) return r.out;
      // 读不出来的只有「这个提交上没有这份文件」才当成缺；别的原因（输出太大、仓库坏了）直接报错，不当成缺
      if (deps.tryGit(['cat-file', '-e', `${main}:${path}`]).ok) throw new Error(`读不出 origin/main 上的 ${path}：${r.err}`);
      return null;
    };
    const agentsMain = showMain('AGENTS.md');
    if (agentsMain === null) add('rules', 'fail', 'origin/main 上读不到 AGENTS.md');
    else {
      const files = ruleFilesFromAgents(agentsMain);
      res.ruleFiles = files;
      const entries = files.map((path) => ({ path, content: showMain(path) }));
      res.fingerprint = rulesFingerprint(entries);
      const branchChanged = new Set(
        deps
          .tryGit(['diff', '--name-only', `${main}...HEAD`])
          .out.split('\n')
          .filter(Boolean),
      );
      const dirty = new Set(
        deps
          .tryGit(['status', '--porcelain', '--untracked-files=all'])
          .out.split('\n')
          .filter(Boolean)
          .map((l) => l.slice(3).replace(/^.* -> /, '')),
      );
      // 分叉以后 main 上改过的规则文件：本分支也改了它也算落后（本分支那份里没有 main 后来加的）
      const mainChanged = new Set(
        deps
          .tryGit(['diff', '--name-only', `HEAD...${main}`, '--', ...files])
          .out.split('\n')
          .filter(Boolean),
      );
      const mine = [];
      const stale = [];
      for (const e of entries) {
        const local = deps.read(e.path);
        // git show 会去掉末尾换行（trimEnd），这里比的时候也一样去掉
        const same = (local === null && e.content === null) || (local !== null && e.content !== null && local.trimEnd() === e.content.trimEnd());
        if (same) continue;
        if ((branchChanged.has(e.path) || dirty.has(e.path)) && !mainChanged.has(e.path)) mine.push(e.path);
        else stale.push(e.path);
      }
      const missing = entries.filter((e) => e.content === null).map((e) => e.path);
      const fp = `指纹 ${res.fingerprint.slice(0, 12)}（${files.length} 份，取 origin/main ${short(main)}）`;
      const extra = [];
      if (missing.length) extra.push(`origin/main 上还没有：${missing.join('、')}`);
      if (mine.length) extra.push(`本分支改动：${mine.join('、')}`);
      if (stale.length) add('rules', 'fail', [`${fp}`, `这几份落后 origin/main（main 上改过、本分支还是旧的）：${stale.join('、')}`, RULES_FIX, ...extra].join('；'));
      else add('rules', mine.length || missing.length ? 'warn' : 'ok', [fp, ...extra].join('；'));
      if (opts.rulesSince) {
        const r = deps.tryGit(['diff', '--name-only', opts.rulesSince, main, '--', ...files]);
        if (!r.ok) add('rules', 'fail', `--rules-since ${opts.rulesSince}：本机找不到这个提交（先 fetch；台账里记的是完整 SHA 吗）`);
        else {
          res.rulesSinceFiles = r.out.split('\n').filter(Boolean);
          add(
            'rules',
            res.rulesSinceFiles.length ? 'warn' : 'ok',
            res.rulesSinceFiles.length
              ? `从 ${short(opts.rulesSince)} 到 ${short(main)} 改过的规则文件，必须读完：${res.rulesSinceFiles.join('、')}`
              : `从 ${short(opts.rulesSince)} 到 ${short(main)} 规则文件没有改过`,
          );
        }
      }
    }
  } else add('rules', 'fail', '没有 origin/main，核对不了规则');

  // ── 依赖 ──
  if (wanted.includes('deps')) {
    const pkg = JSON.parse(deps.read('package.json') ?? '{}');
    const node = nodeSatisfies(pkg.engines?.node, deps.nodeVersion);
    const lockText = deps.read('package-lock.json');
    const installedText = deps.read('node_modules/.package-lock.json');
    if (!node.ok) add('deps', 'fail', node.reason);
    else if (!lockText) add('deps', 'fail', '没有 package-lock.json');
    else if (!installedText) add('deps', 'fail', '没装依赖（node_modules/.package-lock.json 不存在）：npm ci');
    else {
      const diff = lockMismatches(JSON.parse(lockText), JSON.parse(installedText));
      if (diff.length) add('deps', 'fail', `node_modules 与 package-lock.json 不一致（${diff.length} 处，如 ${diff.slice(0, 3).join('；')}）：npm ci`);
      else add('deps', 'ok', `Node ${deps.nodeVersion} 满足 ${pkg.engines?.node}；node_modules 与 package-lock.json 一致`);
    }
  }

  // ── main 状态 ──
  if (wanted.includes('mainCi')) {
    if (opts.offline || !main) add('mainCi', 'skip', opts.offline ? '未查（--offline）' : '未查（没有 origin/main）');
    else {
      try {
        let sha = main;
        let verdict = null;
        for (let hop = 0; hop < 4; hop++) {
          verdict = ciVerdict(deps.gh(`repos/${REPO}/commits/${sha}/check-runs?per_page=100`).check_runs ?? []);
          if (verdict) break;
          const msg = deps.tryGit(['log', '-1', '--format=%s', sha]).out;
          if (!RELEASE_COMMIT_RE.test(msg)) break;
          sha = deps.tryGit(['rev-parse', `${sha}^`]).out;
        }
        const at = sha === main ? short(main) : `${short(main)}（版本号提交，看的是它下面的 ${short(sha)}）`;
        if (!verdict) add('mainCi', 'warn', `main ${at} 上还没有「CI 结论」`);
        else if (verdict.status !== 'completed') add('mainCi', 'warn', `main ${at} 的「${verdict.name}」还在跑`);
        else if (verdict.conclusion === 'success') add('mainCi', 'ok', `main ${at} 的「${verdict.name}」通过`);
        else add('mainCi', 'fail', `main 红了，只许修 main：${at} 的「${verdict.name}」${verdict.conclusion}${verdict.html_url ? `（${verdict.html_url}）` : ''}`);
      } catch (e) {
        add('mainCi', 'fail', `读不到 main 的 CI：${String(e.message).split('\n')[0]}`);
      }
    }
  }

  // ── 迁移号 ──
  if (!wanted.includes('migrations')) {
    // 不跑
  } else if (main) {
    const added = deps
      .tryGit(['diff', '--name-only', '--diff-filter=A', `${main}...HEAD`, '--', MIGRATIONS_DIR])
      .out.split('\n')
      .filter(Boolean);
    const untracked = deps.tryGit(['ls-files', '--others', '--exclude-standard', '--', MIGRATIONS_DIR]).out.split('\n').filter(Boolean);
    const found = migrationNumbers([...new Set([...added, ...untracked])]);
    if (!found.length) add('migrations', 'ok', '本分支没有新增迁移');
    else if (opts.offline) add('migrations', 'skip', `未查（--offline）：新增 ${found.map((f) => f.num).join('、')}`);
    else {
      try {
        const claimed = claimedMigrationNumbers(deps.ghAll(`repos/${REPO}/issues/${MIGRATION_ISSUE}/comments`));
        const missing = found.filter((f) => !claimed.has(f.num));
        if (missing.length) add('migrations', 'fail', `没在 #${MIGRATION_ISSUE} 占号：${missing.map((f) => f.path).join('、')}——先评论占号（格式见 #${MIGRATION_ISSUE} 正文）`);
        else add('migrations', 'ok', `新增 ${found.map((f) => f.num).join('、')} 都在 #${MIGRATION_ISSUE} 占过号`);
      } catch (e) {
        add('migrations', 'fail', `读不到 #${MIGRATION_ISSUE} 的评论：${String(e.message).split('\n')[0]}`);
      }
    }
  } else add('migrations', 'fail', '没有 origin/main，核对不了新增的迁移');

  // ── 额度（先算，开着的 PR 要用） ──
  let tier = null;
  if (wanted.includes('quota')) {
    const has7 = typeof opts.quota7d === 'number';
    if (!has7) {
      if (opts.quota5h !== undefined || opts.resetsAt !== undefined) add('quota', 'fail', '传了 5 小时读数或重置时间，却没传 --quota-7d');
      else if (mode === 'dev') add('quota', 'fail', '没有额度读数不开工：--quota-7d、--quota-5h、--resets-at 从平台读（yuzu-evolve skill 第 1 步）');
      else add('quota', 'warn', '没传额度读数，没算档位（感知会话也应该传，派开发会话要用）');
    } else {
      try {
        tier = quotaTier({ u7: opts.quota7d, u5: opts.quota5h ?? null, resetsAt: opts.resetsAt ?? null, nowSec: deps.nowSec() });
        res.tier = tier;
        const line = `${tier.reason}；允许同时开 ${tier.allowed} 个开发会话`;
        if (tier.stop) add('quota', 'fail', line);
        else if (mode === 'dev' && tier.allowed === 0) add('quota', 'fail', `${line}，这个开发会话不该开`);
        else if (tier.wait5h) add('quota', 'warn', line);
        else add('quota', 'ok', line);
      } catch (e) {
        add('quota', 'fail', e.message);
      }
    }
  }

  // ── 进化线开着的 PR（只在开发会话查） ──
  if (wanted.includes('openPrs') && mode === 'dev') {
    if (opts.offline) add('openPrs', 'skip', '未查（--offline）');
    else if (!tier) add('openPrs', 'fail', '没有额度档位，算不了能开几个');
    else {
      try {
        const prs = deps.ghAll(`repos/${REPO}/pulls?state=open`).filter((p) => (p.labels ?? []).some((l) => l.name === EVOLVE_LABEL));
        const others = prs.filter((p) => p.head?.ref !== res.branch);
        const list = others.map((p) => `#${p.number}`).join('、') || '无';
        if (others.length >= tier.allowed) add('openPrs', 'fail', `别的会话开着 ${others.length} 个（${list}），档位只许同时 ${tier.allowed} 个：这个会话不开工`);
        else add('openPrs', 'ok', `别的会话开着 ${others.length} 个（${list}），档位许 ${tier.allowed} 个`);
      } catch (e) {
        add('openPrs', 'fail', `读不到开着的 PR：${String(e.message).split('\n')[0]}`);
      }
    }
  }

  // ── 暂停 ──
  if (wanted.includes('pause')) {
    if (opts.offline) add('pause', 'skip', '未查（--offline）');
    else {
      try {
        const issue = deps.gh(`repos/${REPO}/issues/${LEDGER_ISSUE}`);
        const labels = (issue.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name));
        if (labels.includes(PAUSE_LABEL)) add('pause', 'fail', `台账 #${LEDGER_ISSUE} 带「${PAUSE_LABEL}」标签：进化线全停`);
        else add('pause', 'ok', `台账 #${LEDGER_ISSUE} 没有「${PAUSE_LABEL}」标签`);
      } catch (e) {
        add('pause', 'fail', `读不到台账 #${LEDGER_ISSUE}：${String(e.message).split('\n')[0]}`);
      }
    }
  }

  const order = Object.keys(CHECKS);
  checks.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  res.exitCode = checks.some((c) => c.status === 'fail') ? 1 : checks.some((c) => c.status === 'skip') ? 2 : 0;
  return res;
}

// ───────────────────────── 输出 ─────────────────────────

function verdictLine(res) {
  if (res.exitCode === 0) return '✓ 开工检查通过';
  if (res.exitCode === 1) return `✗ 开工检查没过（${res.checks.filter((c) => c.status === 'fail').length} 项）：照上面的原因处理，不开工`;
  return `－ 开工检查没有 ✗，但有 ${res.checks.filter((c) => c.status === 'skip').length} 项未查：不算通过`;
}

export function formatText(res) {
  const head = `进化线开工检查 · ${res.only ? `只查 ${res.only.map((k) => CHECKS[k]).join('、')}` : res.beforePush ? '推送前复检' : `模式 ${res.mode}`}${res.offline ? ' · 不连网' : ''} · 分支 ${res.branch ?? '?'} · HEAD ${(res.head ?? '').slice(0, 7)}`;
  return [head, ...res.checks.map((c) => `${MARK[c.status]} ${c.name}：${c.detail}`), verdictLine(res)].join('\n');
}

export function formatMarkdown(res, date = new Date()) {
  const bj = new Date(date.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');
  return [
    `**开工检查** · ${bj}（北京时间）· ${res.beforePush ? '推送前复检' : `模式 \`${res.mode}\``} · main \`${res.mainAfter ?? '（没有）'}\`${res.fingerprint ? ` · 规则指纹 \`${res.fingerprint.slice(0, 12)}\`` : ''}`,
    '',
    ...res.checks.map((c) => `- ${MARK[c.status]} ${c.name}：${c.detail}`),
    '',
    verdictLine(res),
  ].join('\n');
}

/** 解析命令行参数 */
export function parseArgs(argv) {
  const opts = { mode: 'sense' };
  const num = (flag, v) => {
    const n = Number(v);
    if (v === undefined || v === '' || !Number.isFinite(n)) throw new Error(`${flag} 要一个数，收到「${v ?? ''}」`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const [flag, inline] = a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
    const value = () => (inline !== undefined ? inline : argv[++i]);
    if (flag === '--mode') opts.mode = value();
    else if (flag === '--before-push') opts.beforePush = true;
    else if (flag === '--offline') opts.offline = true;
    else if (flag === '--json') opts.json = true;
    else if (flag === '--markdown') opts.markdown = true;
    else if (flag === '--quota-7d') opts.quota7d = num(flag, value());
    else if (flag === '--quota-5h') opts.quota5h = num(flag, value());
    else if (flag === '--resets-at') opts.resetsAt = num(flag, value());
    else if (flag === '--rules-since') opts.rulesSince = value();
    else if (flag === '--only') {
      const v = value();
      if (!v) throw new Error('--only 要写查哪几项，如 --only rules');
      opts.only = v
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
    } else throw new Error(`不认识的参数「${a}」`);
  }
  return opts;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`✗ ${e.message}`);
    process.exit(1);
  }
  const res = runPreflight(opts);
  if (opts.json) console.log(JSON.stringify(res, null, 2));
  else if (opts.markdown) console.log(formatMarkdown(res));
  else console.log(formatText(res));
  process.exit(res.exitCode);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (e) {
    console.error(`✗ ${e.message}`);
    process.exit(1);
  }
}
