#!/usr/bin/env node
// 合并列车（docs/MERGE_FLOW.md 第 3.2 节；店主 2026-12-10 定走 A 自建）。
//
// main 不再由各个 PR 一个一个推着走，而是一班一班走：
//   上车  PR 自己的 CI 过了以后加「上车」标签（node scripts/merge-pr.mjs <PR 号> --queue）；
//   编组  在最新的 main 上依次用合并提交合进这一班的 PR（最多 6 个）；变更记录碎片并进 CHANGELOG.md；
//         要递增版本号的再加一个版本号提交（和 release-tag.yml 同一套判断）；
//   全量  整班的候选提交推到 train/<编号>，在它上面派发一次全量 CI；
//   到站  通过了，把 main 快进到候选提交、连同版本标签一次原子推送；PR 由 GitHub 自动记为已合并，分支删掉；
//   拆半  没通过，把这一班对半拆开各跑一次，直到找出是哪个 PR，把它请下车（摘标签、留言），别的照常到站。
// 各会话不用再追着 main 反复合并、反复等 CI：PR 落后 main 没关系，只要和 main 没有文本冲突，列车在最新的 main 上替它合、替它测。
//
// 安全上的几条（.github/workflows/merge-train.yml 在 pull_request_target 上跑，令牌能写仓库）：
//   · 这个脚本只从 main 检出来跑，不执行 PR 分支里的任何代码：对 PR 只做 git 的取回、合并与读文件；版本号用 main 上已经载入的函数算；
//   · main 只做快进、不强推；推不上去（有人直接合并了）就在新的 main 上重新编组、重新跑全量；
//   · 改到 .github/workflows/ 的 PR 列车带不了（GitHub 不许工作流令牌推工作流文件的改动），请下车、留言改用直接合并；
//   · 候选提交的全量 CI 在 ci.yml 里跑，令牌只读，与原来 main 上的推送后全量一样。
//
// 用法：
//   node scripts/ci/merge-train.mjs run                              发车（工作流用；MAX_BATCH、DRY_RUN、TRAIN_RUN_ID 从环境读）
//   node scripts/ci/merge-train.mjs check-candidate <ref> <起点 SHA>  ci.yml 的列车模式：核对候选提交确实是从这个起点编出来的

import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRAIN_LABEL, ciVerdict } from '../merge-pr.mjs';
import { applyVersionToPackageStrings, computeNextPatchVersion, parseSemver, shouldAutoBump } from './next-release.mjs';

export const TRAIN = {
  label: TRAIN_LABEL,
  /** 只给修 main 红了、线上故障的 PR：排到这一班最前面 */
  priorityLabel: '插队',
  maxBatch: 6,
  baseBranch: 'main',
  branchPrefix: 'train/',
  ciWorkflow: 'ci.yml',
  trainWorkflow: 'merge-train.yml',
  /** 候选提交的全量 CI 里必须有这一项并且通过（名字由 ci.yml 的 result job 定） */
  fullVerdictJob: 'CI 结论（全量）',
  fragmentsDir: 'changelog.d',
  changelog: 'CHANGELOG.md',
  botName: 'github-actions[bot]',
  botEmail: '41898282+github-actions[bot]@users.noreply.github.com',
};

const SHA_RE = /^[0-9a-f]{40}$/;
const WORKFLOW_DIR = '.github/workflows/';

// ───────────────────────── 纯函数 ─────────────────────────

/** 排队：插队的在前，其余按加「上车」标签的先后；同时的按 PR 号 */
export function orderQueue(entries) {
  return [...entries].sort((a, b) => {
    if (Boolean(a.priority) !== Boolean(b.priority)) return a.priority ? -1 : 1;
    const ta = String(a.labeledAt ?? '');
    const tb = String(b.labeledAt ?? '');
    if (ta !== tb) return ta < tb ? -1 : 1;
    return a.number - b.number;
  });
}

/** 这个 PR 现在不能上车的原因；空数组表示可以 */
export function boardingBlockers({ pr, checkRuns, repo, baseBranch = TRAIN.baseBranch }) {
  const reasons = [];
  if (pr.state !== 'open' || pr.merged) return [`PR 不是开着的（${pr.merged ? '已合并' : pr.state}）`];
  if (pr.draft) reasons.push('PR 还是草稿：先改成待审，等完整 CI 过了再上车');
  if (pr.base?.ref !== baseBranch) reasons.push(`目标分支是 ${pr.base?.ref}，列车只开往 ${baseBranch}`);
  if (pr.head?.repo?.full_name !== repo) reasons.push('分支不在本仓库（列车只接本仓库的分支）');
  const v = ciVerdict(checkRuns ?? []);
  if (!v) reasons.push('最后一个提交上没有非草稿的「CI 结论」（按改动挑选 / 全量）：等 PR 自己的 CI 过了再上车');
  else if (v.status !== 'completed') reasons.push(`「${v.name}」还没出结论：出了结论再上车`);
  else if (v.conclusion !== 'success') reasons.push(`「${v.name}」是 ${v.conclusion}：修好、CI 过了再上车`);
  return reasons;
}

/** 对半拆：前一半不少于后一半 */
export function splitBatch(prs) {
  const mid = Math.ceil(prs.length / 2);
  return [prs.slice(0, mid), prs.slice(mid)];
}

/** 合并提交的标题照 GitHub 的写法（脚本与人都按「Merge pull request #号」找合并提交） */
export function mergeMessage(pr) {
  const from = `${pr.head?.repo?.full_name?.split('/')[0] ?? ''}/${pr.head?.ref ?? ''}`;
  return `Merge pull request #${pr.number} from ${from}\n\n${String(pr.title ?? '').trim()}`;
}

export const touchesWorkflows = (files) => files.some((f) => f.startsWith(WORKFLOW_DIR));

