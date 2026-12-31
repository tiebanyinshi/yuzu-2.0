// 队列只表达已授权的任务和范围。占用以工作树、分支和 PR 为准，不执行队列里的文字。
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defaultDeps, REPO, runPreflight } from '../evolve-preflight.mjs';
import { TRAIN_LABEL } from '../merge-pr.mjs';
import { classifyFile } from '../plan-rules.mjs';
import { officialOrigin } from './source.mjs';

const branch = (id) => 'claude/' + id;
const fold = (p) => p.normalize().toLowerCase();
const covers = (a, b) => a === b || b.startsWith(a + '/');
const validPath = (p) => typeof p === 'string' && !/[\\*?\x00-\x1f]/.test(p) && p.split('/').every((s) => s && s !== '.' && s !== '..' && s !== '.git');

function validate(tasks) {
  if (!Array.isArray(tasks)) throw new Error('需要任务数组');
  const seen = new Set();
  for (const t of tasks) {
    if (
      !t ||
      typeof t.id !== 'string' ||
      !/^[a-z0-9][a-z0-9-]{0,63}$/.test(t.id) ||
      seen.has(t.id) ||
      !Array.isArray(t.paths) ||
      !t.paths.length ||
      !t.paths.every(validPath) ||
      (t.night !== undefined && typeof t.night !== 'boolean') ||
      (t.after !== undefined && (!Array.isArray(t.after) || !t.after.every((id) => seen.has(id)))) ||
      Object.keys(t).some((k) => !['id', 'paths', 'night', 'after'].includes(k))
    )
      throw new Error('请核对任务编号、路径和依赖顺序');
    seen.add(t.id);
  }
}

// 先记下所有在办任务的计划范围，包括尚未落笔的文件，再按队列次序选可并行的部分。
export function allocate(tasks, { occupied, states, night }) {
  validate(tasks);
  const locks = occupied.map(({ path, owner }) => ({ path: fold(path), owner }));
  const reserve = (t) => locks.push(...t.paths.map((p) => ({ path: fold(p), owner: t.id })));
  for (const t of tasks) if (states.get(t.id)?.state === 'active') reserve(t);
  let chosen = false;
  return tasks.map((t) => {
    const { id } = t;
    const known = states.get(id);
    if (known) return { id, ...known };
    const wait = (reason) => ({ id, state: 'wait', reason });
    if (night && (!t.night || !t.paths.every(nightFile))) return wait('白天处理');
    const dependency = t.after?.find((key) => states.get(key)?.state !== 'merged');
    if (dependency) return wait('依赖 ' + dependency);
    for (const path of t.paths.map(fold)) {
      const other = locks.find((l) => covers(l.path, path) || covers(path, l.path));
      if (other) return wait('范围重叠 ' + other.owner);
    }
    if (night && chosen) return wait('本轮已有夜间任务');
    reserve(t);
    chosen = true;
    return { id, state: 'ready', branch: branch(id) };
  });
}

// 夜间只接显式列出的低风险文件。目录可能包含高风险子项。
function nightFile(path) {
  return (
    /^(?:docs\/.+\.md|(?:tests|e2e|e2e-canteen)\/.+\.ts|scripts\/workspace\/.+\.mjs|src\/client\/.+\.tsx?)$/.test(path) &&
    !/^src\/client\/(?:features\/mp|public)\//.test(path) &&
    ['docs', 'code'].includes(classifyFile(path).level)
  );
}

function treePaths(git, base) {
  const occupied = [];
  for (const tree of git(['worktree', 'list', '--porcelain', '-z']).split('\0\0').filter(Boolean)) {
    const fields = tree.split('\0');
    if (!fields[0].startsWith('worktree ') || fields.includes('bare')) throw new Error('工作树信息不完整');
    const dir = fields[0].slice(9);
    const owner = fields.find((f) => f.startsWith('branch refs/heads/'))?.slice(18) ?? '独立检出';
    const local = (...args) => git(['-C', dir, ...args]);
    const from = local('merge-base', base, 'HEAD');
    // 分开取暂存区和工作区，未暂存的还原不能掩盖待提交的改动。改名两端都算。
    for (const paths of [
      local('diff', '--cached', '--name-only', '--no-renames', '-z', from),
      local('diff', '--name-only', '--no-renames', '-z'),
      local('ls-files', '-o', '--exclude-standard', '-z'),
    ]) {
      for (const path of paths.split('\0')) if (path) occupied.push({ path, owner });
    }
  }
  return occupied;
}

