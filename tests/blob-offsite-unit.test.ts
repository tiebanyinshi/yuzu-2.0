// 重点观察：完整恢复缺附件时不提前发布数据库备份；到期 2027-01-16；来源 PR #234
// 附件存到库外 S5（QM14，docs/BLOB_OFFLOAD.md 第 4.9 节、docs/BLOB_OFFLOAD_S3_S7.md 第 6 节）：
// 秒级单元测试（不连数据库、不出外网）：
//   1) 标准 age v1（X25519）流式加解密与官方 C2SP/CCTV 测试向量字节级互操作校验；
//   2) 阿里云 OSS V4 签名（OSS4-HMAC-SHA256）与本机 HTTP 模拟 OSS 服务端（防覆盖 409、纯 PutObject 子账号 HEAD 403、禁止重定向、SSRF 白名单）；
//   3) pushOffsiteBlobs / pullOffsiteBlobs / checkOffsiteStore 增量加密、干跑、防缺损、错误私钥、篡改密文、B9 专用卷防护、CLI 拒绝明文私钥参数。

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ageDecryptBuffer,
  ageDecryptStream,
  ageEncryptBuffer,
  ageEncryptFile,
  generateAgeKeyPair,
  parseAgeIdentities,
  parseAgeIdentity,
  parseAgeRecipient,
  parseAgeRecipients,
  verifyAgeKeyPair,
} from '../src/server/lib/age-x25519';
import { BLOB_VOLUME_MARKER, blobKey, type VolumeProbe } from '../src/server/lib/blob-store';
import { AliyunOssOffsiteStore, normalizeOssPrefix, normalizeOssRegion, normalizeRemoteKey, resolveOssBaseUrl, signOssV4, SimOffsiteStore } from '../src/server/lib/oss-client';
import { buildBlobManifest } from '../src/server/modules/blobs';
import { blobBackupObjectPath } from '../src/server/ops/backup-blobs';
import {
  checkOffsiteEncryptionKey,
  checkOffsiteStore,
  loadOffsiteStoreFromEnv,
  offsiteBlobKey,
  offsiteDumpKey,
  offsiteManifestKey,
  pullOffsiteBlobs,
  pushOffsiteBlobs,
} from '../src/server/ops/blob-offsite';
import { sha256Hex as sha } from './blob-kit';

const execFileAsync = promisify(execFile);
const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});
async function tempDir(prefix = 'yuzu-s5-unit-'): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function deterministicBytes(n: number, seed = 1): Buffer {
  const b = Buffer.alloc(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    b[i] = x >>> 24;
  }
  return b;
}

const okProbe = (over: Partial<{ sameDevice: boolean; free: number }> = {}): VolumeProbe => ({
  device: async (p) => (p === '/' ? 1 : over.sameDevice ? 1 : 2),
  space: async () => ({ free: over.free ?? 100 * 1024 ** 3, total: 200 * 1024 ** 3 }),
});

// C2SP/CCTV 官方 age v1 测试向量（https://github.com/C2SP/CCTV/tree/main/age/testdata）
const CCTV_IDENTITY = 'AGE-SECRET-KEY-1EGTZVFFV20835NWYV6270LXYVK2VKNX2MMDKWYKLMGR48UAWX40Q2P2LM0';
const CCTV_X25519_HEADER = [
  'age-encryption.org/v1',
  '-> X25519 TEiF0ypqr+bpvcqXNyCVJpL7OuwPdVwPL7KQEbFDOCc',
  'hjabGXwSLQ9c3S6Lw2i+S2Tu2fiwQHHslbBN6B41FLE',
  '--- WyJp9F/9FOZh7gJdheq2WIJcwHgYc8NIVh3ddwhrcNg',
  '',
].join('\n');
const CCTV_X25519_PAYLOAD = Buffer.from('eecf62c7ce91b433274e68d4f2f9134cb74c5bfef7beaa52c8f0bc0e992c1e8331fb66', 'hex');
const CCTV_X25519_VALID = Buffer.concat([Buffer.from(CCTV_X25519_HEADER, 'ascii'), CCTV_X25519_PAYLOAD]);
const CCTV_X25519_LOW_ORDER = Buffer.concat([
  Buffer.from(
    ['age-encryption.org/v1', '-> X25519 X5yVvKNQjCSx0LFVnIPvWwREXMRYHI6G2CJO3dCfEdc', '3E0NpFans/m0WLWF7+54ZBdNj3iqQqprGDFiaRkvBA', '--- sXw327YMT1/ULXe+ZyRMbMY0Z2jnWHGgI9j1we6yQ8A', ''].join('\n'),
    'ascii',
  ),
  CCTV_X25519_PAYLOAD,
]);
const CCTV_HMAC_BAD = Buffer.concat([
  Buffer.from(
    ['age-encryption.org/v1', '-> X25519 TEiF0ypqr+bpvcqXNyCVJpL7OuwPdVwPL7KQEbFDOCc', 'hjabGXwSLQ9c3S6Lw2i+S2Tu2fiwQHHslbBN6B41FLE', '--- 8McE3ix9R34E/vLrQv3yepsHjo/LXhfs22Ab3UyInmg', ''].join('\n'),
    'ascii',
  ),
  CCTV_X25519_PAYLOAD,
]);