/** 候选提交上的全量 CI 算不算通过：整次运行成功，而且确实是全量（有「CI 结论（全量）」并且通过） */
export function ciPassed(run, jobs) {
  const failed = (jobs ?? []).filter((j) => j.status === 'completed' && !['success', 'skipped', 'neutral'].includes(j.conclusion)).map((j) => j.name);
  if (!run || run.status !== 'completed') return { ok: false, reason: 'CI 没有跑完', failed };
  if (run.conclusion !== 'success') return { ok: false, reason: `CI 是 ${run.conclusion}`, failed };
  const verdict = (jobs ?? []).find((j) => j.name === TRAIN.fullVerdictJob);
  if (!verdict || verdict.conclusion !== 'success') return { ok: false, reason: `这次 CI 里没有通过的「${TRAIN.fullVerdictJob}」（不是全量）`, failed };
  return { ok: true, reason: '', failed: [] };
}

/** 碎片文件名里的 PR 号（changelog.d/123.md → 123；别的名字排在最后） */
const fragmentNumber = (name) => {
  const m = /^(\d+)(?:[-_.].*)?\.md$/.exec(name);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
};

/**
 * 把变更记录碎片并进 CHANGELOG.md。
 * fragments = [{ name, text }]；order = 这一班里 PR 的先后（越后合进来的越靠上，和原来「新的写在最上面」一样）；
 * version 有就把小标题写成「## vX.Y.Z · 标题」，没有（这一班不出版本）写「## 下一版 · 标题」。
 * shipped = { 碎片文件名: 版本号 }：直接合并的 PR 留下的碎片已经随某个版本发出去了，小标题写那个版本，
 * 不写这一班的（2026-12-10 第一班列车：#386 已随 v8.4.75 发出，并进来时写成了「下一版」）；排在这一班的下面，新的版本在上。
 * 碎片的第一行要是「## 标题」；不是的原样放进去、前面补一个小标题，不丢内容。
 */
export function assembleChangelog(changelog, fragments, { version = '', order = [], shipped = {} } = {}) {
  const usable = fragments.filter((f) => f.text.trim());
  if (!usable.length) return changelog;
  const versionOf = (f) => (Object.hasOwn(shipped, f.name) ? shipped[f.name] : version);
  // 这一班的 PR 在最上面（后合进来的在上）；然后是直接合并留下、还没发出去的（跟这一班的版本）；最后是已经发出去的
  const rank = (f) => {
    const i = order.indexOf(fragmentNumber(f.name));
    if (i >= 0) return order.length - i;
    return order.length + (Object.hasOwn(shipped, f.name) ? 2 : 1);
  };
  const newerFirst = (a, b) => {
    const [x, y] = [parseSemver(versionOf(a)), parseSemver(versionOf(b))];
    return x && y ? y[0] - x[0] || y[1] - x[1] || y[2] - x[2] : 0;
  };
  const sorted = [...usable].sort((a, b) => rank(a) - rank(b) || newerFirst(a, b) || fragmentNumber(a.name) - fragmentNumber(b.name) || (a.name < b.name ? -1 : 1));
  const sections = sorted.map((f) => {
    const prefix = versionOf(f) ? `v${versionOf(f)}` : '下一版';
    const text = f.text.replace(/\r\n/g, '\n').trim();
    const m = /^## +(.+)$/m.exec(text.split('\n')[0]);
    if (!m) return `## ${prefix} · #${fragmentNumber(f.name) === Number.MAX_SAFE_INTEGER ? f.name : fragmentNumber(f.name)}\n\n${text}`;
    const title = m[1].replace(/^(?:下一版|v\d+\.\d+\.\d+)\s*·\s*/, '').trim();
    return `## ${prefix} · ${title}${text.slice(text.indexOf('\n') >= 0 ? text.indexOf('\n') : text.length)}`;
  });
  const body = sections.join('\n\n');
  const lines = changelog.replace(/\r\n/g, '\n').split('\n');
  const titleAt = lines.findIndex((l) => l.startsWith('# '));
  if (titleAt < 0) return `${body}\n\n${changelog.replace(/^\n+/, '')}`;
  const head = lines.slice(0, titleAt + 1).join('\n');
  const rest = lines
    .slice(titleAt + 1)
    .join('\n')
    .replace(/^\n+/, '');
  return `${head}\n\n${body}\n\n${rest}`;
}

/** 版本号提交的说明 */
export function releaseCommitMessage(tag, { prs, reason, base, trainId }) {
  const list = prs.map((p) => `#${p.number}`).join(' ');
  return [
    `chore(release): ${tag} [skip ci]`,
    '',
    `合并列车 ${trainId}：在 main 提交 ${base} 上合进 ${list || '（没有 PR）'}，递增末位版本号并打标。依据：${reason}。`,
    '全量 CI 跑在这个提交上，通过以后 main 快进到这里。',
  ].join('\n');
}

// ───────────────────────── git ─────────────────────────

