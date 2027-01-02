// 包房钟控 APK 云端自动签名工作流与零密钥拉取同步脚本校验（AP7，店主 2027-01-01）：不连数据库、不连外网。
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const WORKFLOW_PATH = join(ROOT, '.github/workflows/room-panel-apk-release.yml');
const SYNC_SCRIPT = join(ROOT, 'android-room-panel/sync-from-release.sh');
const EXPECTED_CERT = '89fae087d78a18323ca15135ba85dc655baccbe2525944d60e1f1e95d0352e5f';

describe('包房钟控 APK 云端自动签名工作流（.github/workflows/room-panel-apk-release.yml）', () => {
  const wf = readFileSync(WORKFLOW_PATH, 'utf8');

  it('具备最小权限、强校验正式证书指纹、隔离标签命名并清理临时密钥', () => {
    expect(wf).toContain('permissions:\n  contents: read');
    expect(wf).toContain('workflows: [合并列车]');
    expect(wf).toContain('workflow_dispatch:');
    expect(wf).toContain('ROOM_PANEL_KEYSTORE_B64');
    expect(wf).toContain('ROOM_PANEL_KEY_PASS');
    expect(wf).toContain(EXPECTED_CERT);
    expect(wf).toContain('tag="room-panel-v${ver_name}"');
    expect(wf).toContain('if: always()');
    expect(wf).toContain('rm -rf "${RUNNER_TEMP}/yuzu-terminal-release.jks"');
  });

  it('绝不检出 PR 代码且不把不可信输入直接插值进 shell run 脚本', () => {
    expect(wf).toContain('ref: main');
    expect(wf).not.toMatch(/pull_request_target/);
    expect(wf).not.toMatch(/run:[\s\S]*\$\{\{\s*github\.event\.inputs\./);
  });
});

describe('包房钟控零密钥拉取同步脚本（android-room-panel/sync-from-release.sh）', () => {
  it('通过 bash -n 语法检查', () => {
    execFileSync('bash', ['-n', SYNC_SCRIPT], { stdio: 'pipe' });
  });

  it('端到端校验：从本地模拟 Release 拉取、核验 SHA-256、幂等跳过、拒绝篡改包与降级', async () => {
    const work = mkdtempSync(join(tmpdir(), 'room-panel-sync-'));
    const targetDir = join(work, 'app-downloads');
    mkdirSync(targetDir, { recursive: true });

    const apkV221 = Buffer.from('mock-signed-apk-v2.2.1-payload');
    const shaV221 = createHash('sha256').update(apkV221).digest('hex');
    const latestV221 = JSON.stringify({
      package: 'com.tangqi.roompanel',
      versionCode: 202100,
      versionName: '2.2.1',
      commit: 'a'.repeat(40),
      file: 'tangqi-room-panel-v2.2.1-native-universal.apk',
      sha256: shaV221,
      size: apkV221.length,
    });
    const configJson = JSON.stringify({ configVersion: '2027-01-01.1', renderMode: 'cloud_web' });

    let mode: 'ok' | 'tampered' | 'downgrade' | 'traversal' = 'ok';

    const server = createServer((req, res) => {
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      if (req.url === '/releases') {
        const tag = mode === 'downgrade' ? 'room-panel-v2.2.0' : 'room-panel-v2.2.1';
        const apkName = mode === 'downgrade' ? 'tangqi-room-panel-v2.2.0-native-universal.apk' : 'tangqi-room-panel-v2.2.1-native-universal.apk';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              tag_name: tag,
              draft: false,
              prerelease: false,
              assets: [
                { name: 'latest.json', browser_download_url: `${base}/latest.json` },
                { name: 'config.json', browser_download_url: `${base}/config.json` },
                { name: apkName, browser_download_url: `${base}/apk` },
              ],
            },
          ]),
        );
        return;
      }
      if (req.url === '/latest.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        if (mode === 'downgrade') {
          res.end(
            JSON.stringify({
              package: 'com.tangqi.roompanel',
              versionCode: 202000,
              versionName: '2.2.0',
              file: 'tangqi-room-panel-v2.2.0-native-universal.apk',
              sha256: shaV221,
            }),
          );
        } else if (mode === 'traversal') {
          res.end(
            JSON.stringify({
              package: 'com.tangqi.roompanel',
              versionCode: 202200,
              versionName: '2.2.2',
              file: '../evil.apk',
              sha256: shaV221,
            }),
          );
        } else {
          res.end(latestV221);
        }
        return;
      }
      if (req.url === '/config.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(configJson);
        return;
      }
      if (req.url === '/apk') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        res.end(mode === 'tampered' ? Buffer.from('corrupted-bytes') : apkV221);
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as { port: number };
    const env = { ...process.env, RELEASE_API_URL: `http://127.0.0.1:${port}/releases` };

    try {
      // 1) 正常首次拉取与原子落盘
      await execFileAsync('bash', [SYNC_SCRIPT, targetDir], { env, encoding: 'utf8' });
      expect(readFileSync(join(targetDir, 'room-panel/tangqi-room-panel-v2.2.1-native-universal.apk'))).toEqual(apkV221);
      expect(JSON.parse(readFileSync(join(targetDir, 'room-panel/latest.json'), 'utf8')).versionCode).toBe(202100);
      expect(JSON.parse(readFileSync(join(targetDir, 'room-panel/config.json'), 'utf8')).renderMode).toBe('cloud_web');

      // 2) 同版本同摘要幂等跳过
      const { stdout: out2 } = await execFileAsync('bash', [SYNC_SCRIPT, targetDir], { env, encoding: 'utf8' });
      expect(out2).toContain('跳过同步');

      // 3) 拒绝自动降级
      mode = 'downgrade';
      await expect(execFileAsync('bash', [SYNC_SCRIPT, targetDir], { env })).rejects.toThrow();

      // 4) 拒绝路径穿越文件名
      mode = 'traversal';
      await expect(execFileAsync('bash', [SYNC_SCRIPT, targetDir], { env })).rejects.toThrow();

      // 5) 篡改 APK 字节时 SHA-256 拒绝覆盖
      mode = 'tampered';
      await expect(execFileAsync('bash', [SYNC_SCRIPT, targetDir, '--force'], { env })).rejects.toThrow();
      expect(readFileSync(join(targetDir, 'room-panel/tangqi-room-panel-v2.2.1-native-universal.apk'))).toEqual(apkV221);
    } finally {
      server.close();
      rmSync(work, { recursive: true, force: true });
    }
  });
});