describe('age v1（X25519）流式加解密与官方测试向量', () => {
  it('字节级兼容官方 C2SP/CCTV x25519 向量，并拒绝低阶点、坏 MAC 与截断载荷', () => {
    const id = parseAgeIdentity(CCTV_IDENTITY);
    expect(id.recipient).toBe('age1xmwwc06ly3ee5rytxm9mflaz2u56jjj36s0mypdrwsvlul66mv4q47ryef');

    const plain = ageDecryptBuffer(CCTV_X25519_VALID, [id]);
    expect(plain.toString('utf8')).toBe('age');
    expect(sha(plain)).toBe('013f54400c82da08037759ada907a8b864e97de81c088a182062c4b5622fd2ab');

    // 拒绝坏 MAC（header failure）
    expect(() => ageDecryptBuffer(CCTV_HMAC_BAD, [id])).toThrow('MAC');
    // 拒绝低阶公钥点（全零共享密钥）
    expect(() => ageDecryptBuffer(CCTV_X25519_LOW_ORDER, [id])).toThrow();
    // 拒绝截断与尾部拼接
    expect(() => ageDecryptBuffer(CCTV_X25519_VALID.subarray(0, CCTV_X25519_VALID.length - 1), [id])).toThrow();
    expect(() => ageDecryptBuffer(Buffer.concat([CCTV_X25519_VALID, Buffer.from([0])]), [id])).toThrow();
  });

  it('0 字节、17 字节、恰好 64 KiB、64 KiB + 1、恰好 192 KiB 与 210 KiB：内存与流式加解密完全互通', async () => {
    const dir = await tempDir();
    const kp = generateAgeKeyPair();
    const rec = parseAgeRecipient(kp.recipient);
    const id = parseAgeIdentity(kp.identity);
    expect(verifyAgeKeyPair([rec], [id])).toBe(true);

    for (const size of [0, 17, 65_536, 65_537, 196_608, 210_000]) {
      const plain = deterministicBytes(size, size + 7);
      const srcFile = join(dir, `plain-${size}.bin`);
      const encFile = join(dir, `enc-${size}.age`);
      const decFile = join(dir, `dec-${size}.bin`);
      await writeFile(srcFile, plain);

      // 流式加密 → 内存解密 & 流式解密
      const encMeta = await ageEncryptFile(srcFile, encFile, [rec]);
      expect(encMeta.plainBytes).toBe(size);
      expect(encMeta.plainSha256).toBe(sha(plain));
      const encBuf = await readFile(encFile);
      expect(encBuf.length).toBe(encMeta.cipherBytes);
      expect(sha(encBuf)).toBe(encMeta.cipherSha256);
      expect(ageDecryptBuffer(encBuf, [id])).toEqual(plain);

      const decMeta = await ageDecryptStream(createReadStream(encFile, { highWaterMark: 13_337 }), [id], decFile, { expectedSize: size });
      expect(decMeta).toEqual({ plainBytes: size, plainSha256: sha(plain) });
      expect(await readFile(decFile)).toEqual(plain);

      // 内存加密 → 流式校验（不落盘）
      const memEnc = ageEncryptBuffer(plain, [rec]);
      expect(memEnc.equals(encBuf)).toBe(false); // 每次随机临时密钥与 nonce
      const memEncFile = join(dir, `mem-${size}.age`);
      await writeFile(memEncFile, memEnc);
      const verifyOnly = await ageDecryptStream(createReadStream(memEncFile), [id], null, { expectedSize: size });
      expect(verifyOnly).toEqual({ plainBytes: size, plainSha256: sha(plain) });
    }
  });

  it('多公钥加密（密钥轮换）、拒绝把私钥填进 AGE_RECIPIENT、校验密文篡改与坏 Bech32', () => {
    const kp1 = generateAgeKeyPair();
    const kp2 = generateAgeKeyPair();
    const kpOther = generateAgeKeyPair();

    // 严禁把私钥误当公钥
    expect(() => parseAgeRecipient(kp1.identity)).toThrow('严禁把私钥');
    expect(() => parseAgeRecipient(kp1.recipient.toUpperCase())).toThrow('小写');
    expect(() => parseAgeRecipient(`${kp1.recipient.slice(0, -1)}${kp1.recipient.endsWith('q') ? 'p' : 'q'}`)).toThrow('校验和');

    const recs = parseAgeRecipients(`${kp1.recipient}, ${kp2.recipient}`);
    expect(recs).toHaveLength(2);
    const secretText = Buffer.from('机密合同原件-不应以明文出现在密文中-2026', 'utf8');
    const cipher = ageEncryptBuffer(secretText, recs);
    expect(cipher.includes(secretText)).toBe(false);

    // 解析标准 age-keygen 密钥文件（含注释行与空行）
    const idsFromFile = parseAgeIdentities(`# created: 2026-12-05\n# public key: ${kp2.recipient}\n\n${kp2.identity}\n`);
    expect(ageDecryptBuffer(cipher, [parseAgeIdentity(kp1.identity)])).toEqual(secretText);
    expect(ageDecryptBuffer(cipher, idsFromFile)).toEqual(secretText);
    expect(verifyAgeKeyPair(recs, [parseAgeIdentity(kpOther.identity)])).toBe(false);
    expect(() => ageDecryptBuffer(cipher, [parseAgeIdentity(kpOther.identity)])).toThrow('不匹配');

    // 篡改密文末尾 1 bit → 拒绝
    const tampered = Buffer.from(cipher);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0x01;
    expect(() => ageDecryptBuffer(tampered, idsFromFile)).toThrow('校验失败');
  });
});