/** 绑定到一个工作目录的 git：成功返回输出，失败抛错；tryGit 不抛、返回 { ok, out, err } */
export function gitAt(cwd) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
  const git = (args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git.try = (args) => {
    const r = spawnSync('git', args, { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
  };
  git.cwd = cwd;
  return git;
}

/**
 * 列车自己要读写的几个文件（两个版本号文件、CHANGELOG.md、changelog.d/ 下的碎片）在 HEAD 里是不是都是普通文件。
 * 返回不是的那些路径：符号链接、子模块、目录位置上放了别的东西——照着读写会碰到工作目录以外的文件
 * （运行机上有工作流令牌），所以带着这种东西的 PR 不带。
 */
export function oddTrainFiles(git) {
  return git(['ls-tree', '-r', 'HEAD', '--', 'package.json', 'package-lock.json', TRAIN.changelog, TRAIN.fragmentsDir])
    .split('\n')
    .filter((l) => l && !/^100(?:644|755) blob /.test(l))
    .map((l) => l.split('\t')[1] ?? l);
}

/**
 * 编组：从 baseSha 起依次合进 prs。不执行 PR 的代码，只取回、比对、合并。
 * 返回 { merged, conflicts: [{ pr, files }], workflows: [pr], odd: [{ pr, files }], moved: [pr], already: [pr], head }
 */
export function assemble({ git, baseSha, prs }) {
  git(['checkout', '--quiet', '--force', '--detach', baseSha]); // --force：上一次编组没提交的改动（算版本号算到一半出错）不带过来
  const out = { merged: [], conflicts: [], workflows: [], odd: [], moved: [], already: [] };
  for (const pr of prs) {
    const fetched = git.try(['fetch', '--quiet', '--no-tags', 'origin', `refs/pull/${pr.number}/head`]);
    const sha = fetched.ok ? git(['rev-parse', '--verify', 'FETCH_HEAD^{commit}']) : '';
    if (sha !== pr.head.sha) {
      out.moved.push(pr);
      continue;
    }
    if (git.try(['merge-base', '--is-ancestor', sha, 'HEAD']).ok) {
      out.already.push(pr);
      continue;
    }
    const files = git(['diff', '--name-only', `HEAD...${sha}`])
      .split('\n')
      .filter(Boolean);
    if (touchesWorkflows(files)) {
      out.workflows.push(pr);
      continue;
    }
    const before = git(['rev-parse', 'HEAD']);
    const merged = git.try(['merge', '--no-ff', '--no-edit', '-m', mergeMessage(pr), sha]);
    if (!merged.ok) {
      const unmerged = git.try(['diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean);
      git.try(['merge', '--abort']);
      git(['reset', '--quiet', '--hard', 'HEAD']);
      out.conflicts.push({ pr, files: unmerged });
      continue;
    }
    const odd = oddTrainFiles(git);
    if (odd.length) {
      git(['reset', '--quiet', '--hard', before]);
      out.odd.push({ pr, files: odd });
      continue;
    }
    out.merged.push(pr);
  }
  out.head = git(['rev-parse', 'HEAD']);
  return out;
}

/** 候选提交里的变更记录碎片（README.md 是说明，不算） */
export function readFragments(dir) {
  const folder = join(dir, TRAIN.fragmentsDir);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((n) => n.endsWith('.md') && n.toLowerCase() !== 'readme.md')
    .sort()
    .map((name) => ({ name, text: readFileSync(join(folder, name), 'utf8') }));
}

/**
 * 起点（main）上已经有的碎片——直接合并的 PR 留下的——各自是随哪个版本发出去的：从新到旧看版本标签的树里有没有这个文件，
 * 一直有到哪个标签为止，最早的那个就是它发出去的版本。还没有哪个标签带着它的不在结果里（跟这一班的版本号走）。
 * 返回 { 碎片文件名: 'X.Y.Z' }。
 */
export function shippedVersions({ git, baseSha, names }) {
  const out = {};
  const present = names.filter((name) => git.try(['cat-file', '-e', `${baseSha}:${TRAIN.fragmentsDir}/${name}`]).ok);
  if (!present.length) return out;
  const tags = git(['tag', '--merged', baseSha, '--sort=-v:refname', '--list', 'v[0-9]*'])
    .split('\n')
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
  for (const name of present) {
    for (const tag of tags) {
      if (!git.try(['cat-file', '-e', `${tag}:${TRAIN.fragmentsDir}/${name}`]).ok) break;
      out[name] = tag.slice(1);
    }
  }
  return out;
}

/**
 * 版本号与变更记录：在编好组的工作目录上决定这一班出不出版本、出哪个，并把该提交的提交好。
 * 判断与 release-tag.yml 一样：package.json 的版本号还没打过标（PR 自己升了中版本）就直接用它；打过了就看距上一个标签
 * 有没有会进镜像的改动，有就递增末位。remoteTags 是远端已有的版本标签名（以远端为准，本地可能有没推上去的）。
 * 返回 { tag, version, bumped, reason, committed }；tag 为空表示这一班不出版本。
 */
export function prepareRelease({ git, remoteTags, prs, baseSha, trainId }) {
  const dir = git.cwd;
  const pkgPath = join(dir, 'package.json');
  const lockPath = join(dir, 'package-lock.json');
  const have = JSON.parse(readFileSync(pkgPath, 'utf8')).version;
  // 标签名直接用它拼，所以只认原样的三段数字（parseSemver 会放过前面的 v 与空白）
  if (typeof have !== 'string' || !/^\d+\.\d+\.\d+$/.test(have) || !parseSemver(have)) throw new Error(`package.json 的版本号不合规矩：${JSON.stringify(have)}`);
  const result = { tag: '', version: '', bumped: false, reason: '', committed: false };

  if (!remoteTags.includes(`v${have}`)) {
    result.tag = `v${have}`;
    result.version = have;
    result.reason = 'PR 已指定版本号';
  } else {
    const lastTag = git(['tag', '--merged', 'HEAD', '--sort=-v:refname', '--list', 'v[0-9]*']).split('\n').filter(Boolean)[0] ?? '';
    const range = lastTag ? `${lastTag}..HEAD` : `${baseSha}..HEAD`;
    const changedFiles = git(['diff', '--name-only', range]).split('\n').filter(Boolean);
    const packageContents = {};
    for (const f of ['package.json', 'package-lock.json']) {
      if (!changedFiles.includes(f)) continue;
      const base = git.try(['show', `${lastTag || baseSha}:${f}`]);
      const head = git.try(['show', `HEAD:${f}`]);
      packageContents[f] = { base: base.ok ? `${base.out}\n` : null, head: head.ok ? `${head.out}\n` : null };
    }
    const decision = shouldAutoBump({
      latestCommitMessage: git(['log', '-1', '--format=%B', 'HEAD']),
      rangeCommitMessages: git(['log', '--format=%B', range]),
      changedFiles,
      packageContents,
    });
    result.reason = decision.reason;
    if (decision.bump) {
      const next = computeNextPatchVersion(have, remoteTags);
      const { nextPkg, nextLock } = applyVersionToPackageStrings(readFileSync(pkgPath, 'utf8'), readFileSync(lockPath, 'utf8'), next);
      writeFileSync(pkgPath, nextPkg);
      writeFileSync(lockPath, nextLock);
      result.tag = `v${next}`;
      result.version = next;
      result.bumped = true;
    }
  }

  // 变更记录碎片：有就并进 CHANGELOG.md、删掉碎片
  const fragments = readFragments(dir);
  const changelogPath = join(dir, TRAIN.changelog);
  if (fragments.length && existsSync(changelogPath)) {
    const before = readFileSync(changelogPath, 'utf8');
    const shipped = shippedVersions({ git, baseSha, names: fragments.map((f) => f.name) });
    const after = assembleChangelog(before, fragments, { version: result.version, order: prs.map((p) => p.number), shipped });
    if (after !== before) writeFileSync(changelogPath, after);
    for (const f of fragments) git(['rm', '--quiet', '-f', '--', `${TRAIN.fragmentsDir}/${f.name}`]);
    git(['add', '--', TRAIN.changelog]);
  }
  if (result.bumped) git(['add', '--', 'package.json', 'package-lock.json']);

  const staged = git(['diff', '--cached', '--name-only']).split('\n').filter(Boolean);
  const allowed = (f) => f === 'package.json' || f === 'package-lock.json' || f === TRAIN.changelog || f.startsWith(`${TRAIN.fragmentsDir}/`);
  const stray = staged.filter((f) => !allowed(f));
  if (stray.length) throw new Error(`版本号提交里混进了不该有的文件：${stray.join('、')}`);
  if (staged.length) {
    const message = result.bumped
      ? releaseCommitMessage(result.tag, { prs, reason: result.reason, base: baseSha, trainId })
      : `docs(changelog): 并入变更记录碎片 ${prs.map((p) => `#${p.number}`).join(' ')} [skip ci]\n\n合并列车 ${trainId}：这一班不递增版本号（${result.reason || '没有会进镜像的改动'}）。`;
    git(['commit', '--quiet', '-m', message]);
    result.committed = true;
  }
  if (result.tag) {
    git.try(['tag', '-d', result.tag]);
    git(['tag', '-a', result.tag, '-m', `柚子 yuzu ${result.tag}`, 'HEAD']);
  }
  return result;
}

// ───────────────────────── GitHub 接口 ─────────────────────────

/** 用 gh 调 REST 接口；用例里换成假的 */
export function githubApi(repo) {
  const gh = (args, { json = true } = {}) => {
    const out = execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    return json ? (out.trim() ? JSON.parse(out) : null) : out;
  };
  const soft = (fn) => {
    try {
      return fn();
    } catch {
      return null;
    }
  };
  const paged = (path, pick = (x) => x, max = 10) => {
    const all = [];
    for (let page = 1; page <= max; page++) {
      const items = pick(gh([`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`]));
      all.push(...items);
      if (items.length < 100) break;
    }
    return all;
  };
  return {
    queue: (label) =>
      paged(`repos/${repo}/issues?state=open&labels=${encodeURIComponent(label)}`)
        .filter((i) => i.pull_request)
        .map((i) => ({ number: i.number, labels: i.labels.map((l) => l.name) })),
    pr: (number) => gh([`repos/${repo}/pulls/${number}`]),
    labeledAt: (number, label) => {
      const events = soft(() => paged(`repos/${repo}/issues/${number}/events`)) ?? [];
      const hits = events.filter((e) => e.event === 'labeled' && e.label?.name === label);
      return hits.length ? hits[hits.length - 1].created_at : '';
    },
    checkRuns: (sha) => paged(`repos/${repo}/commits/${sha}/check-runs`, (x) => x.check_runs),
    removeLabel: (number, label) => soft(() => gh(['-X', 'DELETE', `repos/${repo}/issues/${number}/labels/${encodeURIComponent(label)}`])),
    comment: (number, body) => soft(() => gh(['-X', 'POST', `repos/${repo}/issues/${number}/comments`, '-f', `body=${body}`])),
    dispatch: (workflow, ref, inputs = {}) =>
      gh(['-X', 'POST', `repos/${repo}/actions/workflows/${workflow}/dispatches`, '-f', `ref=${ref}`, ...Object.entries(inputs).flatMap(([k, v]) => ['-f', `inputs[${k}]=${v}`])], { json: false }),
    findRun: (workflow, branch, sha) =>
      gh([`repos/${repo}/actions/workflows/${workflow}/runs?event=workflow_dispatch&branch=${encodeURIComponent(branch)}&per_page=20`]).workflow_runs.find((r) => r.head_sha === sha) ?? null,
    run: (id) => gh([`repos/${repo}/actions/runs/${id}`]),
    runJobs: (id) => paged(`repos/${repo}/actions/runs/${id}/jobs`, (x) => x.jobs),
    cancelRun: (id) => soft(() => gh(['-X', 'POST', `repos/${repo}/actions/runs/${id}/cancel`], { json: false })),
    deleteBranch: (branch) => soft(() => gh(['-X', 'DELETE', `repos/${repo}/git/refs/heads/${branch}`], { json: false })),
    branchSha: (branch) => soft(() => gh([`repos/${repo}/git/ref/heads/${branch}`]))?.object?.sha ?? '',
  };
}

/** 列车留言的落款：是脚本自动留的，不是哪个 AI 会话写的 */
const SIGN = '\n\n---\n_合并列车自动留言（`scripts/ci/merge-train.mjs`，规则见 `docs/MERGE_FLOW.md` 第 3.2 节）_';
const say = (text) => `【合并列车】${text}${SIGN}`;

// 轮询时发现组合已失效就提前重编。到站前仍对全部 PR 做最后一次核对。
function riderChanged(old, pr, cfg) {
  return pr.state !== 'open' || pr.draft || pr.base.ref !== cfg.baseBranch || pr.head.sha !== old.head.sha || !pr.labels.some((l) => l.name === cfg.label);
}

// ───────────────────────── 一班车 ─────────────────────────

/**
 * 跑一次：编组 → 全量 → 到站。返回 { outcome, ... }：
 *   landed 到站了；failed 全量 CI 没过（调用的一方决定拆半还是请下车）；stale main 动了或有人下车，重新来；
 *   empty 这几个 PR 一个也没编进去；error 列车自己出了问题（不怪 PR）。
 */
export async function attempt(ctx, wanted) {
  const { api, git, cfg, log, sleep } = ctx;
  ctx.seq = (ctx.seq ?? 0) + 1;
  const trainId = `${ctx.runId}-${ctx.seq}`;
  const branch = `${cfg.branchPrefix}${trainId}`;

  // 1. 上车的人还在不在：PR 开着、标签还在、头提交没动、CI 是绿的
  const prs = [];
  for (const old of wanted) {
    if (ctx.bounced.includes(old.number)) continue; // 这一趟里已经请下车的（标签没摘掉也不再带）
    const pr = api.pr(old.number);
    const labels = (pr.labels ?? []).map((l) => l.name);
    if (pr.merged || pr.state !== 'open') {
      api.removeLabel(pr.number, cfg.label);
      continue;
    }
    if (!labels.includes(cfg.label)) {
      log(`#${pr.number} 的「${cfg.label}」标签摘掉了，这一班不带它`);
      continue;
    }
    const reasons = boardingBlockers({ pr, checkRuns: api.checkRuns(pr.head.sha), repo: ctx.repo, baseBranch: cfg.baseBranch });
    if (reasons.length) {
      bounce(ctx, pr, `现在不能上车：\n${reasons.map((r) => `- ${r}`).join('\n')}\n\n好了以后重新加「${cfg.label}」标签（\`node scripts/merge-pr.mjs ${pr.number} --queue\`）。`);
      continue;
    }
    prs.push(pr);
  }
  if (!prs.length) return { outcome: 'empty' };

  // 2. 编组
  git(['fetch', '--quiet', '--tags', '--force', 'origin', `+refs/heads/${cfg.baseBranch}:refs/remotes/origin/${cfg.baseBranch}`]);
  const baseSha = git(['rev-parse', `origin/${cfg.baseBranch}`]);
  const built = assemble({ git, baseSha, prs });
  for (const pr of built.moved) bounce(ctx, pr, `上车以后分支又有了新提交：等新提交的 CI 过了再加「${cfg.label}」标签。`);
  for (const pr of built.already) {
    log(`#${pr.number} 的提交已经在 ${cfg.baseBranch} 上了`);
    api.removeLabel(pr.number, cfg.label);
  }
  for (const pr of built.workflows) {
    bounce(
      ctx,
      pr,
      `这个 PR 改到了 \`${WORKFLOW_DIR}\`，列车带不了（GitHub 不许工作流令牌推工作流文件的改动）。CI 全绿、不落后 \`${cfg.baseBranch}\` 以后直接合并：\`node scripts/merge-pr.mjs ${pr.number} --direct\`。`,
    );
  }
  for (const { pr, files } of built.odd) {
    bounce(
      ctx,
      pr,
      `合进来以后这几个文件不是普通文件（符号链接、子模块之类），列车要读写它们、带不了：\n${files.map((f) => `- \`${f}\``).join('\n')}\n\n改回普通文件、CI 过了再加「${cfg.label}」标签。`,
    );
  }
  for (const { pr, files } of built.conflicts) {
    bounce(
      ctx,
      pr,
      `和 \`${cfg.baseBranch}\` 或同一班排在前面的 PR 有冲突，列车替你合不进去：\n${files.map((f) => `- \`${f}\``).join('\n') || '- （没列出文件）'}\n\n把 \`${cfg.baseBranch}\` 合进分支、解决冲突、等 CI 过了再加「${cfg.label}」标签。`,
    );
  }
  if (!built.merged.length) return { outcome: 'empty' };
  const riders = built.merged;
  // 工作流令牌推不了工作流文件的改动：候选提交的 .github/workflows/ 必须和起点一模一样（改到它的 PR 上面已经请下车了）
  if (!git.try(['diff', '--quiet', baseSha, 'HEAD', '--', WORKFLOW_DIR]).ok) return { outcome: 'error', riders, detail: `编组以后 ${WORKFLOW_DIR} 和起点不一样，列车推不了` };

  // 3. 版本号与变更记录
  const remoteTags = git(['ls-remote', '--tags', 'origin', 'refs/tags/v[0-9]*'])
    .split('\n')
    .map((l) => l.split('\t')[1] ?? '')
    .filter((r) => r && !r.endsWith('^{}'))
    .map((r) => r.replace('refs/tags/', ''));
  let release;
  try {
    release = prepareRelease({ git, remoteTags, prs: riders, baseSha, trainId });
  } catch (e) {
    // 合进来以后版本号文件读不出来、版本号不合规矩之类：当成这一班没过，照样拆半找出是哪个 PR，不让整趟列车停下
    git.try(['reset', '--quiet', '--hard', 'HEAD']);
    return { outcome: 'failed', riders, run: null, verdict: { ok: false, reason: `编组以后算版本号、并变更记录这一步出错：${e.message}`, failed: [] } };
  }
  const candidate = git(['rev-parse', 'HEAD']);
  const names = riders.map((p) => `#${p.number}`).join(' ');
  log(`第 ${ctx.seq} 次编组：${names} → 候选提交 ${candidate.slice(0, 8)}（起点 ${baseSha.slice(0, 8)}${release.tag ? `，版本 ${release.tag}` : '，不出版本'}）`);
  if (ctx.dryRun) {
    if (release.tag) git.try(['tag', '-d', release.tag]);
    return { outcome: 'dry', riders, candidate, release };
  }

  const cleanup = () => {
    if (release.tag) git.try(['tag', '-d', release.tag]);
    api.deleteBranch(branch);
  };

  // 4. 候选提交推到 train/<编号>，派发全量 CI，等结论
  const pushed = git.try(['push', '--quiet', 'origin', `${candidate}:refs/heads/${branch}`]);
  if (!pushed.ok) {
    // 候选提交的工作流文件和起点一模一样（上面核对过）。GitHub 还以工作流文件为由拒绝，就是嫌某个合并提交相对 PR 那一侧带着
    // 工作流文件的差异：那个 PR 的分支拉出来以后 main 的工作流改过。请这样的 PR 把 main 合进来再上车，其余的重新编组。
    const behind = /workflow/i.test(pushed.err) ? riders.filter((pr) => !git.try(['diff', '--quiet', baseSha, pr.head.sha, '--', WORKFLOW_DIR]).ok) : [];
    if (behind.length) {
      for (const pr of behind) {
        bounce(
          ctx,
          pr,
          `这个分支拉出来以后 \`${cfg.baseBranch}\` 的工作流文件（\`${WORKFLOW_DIR}\`）改过，GitHub 不让列车推这样的合并提交。把 \`${cfg.baseBranch}\` 合进分支、等 CI 过了再加「${cfg.label}」标签。`,
        );
      }
      if (release.tag) git.try(['tag', '-d', release.tag]);
      return { outcome: 'stale', riders };
    }
    return { outcome: 'error', riders, detail: `候选提交推不上 ${branch}：${pushed.err.split('\n').pop()}` };
  }
  let run = null;
  try {
    api.dispatch(cfg.ciWorkflow, branch, { train_base: baseSha });
    const findBy = ctx.now() + cfg.findRunTimeoutMs;
    while (!run && ctx.now() < findBy) {
      run = api.findRun(cfg.ciWorkflow, branch, candidate);
      if (!run) await sleep(cfg.findPollMs);
    }
    if (!run) throw new Error('派发了全量 CI，但 3 分钟里没看到这次运行');
    log(`全量 CI：${run.html_url}`);
    const waitBy = ctx.now() + cfg.ciTimeoutMs;
    let cursor = 0;
    while (run.status !== 'completed') {
      if (ctx.now() > waitBy) {
        api.cancelRun(run.id);
        throw new Error(`全量 CI 超过 ${Math.round(cfg.ciTimeoutMs / 60000)} 分钟没出结论，已取消：${run.html_url}`);
      }
      await sleep(cfg.pollMs);
      // 全量还在跑、main 已经动了（有人直接合并，或者机器人提交了版本号）：这个候选提交到不了站，不等它跑完。
      // 2026-12-10 第一班列车：两次全量都跑完、通过了才发现 main 动过，各白跑一次。
      const tip = remoteTip(git, cfg.baseBranch);
      if (tip && tip !== baseSha) {
        api.cancelRun(run.id);
        cleanup();
        log(`全量跑着的时候 ${cfg.baseBranch} 走到了 ${tip.slice(0, 8)}（有人直接合并，或者机器人提交了版本号）：取消这次全量 ${run.html_url}，在新的 ${cfg.baseBranch} 上重新编组`);
        return { outcome: 'stale', riders, run };
      }
      run = api.run(run.id);
      if (run.status === 'completed') break;

      // 每轮只多查一张 PR，不按乘客数成倍增加请求。临时读不到不代表已经下车。
      const old = riders[cursor++ % riders.length];
      let current;
      try {
        current = api.pr(old.number);
      } catch {
        log(`暂时查不到 #${old.number}，继续等待全量，到站前再核对`);
        continue;
      }
      if (riderChanged(old, current, cfg)) {
        api.cancelRun(run.id);
        cleanup();
        log(`#${old.number} 在全量 CI 期间已变，取消这次全量 ${run.html_url}，重新编组`);
        return { outcome: 'stale', riders, run };
      }
    }
  } catch (e) {
    cleanup();
    return { outcome: 'error', riders, detail: e.message };
  }
  const verdict = ciPassed(run, api.runJobs(run.id));
  if (!verdict.ok) {
    cleanup();
    return { outcome: 'failed', riders, run, verdict };
  }

  // 5. 到站前再看一眼：有人下车、又推了新提交的，这一班作废重编（不把没测过的组合推上 main）
  for (const old of riders) {
    if (riderChanged(old, api.pr(old.number), cfg)) {
      cleanup();
      log(`#${old.number} 在全量 CI 期间变了，重新编组`);
      return { outcome: 'stale', riders, run };
    }
  }

  // 6. 到站：main 快进到候选提交，连同版本标签一次原子推送
  const refs = [`${candidate}:refs/heads/${cfg.baseBranch}`];
  if (release.tag) refs.push(`refs/tags/${release.tag}`);
  const landed = git.try(['push', '--atomic', 'origin', ...refs]);
  if (!landed.ok) {
    git(['fetch', '--quiet', 'origin', `+refs/heads/${cfg.baseBranch}:refs/remotes/origin/${cfg.baseBranch}`]);
    const tip = git(['rev-parse', `origin/${cfg.baseBranch}`]);
    cleanup();
    if (tip !== baseSha) {
      log(`到站时 ${cfg.baseBranch} 已经走到 ${tip.slice(0, 8)}（有人直接合并了），在新的 ${cfg.baseBranch} 上重新编组`);
      return { outcome: 'stale', riders };
    }
    return { outcome: 'error', riders, detail: `推不上 ${cfg.baseBranch}：${landed.err.split('\n').pop()}` };
  }

  // 7. 善后：留言、摘标签、删分支（PR 由 GitHub 自动记为已合并）
  log(`到站：${cfg.baseBranch} → ${candidate.slice(0, 8)}${release.tag ? `（${release.tag}）` : ''}，带了 ${names}`);
  for (const pr of riders) {
    api.comment(
      pr.number,
      say(
        `到站了：\`${cfg.baseBranch}\` 现在是 \`${candidate}\`${release.tag ? `，版本 **${release.tag}**` : '（这一班只有文档、测试或 CI 的改动，不出版本）'}。同一班：${names}。全量 CI 跑在这个提交上：${run.html_url}`,
      ),
    );
    api.removeLabel(pr.number, cfg.label);
    api.removeLabel(pr.number, cfg.priorityLabel);
    if (pr.head.repo?.full_name === ctx.repo && api.branchSha(pr.head.ref) === pr.head.sha) api.deleteBranch(pr.head.ref);
  }
  api.deleteBranch(branch);
  return { outcome: 'landed', riders, candidate, release, run };
}

