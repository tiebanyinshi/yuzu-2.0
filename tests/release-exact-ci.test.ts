// 用本地裸仓与合成版本核对推送、派发与正式标签校验，不接 GitHub、不创建远端标签。
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error .mjs 脚本没有类型声明
import { makePlan } from '../scripts/test-plan.mjs';

const root = process.cwd();
const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
const release = readFileSync('.github/workflows/release-tag.yml', 'utf8');
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true })));

function step(workflow: string, name: string) {
  const block = workflow.split('      - name: ').find((part) => part.startsWith(name));
  const script = block?.split('        run: |\n')[1];
  if (!script) throw new Error('没有找到工作流步骤 ' + name);
  const lines = script.split('\n');
  const end = lines.findIndex((line) => line !== '' && !line.startsWith('          '));
  return lines
    .slice(0, end === -1 ? undefined : end)
    .map((line) => line.slice(10))
    .join('\n');
}

function scratch() {
  const folder = mkdtempSync(join(tmpdir(), 'yuzu-release-ci-'));
  folders.push(folder);
  return folder;
}

function fixture() {
  const folder = scratch();
  const work = join(folder, 'work');
  const remote = join(folder, 'remote.git');
  mkdirSync(work);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '--bare', remote);
  git('init', '-b', 'main');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.test');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'tag.gpgsign', 'false');
  git('remote', 'add', 'origin', remote);

  mkdirSync(join(work, 'src'), { recursive: true });
  mkdirSync(join(work, 'scripts/ci'), { recursive: true });
  for (const file of ['scripts/ci/next-release.mjs', 'scripts/plan-rules.mjs', 'scripts/test-plan.config.mjs']) {
    copyFileSync(resolve(root, file), join(work, file));
  }
  const pkg = (version: string) => {
    writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'release-fixture', version }, null, 2) + '\n');
    writeFileSync(join(work, 'package-lock.json'), JSON.stringify({ name: 'release-fixture', version, packages: { '': { version } } }, null, 2) + '\n');
  };
  pkg('1.2.3');
  git('add', '.');
  git('commit', '-m', 'previous release');
  git('tag', '-a', 'v1.2.3', '-m', 'previous release');
  writeFileSync(join(work, 'src/product.js'), 'export const ready = true;\n');
  git('add', 'src/product.js');
  git('commit', '-m', 'application change');
  git('push', '-u', 'origin', 'main', '--tags');
  return { folder, work, git, pkg };
}

const run = (script: string, cwd: string, extra: NodeJS.ProcessEnv = {}) =>
  spawnSync('bash', ['-e', '-c', script], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: cwd, LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', ...extra },
  });

const checkRef = (cwd: string, ref: string, sha: string, expected = sha) => spawnSync('bash', [join(root, 'scripts/ci/check-release-ref.sh'), ref, sha, expected], { cwd, encoding: 'utf8' });