// 同一次读取核对主线、在途 PR 和各任务历史。只有改名或大 PR 另查 REST 的旧路径和分页。
function inventory(tasks, base, { git, ghAll }) {
  const [owner, repo] = REPO.split('/');
  const history = tasks.map(({ id }, i) => {
    const name = branch(id); // validate 限定了字符集
    return `r${i}:ref(qualifiedName:"refs/heads/${name}"){name}
      p${i}:pullRequests(first:2,baseRefName:"main",headRefName:"${name}") {nodes{number state headRepository{nameWithOwner}}}`;
  });
  const query = `query {repository(owner:"${owner}",name:"${repo}"){
    ref(qualifiedName:"refs/heads/main"){target{oid}}
    pullRequests(first:100,states:OPEN,baseRefName:"main"){
      pageInfo{hasNextPage} nodes{number headRefName headRepository{nameWithOwner} isDraft labels(first:100){nodes{name}}
        changedFiles files(first:100){nodes{path changeType}}}}
    ${history.join('\n')}
  }}`;
  const result = JSON.parse(execFileSync('gh', ['api', 'graphql', '-f', 'query=' + query], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000, maxBuffer: 16 * 1024 * 1024 }));
  const snapshot = result.data?.repository;
  if (result.errors || snapshot?.ref?.target?.oid !== base || snapshot.pullRequests.pageInfo.hasNextPage) throw new Error('主线已变化或 PR 信息不完整，本轮不派发');
  const states = new Map();
  const occupied = [];
  for (const pr of snapshot.pullRequests.nodes) {
    const files = pr.files.nodes;
    let paths;
    if (files.length !== pr.changedFiles || files.some((f) => f.changeType === 'RENAMED')) {
      const all = ghAll(`repos/${REPO}/pulls/${pr.number}/files`);
      if (all.length !== pr.changedFiles || all.length >= 3000) throw new Error('PR 文件清单可能不完整');
      paths = all.flatMap((f) => (f.previous_filename ? [f.filename, f.previous_filename] : [f.filename]));
    } else paths = files.map((f) => f.path);
    for (const path of paths) occupied.push({ path, owner: '#' + pr.number });
    if (pr.headRepository?.nameWithOwner === REPO && pr.headRefName.startsWith('claude/')) {
      const stage = pr.labels.nodes.some((l) => l.name === TRAIN_LABEL) ? '上车' : pr.isDraft ? '草稿' : '待合并';
      states.set(pr.headRefName.slice(7), { state: 'active', pr: pr.number, stage });
    }
  }
  const refs = new Set(git(['for-each-ref', '--format=%(refname)', 'refs/heads/claude']).split('\n'));
  for (const [i, { id }] of tasks.entries()) {
    const past = snapshot['p' + i].nodes;
    if (past.length > 1 || past.some((pr) => pr.headRepository?.nameWithOwner !== REPO)) throw new Error('分支有歧义，请核对任务编号');
    if (states.has(id)) continue;
    const [pr] = past;
    if (pr) {
      if (pr.state === 'OPEN') throw new Error('PR 状态已变化，请重新计算');
      states.set(id, { state: pr.state === 'MERGED' ? 'merged' : 'closed', pr: pr.number });
    } else if (snapshot['r' + i] || refs.has('refs/heads/' + branch(id))) states.set(id, { state: 'active', stage: '已有分支' });
  }
  occupied.push(...treePaths(git, base));
  return { occupied, states };
}

export function dispatch(file, night) {
  let tasks;
  try {
    tasks = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('无法读取本机任务清单');
  }
  validate(tasks);
  if (!tasks.length || (night && !tasks.some((t) => t.night))) return { base: null, tasks: [] };
  const deps = defaultDeps();
  if (!officialOrigin(deps.git(['remote', 'get-url', 'origin']))) throw new Error('只在官方仓库调度');
  const pre = runPreflight({ only: ['code', 'mainCi'] }, deps);
  if (pre.checks.some((c) => c.status !== 'ok')) throw new Error('请核对最新主线和 CI 结论，本轮不派发');
  const base = pre.mainAfter;
  const facts = inventory(tasks, base, deps);
  return { base, tasks: allocate(tasks, { ...facts, night }) };
}