/** 远端某个分支现在的头提交；查不到（网络抖了一下）返回空串，调用的一方当成没变 */
function remoteTip(git, branch) {
  const found = git.try(['ls-remote', 'origin', `refs/heads/${branch}`]);
  const sha = found.ok ? (found.out.split('\n')[0] ?? '').split('\t')[0] : '';
  return /^[0-9a-f]{40}$/.test(sha) ? sha : '';
}

/** 请下车：摘标签、留言说明 */
function bounce(ctx, pr, text) {
  ctx.log(`#${pr.number} 请下车：${text.split('\n')[0]}`);
  ctx.api.removeLabel(pr.number, ctx.cfg.label);
  ctx.api.comment(pr.number, say(text));
  ctx.bounced.push(pr.number);
}

// 这一趟请下车的、已经带过三班还没到站的不再带（标签没摘掉也不会原地打转）。
function waitingQueue(ctx) {
  ctx.tries ??= {};
  return ctx.api.queue(ctx.cfg.label).filter((q) => !ctx.bounced.includes(q.number) && (ctx.tries[q.number] ?? 0) < 3);
}

function orderedQueue({ api, cfg }, waiting) {
  return orderQueue(waiting.map((q) => ({ ...q, priority: q.labels.includes(cfg.priorityLabel), labeledAt: api.labeledAt(q.number, cfg.label) })));
}

