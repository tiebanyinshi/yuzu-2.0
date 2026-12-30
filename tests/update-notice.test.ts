// 运行标准脚本，但所有外部操作都在临时目录用替身。禁用真 git / Docker / 备份。
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readUpgradeNotice } from '../src/server/lib/upgradeNotice';
import { UPGRADE_TTL_MS } from '../src/shared/resilience';

let dir: string;
const signal = '.upgrade/test.active';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'yuzu-update-'));
  mkdirSync(join(dir, '.upgrade'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(target: string, fail = '') {
  mkdirSync(join(dir, 'scripts/lib'), { recursive: true });
  for (const f of ['scripts/update.sh', 'scripts/lib/common.sh', '.upgrade/.gitignore', 'package.json']) copyFileSync(f, join(dir, f));
  const stub = (file: string, body: string) => writeFileSync(join(dir, file), '#!/bin/sh\nset -eu\n' + body, { mode: 0o755 });
  stub(
    'git',
    `case "$1" in
      show-ref) exit 1 ;;
      rev-parse) echo previous ;;
      merge-base) test "$FAIL" != branch ;;
    esac`,
  );
  stub('scripts/backup.sh', 'echo backup >> events; test "$FAIL" != backup');
  stub('sleep', `test -f "${signal}" && echo "notice $1" >> events`);
  stub(
    'docker',
    `case "$*" in
      "compose config") printf '  app:\\n    image: synthetic\\n    environment:\\n      YUZU_UPGRADE_FILE: /run/yuzu-upgrade/test.active\\n'
        awk 'BEGIN {for (i=0; i<30000; i++) print "do-not-log-this-value"}' ;;
      "compose ps -q app") if test "$FAIL" != stopped; then echo old; fi ;;
      *"process.env.YUZU_UPGRADE_FILE"*) test "$FAIL" != legacy ;;
      "compose build app") test ! -f "${signal}"; echo build >> events ;;
      "compose up -d") test -f "${signal}"; echo switch >> events ;;
      *"/api/health"*) test -f "${signal}"; echo health >> events ;;
      *"cli.js check") test -f "${signal}"; echo check >> events; test "$FAIL" != check ;;
    esac`,
  );
  return spawnSync('bash', ['scripts/update.sh', target], { cwd: dir, env: { PATH: dir + ':/usr/bin:/bin', FAIL: fail }, encoding: 'utf8', timeout: 10_000 });
}

const sha = 'b'.repeat(40);
it.each(['', 'check', 'legacy', 'stopped'])('先备份构建、预告一轮心跳再切换，只有自检通过才清标记（失败点 %s）', async (fail) => {
  const result = run(sha, fail);
  const failed = fail === 'check';
  const notice = fail === 'legacy' || fail === 'stopped' ? [] : ['notice 70'];
  expect(result.status, result.stderr).toBe(failed ? 1 : 0);
  expect(result.stdout + result.stderr).not.toContain('do-not-log-this-value');
  expect(readFileSync(join(dir, 'events'), 'utf8').trim().split('\n')).toEqual(['backup', 'build', ...notice, 'switch', 'health', 'check']);
  expect(existsSync(join(dir, '.deploy/maintenance'))).toBe(failed);
  const file = join(dir, signal);
  expect(existsSync(file)).toBe(failed);
  if (failed) {
    const notice = await readUpgradeNotice(file)();
    expect(notice.upgradeRemainingMs).toBeGreaterThan(0);
    expect(notice.upgradeRemainingMs).toBeLessThanOrEqual(UPGRADE_TTL_MS);
    const expired = new Date(Date.now() - UPGRADE_TTL_MS - 1000);
    utimesSync(file, expired, expired);
    expect(await readUpgradeNotice(file)()).toEqual({});
  }
});

it.each([
  ['topic', ''],
  [sha, 'branch'],
  [sha, 'backup'],
])('拒绝非法目标或备份失败时不发通知（%s %s）', (target, fail) => {
  expect(run(target, fail).status).toBe(1);
  expect(existsSync(join(dir, signal))).toBe(false);
  expect(existsSync(join(dir, '.deploy/maintenance'))).toBe(false);
  expect(existsSync(join(dir, 'events'))).toBe(fail === 'backup');
});

it('无标记、普通维护文件、未来时间和符号链接都不发升级通知', async () => {
  const file = join(dir, signal);
  expect(await readUpgradeNotice(file)()).toEqual({});
  writeFileSync(file, 'restore');
  expect(await readUpgradeNotice(file)()).toEqual({});
  writeFileSync(file, '');
  const link = join(dir, 'link');
  symlinkSync(file, link);
  expect(await readUpgradeNotice(link)()).toEqual({});
  const future = new Date(Date.now() + 60_000);
  utimesSync(file, future, future);
  expect(await readUpgradeNotice(file)()).toEqual({});
});