describe('阿里云 OSS V4 签名、SSRF 白名单与 HTTP 模拟交互', () => {
  it('signOssV4 输出符合 aliyun oss go sdk v2 规范（无多余空格、自动去 oss- 前缀、支持 STS 与 AdditionalHeaders）', () => {
    const s = signOssV4({
      method: 'PUT',
      bucket: 'yuzu-backup-test',
      objectKey: 'blob-offsite/v1/blobs/training/ab/abcd.age',
      region: 'oss-cn-shenzhen',
      accessKeyId: 'LTAI_TEST_KEY',
      accessKeySecret: 'SECRET_TEST_VALUE',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-MD5': '1B2M2Y8AsgTpgAmY7PhCfg==',
        'x-oss-forbid-overwrite': 'true',
      },
      now: new Date('2026-12-05T08:00:00Z'),
    });
    expect(s.headers['x-oss-date']).toBe('20261205T080000Z');
    expect(s.headers['x-oss-content-sha256']).toBe('UNSIGNED-PAYLOAD');
    expect(s.canonicalRequest).toBe(
      [
        'PUT',
        '/yuzu-backup-test/blob-offsite/v1/blobs/training/ab/abcd.age',
        '',
        'content-md5:1B2M2Y8AsgTpgAmY7PhCfg==',
        'content-type:application/octet-stream',
        'x-oss-content-sha256:UNSIGNED-PAYLOAD',
        'x-oss-date:20261205T080000Z',
        'x-oss-forbid-overwrite:true',
        '',
        '',
        'UNSIGNED-PAYLOAD',
      ].join('\n'),
    );
    expect(s.authorization).toMatch(/^OSS4-HMAC-SHA256 Credential=LTAI_TEST_KEY\/20261205\/cn-shenzhen\/oss\/aliyun_v4_request,Signature=[0-9a-f]{64}$/);
    expect(s.authorization).not.toContain('AdditionalHeaders');

    const withExtra = signOssV4({
      method: 'GET',
      bucket: 'yuzu-backup-test',
      objectKey: 'a/b.age',
      region: 'cn-shenzhen',
      accessKeyId: 'LTAI_TEST',
      accessKeySecret: 'SECRET',
      securityToken: 'STS_TOK',
      headers: { Host: 'yuzu-backup-test.oss-cn-shenzhen.aliyuncs.com' },
      additionalHeaders: ['host'],
      now: new Date('2026-12-05T08:00:00Z'),
    });
    expect(withExtra.headers['x-oss-security-token']).toBe('STS_TOK');
    expect(withExtra.authorization).toContain(',AdditionalHeaders=host,Signature=');
  });

  it('SSRF 与路径安全守卫：正式环境拒 http/内网/非 OSS 域名/simDir，拒路径穿越', () => {
    expect(resolveOssBaseUrl({ bucket: 'yuzu-backup-123', region: 'oss-cn-shenzhen' })).toEqual({
      baseUrl: 'https://yuzu-backup-123.oss-cn-shenzhen.aliyuncs.com',
      pathStyle: false,
      host: 'yuzu-backup-123.oss-cn-shenzhen.aliyuncs.com',
    });
    expect(() => resolveOssBaseUrl({ bucket: 'yuzu-backup-123', region: 'cn-shenzhen', endpoint: 'http://127.0.0.1:9000', allowInsecureLocal: false })).toThrow('https://');
    expect(() => resolveOssBaseUrl({ bucket: 'yuzu-backup-123', region: 'cn-shenzhen', endpoint: 'https://oss-cn-shenzhen-internal.aliyuncs.com', allowInsecureLocal: false })).toThrow('-internal');
    expect(() => resolveOssBaseUrl({ bucket: 'yuzu-backup-123', region: 'cn-shenzhen', endpoint: 'https://evil.example.com', allowInsecureLocal: false })).toThrow('白名单');
    expect(() => resolveOssBaseUrl({ bucket: 'yuzu-backup-123', region: 'cn-shenzhen', endpoint: 'https://foo.aliyuncs.com', allowInsecureLocal: false })).toThrow('白名单');
    expect(() => resolveOssBaseUrl({ bucket: 'yuzu-backup-123', region: 'cn-shenzhen', endpoint: 'https://user:pass@oss-cn-shenzhen.aliyuncs.com', allowInsecureLocal: false })).toThrow('账号密码');
    expect(() => loadOffsiteStoreFromEnv({ BLOB_OFFSITE_SIM_DIR: '/tmp/sim' }, { appEnv: 'production' })).toThrow('禁止使用');
    expect(() => normalizeRemoteKey('../etc/passwd')).toThrow();
    expect(() => normalizeRemoteKey('a/b\\c')).toThrow();
    expect(normalizeOssPrefix('/blob-offsite/v1/')).toBe('blob-offsite/v1/');
    expect(normalizeOssRegion('oss-cn-shenzhen')).toBe('cn-shenzhen');
  });

  it('本机 HTTP 模拟 OSS：校验 forbid-overwrite、409 不覆盖、HEAD 403 降级 unknown、流式下载与拒绝 302 重定向', async () => {
    const objects = new Map<string, Buffer>();
    const seenHeaders: Record<string, string | string[] | undefined>[] = [];
    let headMode: 'normal' | 'forbid' = 'normal';

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const path = req.url ?? '/';
      if (path.includes('redirect-me')) {
        res.writeHead(302, { Location: 'https://evil.example.com/steal' });
        res.end();
        return;
      }
      if (req.method === 'HEAD') {
        if (headMode === 'forbid') {
          res.writeHead(403);
          res.end();
          return;
        }
        const buf = objects.get(path);
        if (!buf) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Length': String(buf.length), ETag: '"mock-etag"' });
        res.end();
        return;
      }
      if (req.method === 'PUT') {
        seenHeaders.push(req.headers);
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const body = Buffer.concat(chunks);
          if (req.headers['x-oss-forbid-overwrite'] === 'true' && objects.has(path)) {
            res.writeHead(409, { 'Content-Type': 'application/xml' });
            res.end('<Error><Code>FileAlreadyExists</Code></Error>');
            return;
          }
          const wantMd5 = req.headers['content-md5'];
          const gotMd5 = createHash('md5').update(body).digest('base64');
          if (wantMd5 && wantMd5 !== gotMd5) {
            res.writeHead(400, { 'Content-Type': 'application/xml' });
            res.end('<Error><Code>BadDigest</Code></Error>');
            return;
          }
          objects.set(path, body);
          res.writeHead(200);
          res.end();
        });
        return;
      }
      if (req.method === 'GET') {
        const buf = objects.get(path);
        if (!buf) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Length': String(buf.length) });
        res.end(buf);
        return;
      }
      res.writeHead(405);
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;

    try {
      const dir = await tempDir();
      const client = new AliyunOssOffsiteStore({
        bucket: 'yuzu-backup-1469493255917476',
        region: 'cn-shenzhen',
        prefix: 'blob-offsite/v1/',
        accessKeyId: 'AK_TEST',
        accessKeySecret: 'SK_TEST',
        endpoint: `http://127.0.0.1:${port}`,
        allowInsecureLocal: true,
      });

      const payload = deterministicBytes(140_000, 55);
      const src = join(dir, 'obj.age');
      await writeFile(src, payload);
      const md5 = createHash('md5').update(payload).digest('base64');

      expect(await client.head('blobs/training/aa/test.age')).toEqual({ status: 'missing' });
      expect(await client.putImmutable('blobs/training/aa/test.age', src, { size: payload.length, contentMd5Base64: md5 })).toBe('uploaded');
      expect(seenHeaders[0]?.['x-oss-forbid-overwrite']).toBe('true');
      expect(String(seenHeaders[0]?.authorization)).toMatch(/^OSS4-HMAC-SHA256 Credential=AK_TEST\/\d{8}\/cn-shenzhen\/oss\/aliyun_v4_request,Signature=[0-9a-f]{64}$/);
      expect(await client.head('blobs/training/aa/test.age')).toEqual({ status: 'exists', size: payload.length, etag: 'mock-etag' });

      // 不可变：写入不同内容到同 key 时，服务端返回 409 FileAlreadyExists → already_exists 且旧内容不被覆盖
      const other = join(dir, 'other.age');
      await writeFile(other, Buffer.from('overwrite-attempt'));
      expect(
        await client.putImmutable('blobs/training/aa/test.age', other, {
          size: 17,
          contentMd5Base64: createHash('md5').update('overwrite-attempt').digest('base64'),
        }),
      ).toBe('already_exists');

      // 纯 PutObject 子账号：HEAD 返回 403 时降级返回 unknown
      headMode = 'forbid';
      expect(await client.head('blobs/training/aa/test.age')).toEqual({ status: 'unknown' });
      headMode = 'normal';

      // GET 流式下载还原原始字节（未被覆盖）
      const dl = join(dir, 'dl.age');
      expect(await client.getToFile('blobs/training/aa/test.age', dl)).toEqual({ found: true, size: payload.length });
      expect(await readFile(dl)).toEqual(payload);
      expect(await client.getToFile('blobs/training/aa/missing.age', join(dir, 'miss.age'))).toEqual({ found: false });

      // 禁止 302 重定向（防凭据泄露 / SSRF）
      await expect(client.head('blobs/training/aa/redirect-me.age')).rejects.toThrow();
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe('S5 编排层：增量加密推送、缺损拒传、解密取回、B9 防护与 CLI 安全', () => {
  async function seedLocalBackup(backupDir: string, backupName: string, items: Buffer[]) {
    const manifestObjs = [];
    for (const data of items) {
      const h = sha(data);
      const key = blobKey('training', h);
      const p = blobBackupObjectPath(backupDir, key);
      await mkdir(join(p, '..'), { recursive: true });
      await writeFile(p, data);
      manifestObjs.push({ domain: 'training' as const, key, size: data.length, sha256: h });
    }
    const manifest = buildBlobManifest(backupName, '2026-12-05T04:00:00.000Z', manifestObjs);
    const dumpBytes = Buffer.from(`SYNTHETIC-PG-DUMP-${backupName}`, 'utf8');
    await writeFile(join(backupDir, backupName), dumpBytes);
    await writeFile(join(backupDir, `${backupName}.blobs.json`), `${JSON.stringify(manifest, null, 2)}\n`);
    await writeFile(
      join(backupDir, `${backupName}.json`),
      `${JSON.stringify({
        file: backupName,
        bytes: dumpBytes.length,
        sha256: sha(dumpBytes),
        blobsManifest: `${backupName}.blobs.json`,
        blobCount: manifest.objects.length,
        blobDigest: manifest.digest,
      })}\n`,
    );
    return { manifest, dumpBytes };
  }

  it('完整取回缺一个附件时不发布备份文件，远端补齐后可以重试', async () => {
    const backupDir = await tempDir();
    const target = await tempDir();
    const store = new SimOffsiteStore(await tempDir());
    const kp = generateAgeKeyPair();
    const name = 'yuzu-20261205-110000-daily.dump';
    const { manifest, dumpBytes } = await seedLocalBackup(backupDir, name, [Buffer.from('fixture')]);
    const pushed = await pushOffsiteBlobs({ store, recipients: [parseAgeRecipient(kp.recipient)], backupDir, includeDumps: true });
    expect(pushed.ok).toBe(true);
    const remote = store.pathOf(offsiteBlobKey(manifest.objects[0]!.key));
    const cipher = await readFile(remote);
    await rm(remote);
    const opts = { store, backupName: name, identities: [parseAgeIdentity(kp.identity)], toBackupDir: target, withDump: true };
    const failed = await pullOffsiteBlobs(opts);
    expect(failed.ok).toBe(false);
    expect(failed.missing.map((m) => m.key)).toEqual([manifest.objects[0]!.key]);
    expect(failed.pulledDumpFiles).toEqual([]);
    for (const file of [name, `${name}.json`, `${name}.blobs.json`]) {
      await expect(stat(join(target, file))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    await writeFile(remote, cipher);
    const retry = await pullOffsiteBlobs(opts);
    expect(retry.ok).toBe(true);
    expect(retry.pulledDumpFiles).toEqual([`${name}.blobs.json`, `${name}.json`, name]);
    expect(await readFile(join(target, name))).toEqual(dumpBytes);
  });

  it('干跑 → 增量加密上传 → 删本地状态仍靠 HEAD/forbidHead 去重 → 本地损坏拒传清单与 .dump', async () => {
    const backupDir = await tempDir('yuzu-s5-bak-');
    const simDir = await tempDir('yuzu-s5-sim-');
    const kp = generateAgeKeyPair();
    const rec = parseAgeRecipient(kp.recipient);
    const id = parseAgeIdentity(kp.identity);
    const store = new SimOffsiteStore(simDir, { prefix: 'blob-offsite/v1/' });

    const b1 = Buffer.concat([Buffer.from('PLAINTEXT-MARKER-ONE-'), deterministicBytes(70_000, 11)]);
    const b2 = Buffer.concat([Buffer.from('PLAINTEXT-MARKER-TWO-'), deterministicBytes(3_000, 22)]);
    const dumpName = 'yuzu-20261205-040000-daily.dump';
    const { manifest } = await seedLocalBackup(backupDir, dumpName, [b1, b2]);
    // 额外放一份 hourly：默认跳过
    await seedLocalBackup(backupDir, 'yuzu-20261205-050000-hourly.dump', [b1]);

    // 1. 干跑不写远端也不建状态目录
    const dry = await pushOffsiteBlobs({ store, recipients: [rec], backupDir, includeDumps: true, dryRun: true });
    expect(dry.ok).toBe(true);
    expect(dry.wouldUploadBlobs).toHaveLength(2);
    expect(dry.wouldUploadFiles).toContain(offsiteDumpKey(dumpName));
    expect(await stat(store.pathOf(offsiteBlobKey(manifest.objects[0]!.key))).catch(() => null)).toBeNull();
    expect(await stat(join(backupDir, '.offsite-oss')).catch(() => null)).toBeNull();

    // 2. 正式推送：2 对象 + 清单 + 备份三件套，hourly 默认跳过
    const p1 = await pushOffsiteBlobs({ store, recipients: [rec], backupDir, includeDumps: true });
    expect(p1.ok).toBe(true);
    expect(p1.uploadedBlobs).toHaveLength(2);
    expect(p1.uploadedFiles).toContain(offsiteManifestKey(dumpName));
    expect(p1.uploadedFiles).toContain(offsiteDumpKey(dumpName));
    expect(p1.uploadedFiles.some((f) => f.includes('hourly'))).toBe(false);

    // 密文不含明文
    const cipher1 = await readFile(store.pathOf(offsiteBlobKey(blobKey('training', sha(b1)))));
    expect(cipher1.includes(Buffer.from('PLAINTEXT-MARKER-ONE-'))).toBe(false);

    // 3. 删掉本地状态目录 + 模拟纯 PutObject 只写子账号（forbidHead=true）→ 不可变 PUT 返回 already_exists，不覆盖、全部跳过
    await rm(join(backupDir, '.offsite-oss'), { recursive: true, force: true });
    store.faults.forbidHead = true;
    const p2 = await pushOffsiteBlobs({ store, recipients: [rec], backupDir, includeDumps: true });
    expect(p2.ok).toBe(true);
    expect(p2.uploadedBlobs).toEqual([]);
    expect(p2.skippedBlobs).toHaveLength(2);
    expect(await readFile(store.pathOf(offsiteBlobKey(blobKey('training', sha(b1)))))).toEqual(cipher1);
    store.faults.forbidHead = false;

    // 4. 新备份里有一个损坏的本地对象 → 拒绝上传该份清单与 .dump.age
    const badDump = 'yuzu-20261206-040000-daily.dump';
    const bBad = deterministicBytes(2_000, 99);
    await seedLocalBackup(backupDir, badDump, [bBad]);
    const badPath = blobBackupObjectPath(backupDir, blobKey('training', sha(bBad)));
    await writeFile(badPath, deterministicBytes(2_000, 100)); // 改坏字节但保持同长度
    const pBad = await pushOffsiteBlobs({ store, recipients: [rec], backupDir, includeDumps: true });
    expect(pBad.ok).toBe(false);
    expect(await stat(store.pathOf(offsiteManifestKey(badDump))).catch(() => null)).toBeNull();
    expect(await stat(store.pathOf(offsiteDumpKey(badDump))).catch(() => null)).toBeNull();

    // 5. 错误私钥与篡改远端密文 → pull 拒绝
    const wrongId = parseAgeIdentity(generateAgeKeyPair().identity);
    const badKeyPull = await pullOffsiteBlobs({ store, identities: [wrongId], backupName: dumpName, verifyOnly: true });
    expect(badKeyPull.ok).toBe(false);

    // 正常 verifyOnly 通过
    const okVerify = await pullOffsiteBlobs({ store, identities: [id], backupName: dumpName, verifyOnly: true });
    expect(okVerify.ok).toBe(true);
    expect(okVerify.verified).toHaveLength(2);

    // 篡改远端一个对象密文 1 bit → verifyOnly 失败并报告
    const targetCipherPath = store.pathOf(offsiteBlobKey(blobKey('training', sha(b2))));
    const orig = await readFile(targetCipherPath);
    const flipped = Buffer.from(orig);
    flipped[flipped.length - 1] = flipped[flipped.length - 1]! ^ 0xff;
    await writeFile(targetCipherPath, flipped);
    const tamperedPull = await pullOffsiteBlobs({ store, identities: [id], backupName: dumpName, verifyOnly: true });
    expect(tamperedPull.ok).toBe(false);
    expect(tamperedPull.missing.map((m) => m.key)).toEqual([blobKey('training', sha(b2))]);
    await writeFile(targetCipherPath, orig);

    // 6. 写回专用卷强制执行 B9 防护（same_device / marker_missing / low_space 均拒绝）
    const volDir = await tempDir('yuzu-s5-vol-');
    const noMarker = await pullOffsiteBlobs({ store, identities: [id], backupName: dumpName, destConfig: { blobDir: volDir, instance: 'dev' }, volume: { probe: okProbe() } });
    expect(noMarker.ok).toBe(false);
    expect(noMarker.lines[0]).toContain('marker_missing');

    await writeFile(join(volDir, BLOB_VOLUME_MARKER), JSON.stringify({ instance: 'dev', volume: 'v1' }));
    const sameDev = await pullOffsiteBlobs({
      store,
      identities: [id],
      backupName: dumpName,
      destConfig: { blobDir: volDir, instance: 'dev' },
      volume: { probe: okProbe({ sameDevice: true }) },
    });
    expect(sameDev.ok).toBe(false);
    expect(sameDev.lines[0]).toContain('same_device');

    const okVol = await pullOffsiteBlobs({ store, identities: [id], backupName: dumpName, destConfig: { blobDir: volDir, instance: 'dev' }, volume: { probe: okProbe() } });
    expect(okVol.ok).toBe(true);
    expect(okVol.pulled).toHaveLength(2);
  });

  it('checkOffsiteStore 探针上传回读 + checkOffsiteEncryptionKey + CLI 拒绝 --identity 明文私钥参数', async () => {
    const simDir = await tempDir('yuzu-s5-check-');
    const kp = generateAgeKeyPair();
    const other = generateAgeKeyPair();
    const store = new SimOffsiteStore(simDir, { prefix: 'blob-offsite/v1/' });

    expect(checkOffsiteEncryptionKey({}).ok).toBe(false);
    expect(checkOffsiteEncryptionKey({ AGE_RECIPIENT: kp.identity }).ok).toBe(false);
    expect(checkOffsiteEncryptionKey({ AGE_RECIPIENT: kp.recipient }).ok).toBe(true);
    expect(checkOffsiteEncryptionKey({ AGE_RECIPIENT: kp.recipient }, { identities: [parseAgeIdentity(other.identity)] }).ok).toBe(false);
    expect(checkOffsiteEncryptionKey({ AGE_RECIPIENT: kp.recipient }, { identities: [parseAgeIdentity(kp.identity)] })).toMatchObject({ ok: true, pairVerified: true });

    const probeOk = await checkOffsiteStore({
      store,
      recipients: [parseAgeRecipient(kp.recipient)],
      identities: [parseAgeIdentity(kp.identity)],
      probe: true,
    });
    expect(probeOk.ok).toBe(true);
    expect(probeOk.probeKey).toMatch(/^probes\/yuzu-offsite-probe-/);

    const probeMismatch = await checkOffsiteStore({
      store,
      recipients: [parseAgeRecipient(kp.recipient)],
      identities: [parseAgeIdentity(other.identity)],
      probe: true,
    });
    expect(probeMismatch.ok).toBe(false);

    // 参数名本身就应被拒绝。命令行只传占位字符串，连临时测试私钥也不交给子进程。
    for (const command of ['blob-offsite-pull', 'blob-offsite-check', 'blob-offsite-push']) {
      for (const form of [['--identity', 'test-placeholder'], ['--identity=test-placeholder']]) {
        const rest = command === 'blob-offsite-pull' ? ['--backup', 'yuzu-20261205-040000-daily.dump'] : [];
        await expect(execFileAsync(process.execPath, ['--import', 'tsx', 'src/server/cli.ts', command, ...form, ...rest])).rejects.toMatchObject({
          code: 1,
          stdout: '',
          stderr: expect.stringContaining('禁止通过命令行明文传入私钥'),
        });
      }
    }
  });

  it('上传状态标记按异地目标隔离：切换前缀/桶/地域/端点后不沿用旧标记跳过，且 targetId 绝不含密钥', async () => {
    const backupDir = await tempDir('yuzu-s5-ns-bk-');
    const simDirA = await tempDir('yuzu-s5-ns-a-');
    const simDirB = await tempDir('yuzu-s5-ns-b-');
    const kp = generateAgeKeyPair();
    const rec = parseAgeRecipient(kp.recipient);

    const dumpName = 'yuzu-20261207-040000-daily.dump';
    const b1 = deterministicBytes(2_048, 31);
    const b2 = deterministicBytes(3_072, 32);
    const k1 = blobKey('training', sha(b1));
    await seedLocalBackup(backupDir, dumpName, [b1, b2]);

    // 预置未分命名空间的旧版根标记，确认不会被误信而跳过
    await mkdir(join(backupDir, '.offsite-oss', 'blobs'), { recursive: true });
    await mkdir(join(backupDir, '.offsite-oss', 'files'), { recursive: true });
    await writeFile(join(backupDir, '.offsite-oss', 'blobs', k1.replaceAll('/', '__')), 'legacy\n');
    await writeFile(join(backupDir, '.offsite-oss', 'files', offsiteManifestKey(dumpName).replaceAll('/', '__')), 'legacy\n');

    const storeA1 = new SimOffsiteStore(simDirA, { prefix: 'blob-offsite/v1/', faults: { forbidHead: true } });
    const storeA2 = new SimOffsiteStore(simDirA, { prefix: 'blob-offsite/v2/', faults: { forbidHead: true } });
    const storeB1 = new SimOffsiteStore(simDirB, { prefix: 'blob-offsite/v1/', faults: { forbidHead: true } });

    // 1. 首次推向目标 A/v1：忽略根下旧标记，全量上传对象与清单/备份
    const r1 = await pushOffsiteBlobs({ store: storeA1, recipients: [rec], backupDir, includeDumps: true });
    expect(r1.ok).toBe(true);
    expect(r1.uploadedBlobs).toHaveLength(2);
    expect(r1.uploadedFiles).toContain(offsiteManifestKey(dumpName));
    expect(r1.uploadedFiles).toContain(offsiteDumpKey(dumpName));

    // 2. 同目录切换前缀到 A/v2（即便纯 PutObject forbidHead=true）：必须完整重传到新前缀
    const r2 = await pushOffsiteBlobs({ store: storeA2, recipients: [rec], backupDir, includeDumps: true });
    expect(r2.ok).toBe(true);
    expect(r2.uploadedBlobs).toHaveLength(2);
    expect(r2.uploadedFiles).toContain(offsiteManifestKey(dumpName));
    expect(r2.uploadedFiles).toContain(offsiteDumpKey(dumpName));
    expect((await stat(storeA2.pathOf(offsiteBlobKey(k1)))).isFile()).toBe(true);
    expect((await stat(storeA2.pathOf(offsiteDumpKey(dumpName)))).isFile()).toBe(true);

    // 3. 同目录切换桶/目录到 B/v1：同样必须完整重传到新目标
    const r3 = await pushOffsiteBlobs({ store: storeB1, recipients: [rec], backupDir, includeDumps: true });
    expect(r3.ok).toBe(true);
    expect(r3.uploadedBlobs).toHaveLength(2);
    expect(r3.uploadedFiles).toContain(offsiteManifestKey(dumpName));
    expect(r3.uploadedFiles).toContain(offsiteDumpKey(dumpName));
    expect((await stat(storeB1.pathOf(offsiteBlobKey(k1)))).isFile()).toBe(true);

    // 4. 切回原目标 A/v1：命中原目标命名空间标记，直接跳过不重传
    const r4 = await pushOffsiteBlobs({ store: storeA1, recipients: [rec], backupDir, includeDumps: true });
    expect(r4.ok).toBe(true);
    expect(r4.uploadedBlobs).toEqual([]);
    expect(r4.skippedBlobs).toHaveLength(2);
    expect(r4.uploadedFiles).toEqual([]);

    // 5. AliyunOssOffsiteStore.targetId 在桶/前缀/地域/端点任一变化时均不同，且绝不泄露访问凭据
    const baseOpts = {
      bucket: 'yuzu-backup-demo',
      region: 'cn-shenzhen',
      prefix: 'blob-offsite/v1/',
      accessKeyId: 'AKID_SECRET_SHOULD_NOT_LEAK',
      accessKeySecret: 'AKSEC_SECRET_SHOULD_NOT_LEAK',
      securityToken: 'STS_TOKEN_SHOULD_NOT_LEAK',
    };
    const ossBase = new AliyunOssOffsiteStore(baseOpts);
    const ossSameDefaultEp = new AliyunOssOffsiteStore({ ...baseOpts, region: 'oss-cn-shenzhen', endpoint: 'https://yuzu-backup-demo.oss-cn-shenzhen.aliyuncs.com' });
    const ossDiffBucket = new AliyunOssOffsiteStore({ ...baseOpts, bucket: 'yuzu-backup-other' });
    const ossDiffPrefix = new AliyunOssOffsiteStore({ ...baseOpts, prefix: 'blob-offsite/v2/' });
    const ossDiffRegion = new AliyunOssOffsiteStore({ ...baseOpts, region: 'cn-guangzhou' });
    const ossDiffEndpoint = new AliyunOssOffsiteStore({ ...baseOpts, endpoint: 'http://127.0.0.1:19991', allowInsecureLocal: true });

    expect(ossBase.targetId).toBe(ossSameDefaultEp.targetId);
    expect(new Set([ossBase.targetId, ossDiffBucket.targetId, ossDiffPrefix.targetId, ossDiffRegion.targetId, ossDiffEndpoint.targetId]).size).toBe(5);
    for (const s of [ossBase, ossDiffEndpoint]) {
      expect(s.targetId).not.toContain('AKID_SECRET');
      expect(s.targetId).not.toContain('AKSEC_SECRET');
      expect(s.targetId).not.toContain('STS_TOKEN');
    }
  });
});