/** 一班：过了就到站；没过对半拆，拆到单个还不过的请下车 */
export async function runBatch(ctx, prs, originalQueue = prs) {
  let stale = 0;
  for (;;) {
    if (ctx.now() > ctx.deadline) return { stopped: true };
    const r = await attempt(ctx, prs);
    ctx.history.push({ outcome: r.outcome, prs: (r.riders ?? prs).map((p) => p.number), run: r.run?.html_url ?? '', tag: r.release?.tag ?? '', detail: r.detail ?? r.verdict?.reason ?? '' });
    if (r.outcome === 'landed' || r.outcome === 'empty' || r.outcome === 'dry') return r;
    if (r.outcome === 'error') throw new Error(r.detail);
    if (r.outcome === 'stale') {
      stale += 1;
      if (stale > ctx.cfg.maxStale) throw new Error(`${ctx.cfg.baseBranch} 或乘车 PR 连续变了 ${stale} 次，暂停本班，请核对主线和上车名单`);
      continue;
    }
    // failed
    const riders = r.riders;
    if (riders.length === 1) {
      const failed = r.verdict.failed.length ? r.verdict.failed.map((n) => `- ${n}`).join('\n') : `- ${r.verdict.reason}`;
      const what = r.run ? `全量 CI 没过：${r.run.html_url}` : '没能编成候选提交（还没跑到全量 CI）：';
      bounce(
        ctx,
        riders[0],
        `这一班只带了这一个 PR，在最新的 \`${ctx.cfg.baseBranch}\` 上合进去以后${what}\n${failed}\n\n修好、等 PR 自己的 CI 过了再加「${ctx.cfg.label}」标签。判断与这次改动无关的，照 \`AGENTS.md\` 验证规则第 4 条先在这里写明是哪条用例、为什么无关，再上车。`,
      );
      return r;
    }
    ctx.log(`这一班 ${riders.map((p) => `#${p.number}`).join(' ')} 没过（${r.verdict.reason}），对半拆开各跑一次`);
    for (const half of splitBatch(riders)) {
      if (ctx.now() > ctx.deadline) break;
      // main 红了，继续拆也会红。每半班前最多单跑一个新来的插队修复，不挪动原队列，也不反复带同一个。
      const fixes = waitingQueue(ctx).filter((q) => q.labels.includes(ctx.cfg.priorityLabel) && !ctx.tries[q.number] && !originalQueue.some((old) => old.number === q.number));
      const [fix] = orderedQueue(ctx, fixes);
      if (fix) {
        ctx.log(`拆半前先单独验证新上车的插队 PR #${fix.number}`);
        ctx.tries[fix.number] = 1;
        await runBatch(ctx, [fix]);
      }
      await runBatch(ctx, half, originalQueue);
    }
    return r;
  }
}

/** 整趟：一班一班开，直到没人排队或到了时限 */
export async function runTrain(ctx) {
  const { cfg, log } = ctx;
  ctx.history ??= [];
  ctx.bounced ??= [];
  for (;;) {
    const waiting = waitingQueue(ctx);
    if (!waiting.length) {
      log('没有人排队，不发车');
      return { history: ctx.history, remaining: 0 };
    }
    if (ctx.now() > ctx.deadline) {
      log(`到时限了，还有 ${waiting.length} 个 PR 在排队：交给下一趟`);
      return { history: ctx.history, remaining: waiting.length };
    }
    const ordered = orderedQueue(ctx, waiting);
    const batch = ordered.slice(0, cfg.maxBatch);
    log(`排队 ${ordered.length} 个：${ordered.map((q) => `#${q.number}`).join(' ')}；这一班带 ${batch.map((q) => `#${q.number}`).join(' ')}`);
    for (const q of batch) ctx.tries[q.number] = (ctx.tries[q.number] ?? 0) + 1;
    const r = await runBatch(ctx, batch, waiting);
    if (r.stopped || ctx.dryRun) return { history: ctx.history, remaining: ctx.dryRun ? 0 : waiting.length };
  }
}

// ───────────────────────── ci.yml 的列车模式 ─────────────────────────

/**
 * 候选提交核对：ref 是 train/ 分支、起点是完整 SHA、是 HEAD 的祖先、在 main 的第一父历史上，
 * 而且从起点到 HEAD 沿第一父走过去全是列车写的提交（合并提交、版本号提交、并碎片的提交）。
 */
export function checkCandidate({ git, ref, base, baseBranch = TRAIN.baseBranch }) {
  if (!ref.startsWith(`refs/heads/${TRAIN.branchPrefix}`)) return `列车模式只在 ${TRAIN.branchPrefix} 分支上跑，现在是 ${ref}`;
  if (!SHA_RE.test(base)) return '起点要写完整的提交 SHA';
  if (!git.try(['cat-file', '-e', `${base}^{commit}`]).ok) return `找不到起点提交 ${base}`;
  if (!git.try(['merge-base', '--is-ancestor', base, 'HEAD']).ok) return `起点 ${base} 不是候选提交的祖先`;
  git.try(['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`]);
  const onMain = git(['log', '--first-parent', '--format=%H', `origin/${baseBranch}`])
    .split('\n')
    .includes(base);
  if (!onMain) return `起点 ${base} 不在 ${baseBranch} 的第一父历史上`;
  const steps = git(['log', '--first-parent', '--format=%H%x09%P%x09%s', `${base}..HEAD`])
    .split('\n')
    .filter(Boolean);
  if (!steps.length) return '候选提交和起点是同一个提交，没有东西可测';
  for (const line of steps) {
    const [sha, parents, subject] = line.split('\t');
    const merge = parents.split(' ').length === 2 && /^Merge pull request #\d+ /.test(subject);
    const release = parents.split(' ').length === 1 && /^(chore\(release\): v\d+\.\d+\.\d+|docs\(changelog\): 并入变更记录碎片)/.test(subject);
    if (!merge && !release) return `候选提交里有不是列车写的提交 ${sha.slice(0, 8)}「${subject}」`;
  }
  return '';
}

// ───────────────────────── 入口 ─────────────────────────

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const root = resolve(fileURLToPath(import.meta.url), '../../..');

  if (cmd === 'check-candidate') {
    const [ref = '', base = ''] = rest;
    const problem = checkCandidate({ git: gitAt(process.cwd()), ref, base });
    if (problem) {
      console.error(`::error::${problem}`);
      process.exit(1);
    }
    console.log(`✓ 合并列车的候选提交：${ref.replace('refs/heads/', '')}，起点 ${base}`);
    return;
  }

  if (cmd === 'run') {
    const repo = process.env.GITHUB_REPOSITORY;
    if (!repo) throw new Error('要 GITHUB_REPOSITORY（列车在 GitHub Actions 里跑）');
    const maxBatch = Number(process.env.MAX_BATCH || TRAIN.maxBatch);
    if (!Number.isInteger(maxBatch) || maxBatch < 1 || maxBatch > 20) throw new Error('MAX_BATCH 写 1 到 20 的整数');
    const dryRun = process.env.DRY_RUN === 'true';
    const summary = process.env.GITHUB_STEP_SUMMARY;
    const log = (text) => {
      console.log(text);
      if (summary) appendFileSync(summary, `- ${text}\n`);
    };
    // 另开一个工作目录编组：不动跑着脚本的这一份检出
    const main0 = gitAt(root);
    const work = mkdtempSync(join(tmpdir(), 'merge-train-'));
    main0(['fetch', '--quiet', '--tags', '--force', 'origin', `+refs/heads/${TRAIN.baseBranch}:refs/remotes/origin/${TRAIN.baseBranch}`]);
    main0(['worktree', 'add', '--quiet', '--detach', work, `origin/${TRAIN.baseBranch}`]);
    const git = gitAt(work);
    git(['config', 'user.name', TRAIN.botName]);
    git(['config', 'user.email', TRAIN.botEmail]);
    const started = Date.now();
    const api = githubApi(repo);
    // 试跑：只看队列、只在本地编组；摘标签、留言、派发、删分支都不做
    if (dryRun) for (const k of ['removeLabel', 'comment', 'dispatch', 'cancelRun', 'deleteBranch']) api[k] = (...a) => log(`（试跑，不执行）${k} ${a.map((x) => String(x).split('\n')[0]).join(' ')}`);
    const ctx = {
      api,
      git,
      repo,
      cfg: { ...TRAIN, maxBatch, pollMs: 15_000, findPollMs: 5_000, findRunTimeoutMs: 3 * 60_000, ciTimeoutMs: 75 * 60_000, maxStale: 8 },
      runId: process.env.TRAIN_RUN_ID || process.env.GITHUB_RUN_ID || String(started),
      dryRun,
      log,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => Date.now(),
      // 一趟最多开 4 个半小时（job 的上限是 350 分钟）：到点不再发新的一班，排队的交给下一趟
      deadline: started + 270 * 60_000,
    };
    if (summary) appendFileSync(summary, `### 合并列车${dryRun ? '（试跑：不推分支、不跑 CI、不到站）' : ''}\n\n`);
    let failed = null;
    let result = { remaining: 0 };
    try {
      result = await runTrain(ctx);
    } catch (e) {
      failed = e;
      log(`✗ 列车停了：${e.message}`);
    } finally {
      main0.try(['worktree', 'remove', '--force', work]);
      rmSync(work, { recursive: true, force: true });
    }
    if (failed) {
      // 列车自己的问题不怪 PR：标签留着，告诉排队的人现在走不了、退路是什么
      for (const q of ctx.api.queue(TRAIN.label)) {
        ctx.api.comment(
          q.number,
          say(
            `列车出了问题、停了（不是这个 PR 的问题，标签留着）：${failed.message}\n\n这次运行：${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID ?? ''}\n\n着急的话退回直接合并：\`node scripts/merge-pr.mjs ${q.number} --direct\`（要不落后 \`main\`）。列车修好以后在 Actions 里手动跑一次「合并列车」。`,
          ),
        );
      }
      process.exit(1);
    }
    if (result.remaining > 0 && !dryRun) {
      log('还有人排队：派发下一趟');
      ctx.api.dispatch(TRAIN.trainWorkflow, TRAIN.baseBranch);
    }
    return;
  }

  console.error('用法：node scripts/ci/merge-train.mjs <run | check-candidate <ref> <起点 SHA>>');
  process.exit(2);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`✗ ${e.message}`);
    process.exit(1);
  });
}