describe('正式标签的同提交全量 CI', () => {
  it('自动版本提交用原子推送，向同一标签和完整 SHA 派发；重复的父提交或标签完成事件不会再打标', () => {
    const { folder, work, git } = fixture();
    const parent = git('rev-parse', 'HEAD');
    const summary = join(folder, 'summary');
    const outputs = join(folder, 'outputs');
    const env = { EVENT: 'workflow_run', SHA: parent, RUN_ID: '10002', INPUT_VERSION: '', INPUT_COMMIT: '', INPUT_BUMP_PATCH: '', GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: outputs };
    const published = run(step(release, '创建或自动递增版本标签'), work, env);
    expect(published.status, published.stderr + published.stdout).toBe(0);
    const tag = 'v1.2.4';
    const sha = git('rev-parse', 'HEAD');
    expect(sha).not.toBe(parent);
    expect(git('rev-parse', 'HEAD^')).toBe(parent);
    expect(git('rev-parse', tag + '^{}')).toBe(sha);
    expect(git('show', '-s', '--format=%s', sha)).toContain('[skip ci]');
    expect(git('ls-remote', 'origin', 'refs/heads/main', 'refs/tags/' + tag + '^{}')).toContain(sha + '\trefs/tags/' + tag + '^{}');
    expect(readFileSync(outputs, 'utf8')).toBe('tag=' + tag + '\nsha=' + sha + '\n');

    const gh = 'gh() { printf \'%s\\n\' "$@"; return "$STATUS"; }\n';
    const dispatch = step(release, '派发正式标签的同提交全量 CI');
    const dispatchEnv = { RELEASE_TAG: tag, RELEASE_SHA: sha, GITHUB_REPOSITORY: 'fixture/repo', GITHUB_STEP_SUMMARY: summary };
    const issued = run(gh + dispatch, work, { ...dispatchEnv, STATUS: '0' });
    expect(issued.status, issued.stderr).toBe(0);
    expect(issued.stdout.split('\n').filter(Boolean)).toEqual([
      'api',
      '--method',
      'POST',
      'repos/fixture/repo/actions/workflows/ci.yml/dispatches',
      '--raw-field',
      'ref=' + tag,
      '--raw-field',
      'inputs[release_sha]=' + sha,
    ]);
    const denied = run(gh + dispatch, work, { ...dispatchEnv, STATUS: '1' });
    expect(denied.status).toBe(1);
    expect(denied.stdout).toContain('::error::正式标签 ' + tag + ' (' + sha + ')');
    expect(release).toContain("if: steps.publish.outputs.sha != ''");
    expect(release).toContain("github.event.workflow_run.event == 'push'");
    expect(release).toContain('actions: write');

    for (const inputSha of [parent, sha]) {
      writeFileSync(outputs, '');
      const repeated = run(step(release, '创建或自动递增版本标签'), work, { ...env, SHA: inputSha });
      expect(repeated.status, repeated.stderr + repeated.stdout).toBe(0);
      expect(readFileSync(outputs, 'utf8')).toBe('');
      expect(git('tag', '--list')).toEqual('v1.2.3\nv1.2.4');
    }
  });

  it('只接受指向完整预期提交、与检出及主线正式版本一致的注解标签', () => {
    const { work, git } = fixture();
    const releaseSha = git('rev-parse', 'v1.2.3^{}');
    git('checkout', '--detach', releaseSha);
    git('tag', 'v1.2.4', releaseSha);
    git('tag', '-a', 'v1.2.5', '-m', 'version mismatch');
    git('push', 'origin', 'refs/tags/v1.2.4', 'refs/tags/v1.2.5');
    const guard = (ref: string, sha: string, expected: string) => checkRef(work, ref, sha, expected);
    expect(guard('refs/tags/v1.2.3', releaseSha, releaseSha).status).toBe(0);
    for (const [ref, sha, expected, hint] of [
      ['refs/heads/main', releaseSha, releaseSha, '只接受正式版本'],
      ['refs/tags/preview', releaseSha, releaseSha, '只接受正式版本'],
      ['refs/tags/v1.2.3', releaseSha, releaseSha.slice(0, 7), '完整 SHA 不一致'],
      ['refs/tags/v1.2.3', git('rev-parse', 'main'), git('rev-parse', 'main'), '标签解引用'],
      ['refs/tags/v1.2.4', releaseSha, releaseSha, '需要注解标签'],
      ['refs/tags/v1.2.5', releaseSha, releaseSha, '标签版本'],
    ] as const) {
      const result = guard(ref, sha, expected);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(hint);
    }
    git('checkout', '-b', 'unpublished');
    git('commit', '--allow-empty', '-m', 'unpublished change');
    git('tag', '-fa', 'v1.2.3', '-m', 'off main testing');
    git('push', 'origin', '+refs/tags/v1.2.3');
    const unpublished = git('rev-parse', 'HEAD');
    expect(guard('refs/tags/v1.2.3', unpublished, unpublished).stdout).toContain('main 第一父历史');
  });

  it('检出步骤把本地标签覆盖成提交时，仍使用 origin 的注解对象校验', () => {
    const { work, git } = fixture();
    const ref = 'refs/tags/v1.2.3';
    const annotated = git('rev-parse', ref);
    const sha = git('rev-parse', ref + '^{}');
    git('fetch', '--prune', '--no-recurse-submodules', 'origin', '+refs/heads/*:refs/remotes/origin/*', '+refs/tags/*:refs/tags/*');
    git('fetch', '--no-tags', '--prune', '--no-recurse-submodules', 'origin', '+' + sha + ':' + ref);
    git('checkout', '--detach', ref);
    expect(git('cat-file', '-t', ref)).toBe('commit');
    expect(git('ls-remote', 'origin', ref)).toBe(annotated + '\t' + ref);

    const result = checkRef(work, ref, sha);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(git('cat-file', '-t', ref)).toBe('commit');
    expect(git('ls-remote', 'origin', ref)).toBe(annotated + '\t' + ref);
  });

  it('本地注解不能掩盖远端标签缺失、轻量或改指向', () => {
    const { work, git } = fixture();
    const ref = 'refs/tags/v1.2.3';
    const sha = git('rev-parse', ref + '^{}');
    git('checkout', '--detach', sha);
    git('push', 'origin', ':' + ref);
    expect(checkRef(work, ref, sha).stdout).toContain('无法从 origin 读取正式标签');

    git('push', 'origin', sha + ':' + ref);
    expect(checkRef(work, ref, sha).stdout).toContain('需要注解标签');

    git('tag', '-a', 'v1.2.4', 'main', '-m', 'changed target');
    git('push', 'origin', '+refs/tags/v1.2.4:' + ref);
    expect(checkRef(work, ref, sha).stdout).toContain('标签解引用');
    expect(git('cat-file', '-t', ref)).toBe('tag');
  });

  it('正式标签选择与 main 一致的全量范围，Ready、Draft 和纯后端规则的环境输入照旧', () => {
    const folder = scratch();
    const mocked = [
      'git() { printf "\\n"; }',
      'node() { printf \'%s|%s|%s\\n\' "${TEST_PLAN_FULL:-}" "${TEST_PLAN_DRAFT:-}" "${TEST_PLAN_SKIP_TABLET:-}"; }',
      step(ci, '算测试计划（改了什么、风险多高、跑哪些、怎么分组）'),
    ].join('\n');
    const planEnv = (event: string, draft: boolean, label = false) => {
      const checked = run(mocked, folder, { EVENT: event, IS_DRAFT: String(draft), FULL_LABEL: String(label), HEAD_SHA: 'fixture', GITHUB_REF: 'refs/tags/v1.2.4' });
      expect(checked.status, checked.stderr).toBe(0);
      return checked.stdout.trimEnd().split('|');
    };
    const releaseEnv = planEnv('workflow_dispatch', false);
    const mainEnv = planEnv('push', false);
    expect(releaseEnv).toEqual(['正式标签 v1.2.4：同提交全量', '', '']);
    expect(mainEnv).toEqual(['main 上的推送：每次合并后全量', '', '']);
    expect(planEnv('pull_request', true)).toEqual(['', '1', '1']);
    expect(planEnv('pull_request', false)).toEqual(['', '', '1']);
    expect(planEnv('pull_request', true, true)).toEqual(['PR 带 ci:full 标签：全量', '', '']);
    const plan = (forceFull: string) =>
      makePlan({
        forceFull,
        changed: ['package.json'],
        packageContents: {
          'package.json': { base: '{"version":"1.2.3"}', head: '{"version":"1.2.4"}' },
        },
        tests: [],
        unitTests: [],
        specs: [],
        e2eUnits: [],
        graph: new Map(),
      });
    expect(plan(releaseEnv[0]!)).toMatchObject({
      mode: 'full',
      e2e: { all: true, skippedProjects: [] },
      integration: { all: true },
      jobs: { upgrade: true, demo: true, canteen: true },
    });
    expect(plan(releaseEnv[0]!).jobs).toEqual(plan(mainEnv[0]!).jobs);
  });
});
