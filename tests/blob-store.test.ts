// 附件存到库外（QM14 S1，docs/BLOB_OFFLOAD.md 第 4.4 节）：对象存储这一层（不连数据库）。local 后端的卷防护、sim 后端的故障注入、
// 写的顺序（临时文件 → 改名 → 读回核对）、读整份不给半截内容。全部用合成数据、写在临时目录里。

import { chmod, mkdtemp, readdir, rm, stat, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { test } from './steps';
import { AppError } from '../src/server/lib/errors';
import { BLOB_VOLUME_MARKER, blobKey, FsBlobStore, openLocalBlobStore, parseBlobKey, type VolumeProbe } from '../src/server/lib/blob-store';
import { sha256Hex as sha } from './blob-kit';

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'yuzu-blob-'));
  dirs.push(d);
  return d;
}
/** 固定种子的合成字节 */
function bytes(n: number, seed = 1): Buffer {
  const b = Buffer.alloc(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    b[i] = x >>> 24;
  }
  return b;
}
async function readAll(s: AsyncIterable<unknown>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const c of s) parts.push(c as Buffer);
  return Buffer.concat(parts);
}
/** 期待抛出 AppError，返回它 */
async function rejects(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('应当报错');
}
/** 卷上除了标记文件与空的临时目录以外有没有东西（拒绝写时不能留下任何东西） */
async function written(dir: string): Promise<string[]> {
  const names = (await readdir(dir)).filter((n) => n !== BLOB_VOLUME_MARKER && n !== '.tmp');
  const tmp = await readdir(join(dir, '.tmp')).catch(() => []);
  return [...names, ...tmp.map((n) => `.tmp/${n}`)];
}

/** 用例里的卷：设备号与根目录不同、空间够（临时目录一般与根目录同一个设备，换掉取设备号与空间的办法） */
const okProbe = (over: Partial<{ sameDevice: boolean; free: number; total: number }> = {}): VolumeProbe => ({
  device: async (p) => (p === '/' ? 1 : over.sameDevice ? 1 : 2),
  space: async () => ({ free: over.free ?? 100 * 1024 ** 3, total: over.total ?? 200 * 1024 ** 3 }),
});
async function localVolume(marker: unknown = { instance: 'test', volume: 'blob-1' }, probe = okProbe()) {
  const dir = await tempDir();
  if (marker !== null) await writeFile(join(dir, BLOB_VOLUME_MARKER), typeof marker === 'string' ? marker : JSON.stringify(marker));
  return { dir, store: new FsBlobStore({ kind: 'local', dir, volume: { instance: 'test', probe } }) };
}

describe('对象存储：key', () => {
  it('按内容寻址 <安全域>/<摘要前两位>/<摘要>；不认识的 key（路径穿越、前缀对不上）拒绝', () => {
    const h = sha(Buffer.from('x'));
    expect(blobKey('training', h)).toBe(`training/${h.slice(0, 2)}/${h}`);
    expect(parseBlobKey(`oa/${h.slice(0, 2)}/${h}`)).toEqual({ domain: 'oa', sha256: h });
    expect(() => parseBlobKey(`training/../${h}`)).toThrow();
    expect(() => parseBlobKey(`training/zz/${h}`)).toThrow();
    expect(() => parseBlobKey(`mp/${h.slice(0, 2)}/${h}`)).toThrow();
    expect(() => blobKey('training', 'abc')).toThrow();
  });
});

describe('local 后端：卷的防护（B9）', () => {
  const body = bytes(1024);
  it('标记文件不在（卷没挂、落在系统盘的空目录）：拒绝写、健康检查报 marker_missing，卷上什么也不留', async () => {
    const { dir, store } = await localVolume(null);
    expect(await store.health()).toEqual({ ok: false, problem: 'marker_missing' });
    const e = await rejects(store.put('training', sha(body), body, body.length));
    expect(e.status).toBe(503);
    expect(e.code).toBe('BLOB_STORE_UNAVAILABLE');
    expect(e.message).toBe('附件存储不可用，请联系管理员');
    expect(await written(dir)).toEqual([]);
  });

  it('挂错（别的实例的卷、标记文件坏了、没写卷编号）：拒绝写，报 marker_mismatch', async () => {
    for (const marker of [{ instance: 'prod', volume: 'blob-1' }, 'not json', { instance: 'test' }, { instance: 'test', volume: '  ' }]) {
      const { dir, store } = await localVolume(marker);
      expect(await store.health()).toEqual({ ok: false, problem: 'marker_mismatch' });
      expect((await rejects(store.put('training', sha(body), body, body.length))).details).toEqual({ problem: 'marker_mismatch' });
      expect(await written(dir)).toEqual([]);
    }
  });

  it('和根目录在同一个设备上（不是独立挂载）：拒绝写，报 same_device', async () => {
    const { dir, store } = await localVolume(null, okProbe({ sameDevice: true }));
    await writeFile(join(dir, BLOB_VOLUME_MARKER), JSON.stringify({ instance: 'test', volume: 'blob-1' }));
    expect(await store.health()).toEqual({ ok: false, problem: 'same_device' });
    await rejects(store.put('training', sha(body), body, body.length));
    expect(await written(dir)).toEqual([]);
  });

  it('剩余空间低于阈值（5 GB 与 5% 取大）：拒绝写，报 low_space', async () => {
    // 4 GB 剩余 < 5 GB
    const a = await localVolume(null, okProbe({ free: 4 * 1024 ** 3 }));
    await writeFile(join(a.dir, BLOB_VOLUME_MARKER), JSON.stringify({ instance: 'test', volume: 'v' }));
    expect(await a.store.health()).toEqual({ ok: false, problem: 'low_space' });
    // 6 GB 剩余，但总量 200 GB 的 5% 是 10 GB
    const b = await localVolume(null, okProbe({ free: 6 * 1024 ** 3, total: 200 * 1024 ** 3 }));
    await writeFile(join(b.dir, BLOB_VOLUME_MARKER), JSON.stringify({ instance: 'test', volume: 'v' }));
    expect(await b.store.health()).toEqual({ ok: false, problem: 'low_space' });
    await rejects(b.store.put('training', sha(body), body, body.length));
    expect(await written(b.dir)).toEqual([]);
  });

  it('卷都对：写好、读回；文件在 <安全域>/<前两位>/<摘要>', async () => {
    const { dir, store } = await localVolume();
    expect(await store.health()).toEqual({ ok: true, problem: null });
    const r = await store.put('training', sha(body), body, body.length);
    expect(r).toEqual({ key: blobKey('training', sha(body)), existed: false });
    expect((await stat(join(dir, 'training', sha(body).slice(0, 2), sha(body)))).size).toBe(1024);
    expect(await readAll(await store.get(r.key, body.length))).toEqual(body);
    expect(await readdir(join(dir, '.tmp'))).toEqual([]);
  });

  it('YUZU_BLOB_DIR 指错目录（不在、是文件）、权限不对：启动报错', async () => {
    const dir = await tempDir();
    await expect(openLocalBlobStore(join(dir, 'nope'), { instance: 'test' })).rejects.toThrow('YUZU_BLOB_DIR 指的目录不存在');
    await writeFile(join(dir, 'file'), 'x');
    await expect(openLocalBlobStore(join(dir, 'file'), { instance: 'test' })).rejects.toThrow('YUZU_BLOB_DIR 不是目录');
    // 卷的标记不对不挡启动（库里的旧附件照旧能读），只拒绝写
    const ok = await openLocalBlobStore(dir, { instance: 'test' });
    expect((await ok.health()).ok).toBe(false);
  });

  it.skipIf(process.getuid?.() === 0)('YUZU_BLOB_DIR 没有写权限：启动报错（root 跑用例时不看权限，跳过）', async () => {
    const dir = await tempDir();
    await chmod(dir, 0o500);
    try {
      await expect(openLocalBlobStore(dir, { instance: 'test' })).rejects.toThrow('YUZU_BLOB_DIR 没有读写权限');
    } finally {
      await chmod(dir, 0o700);
    }
  });
});

test('sim 后端：写', async ({ step }) => {
  await step('同一内容再写一次：已有同 key、内容对得上，直接算写好（同一编号重提）', async () => {
    const store = new FsBlobStore({ kind: 'sim', dir: await tempDir() });
    const b = bytes(3000);
    expect((await store.put('oa', sha(b), b, b.length)).existed).toBe(false);
    expect((await store.put('oa', sha(b), b, b.length)).existed).toBe(true);
    // 域与域之间不去重：同一份内容在另一个安全域是另一个对象
    expect((await store.put('erp', sha(b), b, b.length)).existed).toBe(false);
  });
  await step('同一内容并发写两次：两次都算写好，只有一个对象，临时文件都清掉', async () => {
    const dir = await tempDir();
    const store = new FsBlobStore({ kind: 'sim', dir, faults: { delayMs: 5 } });
    const b = bytes(256 * 1024, 7);
    const [x, y] = await Promise.all([store.put('training', sha(b), b, b.length), store.put('training', sha(b), b, b.length)]);
    expect(x.key).toBe(y.key);
    expect(await readdir(join(dir, 'training', sha(b).slice(0, 2)))).toEqual([sha(b)]);
    expect(await readdir(join(dir, '.tmp'))).toEqual([]);
    expect(await readAll(await store.get(x.key))).toEqual(b);
  });
  await step('流式写（分几段来）照样核对；内容与摘要、长度对不上：422，临时文件删掉，不留对象', async () => {
    const dir = await tempDir();
    const store = new FsBlobStore({ kind: 'sim', dir });
    const b = bytes(10_000, 3);
    async function* parts() {
      for (let i = 0; i < b.length; i += 4096) yield b.subarray(i, i + 4096);
    }
    expect((await store.put('design', sha(b), parts(), b.length)).existed).toBe(false);
    const other = bytes(10_000, 4);
    const e1 = await rejects(store.put('design', sha(other), b, b.length));
    expect([e1.status, e1.code]).toEqual([422, 'BLOB_DIGEST_MISMATCH']);
    const e2 = await rejects(store.put('design', sha(other), other, other.length - 1));
    expect(e2.code).toBe('BLOB_DIGEST_MISMATCH');
    expect(await readdir(join(dir, '.tmp'))).toEqual([]);
    expect(await store.stat(blobKey('design', sha(other)))).toBeNull();
  });
  await step('写到一半写满（ENOSPC）：这一次失败（503），临时文件删掉，没有对象；空间回来以后同一内容照常写', async () => {
    const dir = await tempDir();
    const store = new FsBlobStore({ kind: 'sim', dir, faults: { enospcAfterBytes: 5000 } });
    const b = bytes(12_000, 9);
    const e = await rejects(store.put('training', sha(b), b, b.length));
    expect([e.status, e.code, e.details]).toEqual([503, 'BLOB_STORE_UNAVAILABLE', { problem: 'enospc' }]);
    expect(await readdir(join(dir, '.tmp'))).toEqual([]);
    expect(await store.stat(blobKey('training', sha(b)))).toBeNull();
    delete store.faults.enospcAfterBytes;
    expect((await store.put('training', sha(b), b, b.length)).existed).toBe(false);
  });
  await step('写不进去（掉盘）：503，健康检查报出来', async () => {
    const store = new FsBlobStore({ kind: 'sim', dir: await tempDir(), faults: { unavailable: true } });
    const b = bytes(10);
    expect(await store.health()).toEqual({ ok: false, problem: 'simulated' });
    expect((await rejects(store.put('media', sha(b), b, b.length))).code).toBe('BLOB_STORE_UNAVAILABLE');
  });
  await step('写到一半进程退出：留下的临时文件不算对象，下次启动清理（只清旧的，正在写的不动）；同一内容重提照常', async () => {
    const dir = await tempDir();
    const store = new FsBlobStore({ kind: 'sim', dir });
    const b = bytes(4000, 11);
    await store.put('training', sha(bytes(1)), bytes(1), 1); // 建出 .tmp
    const stale = join(dir, '.tmp', `${sha(b)}.99999.dead`);
    const fresh = join(dir, '.tmp', `${sha(b)}.99998.live`);
    await writeFile(stale, b.subarray(0, 1500));
    await writeFile(fresh, b.subarray(0, 100));
    const old = new Date(Date.now() - 60 * 60_000);
    await utimes(stale, old, old);
    expect(await store.stat(blobKey('training', sha(b)))).toBeNull();
    expect(await store.cleanupTemp()).toBe(1);
    expect(await readdir(join(dir, '.tmp'))).toEqual([`${sha(b)}.99998.live`]);
    expect((await store.put('training', sha(b), b, b.length)).existed).toBe(false);
  });
});

test('sim 后端：读', async ({ step }) => {
  async function stored(n = 9000) {
    const dir = await tempDir();
    const store = new FsBlobStore({ kind: 'sim', dir });
    const b = bytes(n, 21);
    const { key } = await store.put('training', sha(b), b, b.length);
    return { store, key, b, path: store.pathOf(key) };
  }

  await step('读一段（Range）：给 [start, end] 两头都含', async () => {
    const { store, key, b } = await stored();
    expect(await readAll(await store.getRange(key, 0, 4))).toEqual(b.subarray(0, 5));
    expect(await readAll(await store.getRange(key, 8000, 8999))).toEqual(b.subarray(8000));
    expect(await store.stat(key)).toEqual({ size: 9000 });
  });
  await step('读到坏字节（摘要不符）：整份读报 BLOB_CORRUPT，不给半截内容；长度不对同样', async () => {
    const { store, key, b, path } = await stored();
    const bad = Buffer.from(b);
    bad[4500] = bad[4500]! ^ 0xff;
    await writeFile(path, bad);
    const e = await rejects(store.get(key, b.length));
    expect([e.status, e.code]).toEqual([500, 'BLOB_CORRUPT']);
    // 读一段不核对整体摘要（后台核对另外跑）
    expect((await readAll(await store.getRange(key, 0, 9))).length).toBe(10);
    // 比登记的短：整份读、读到尾巴的一段都报错
    await writeFile(path, b);
    await truncate(path, 8000);
    expect((await rejects(store.get(key, b.length))).code).toBe('BLOB_CORRUPT');
    expect((await rejects(store.getRange(key, 7000, 8999))).code).toBe('BLOB_CORRUPT');
  });
  await step('对象丢了：整份、一段都报 BLOB_MISSING；stat 为空；remove 不在的也不报错', async () => {
    const { store, key } = await stored();
    await store.remove(key);
    expect(await store.stat(key)).toBeNull();
    expect((await rejects(store.get(key))).code).toBe('BLOB_MISSING');
    expect((await rejects(store.getRange(key, 0, 1))).code).toBe('BLOB_MISSING');
    await store.remove(key);
  });
});

test('S4 隔离区与列表（quarantine / restoreQuarantined / removeQuarantined / listObjects）', async ({ step }) => {
  await step('quarantine 移入同卷 .quarantine/<key>、restoreQuarantined 校验摘要原样拿回、removeQuarantined 删除隔离副本', async () => {
    const dir = await tempDir();
    const store = new FsBlobStore({ kind: 'sim', dir });
    const b = bytes(4096, 31);
    const h = sha(b);
    const { key } = await store.put('training', h, b, b.length);

    expect((await store.listObjects('training')).map((f) => f.key)).toEqual([key]);
    expect(await store.quarantine(key)).toBe('moved');
    expect(await store.stat(key)).toBeNull();
    expect((await stat(store.quarantinePathOf(key))).size).toBe(b.length);
    // 再次隔离同一 key 幂等返回 already_quarantined
    expect(await store.quarantine(key)).toBe('already_quarantined');
    // listObjects 不含隔离区文件
    expect(await store.listObjects('training')).toEqual([]);

    // 拿回并校验内容完好
    expect(await store.restoreQuarantined(key, h, b.length)).toBe('restored');
    expect(await readAll(await store.get(key, b.length))).toEqual(b);
    expect(await stat(store.quarantinePathOf(key)).catch(() => null)).toBeNull();

    // 再次隔离后损坏隔离文件：restoreQuarantined 报 corrupt 不覆盖在线目录
    expect(await store.quarantine(key)).toBe('moved');
    const bad = Buffer.from(b);
    bad[100] = bad[100]! ^ 0xff;
    await writeFile(store.quarantinePathOf(key), bad);
    expect(await store.restoreQuarantined(key, h, b.length)).toBe('corrupt');
    expect(await store.stat(key)).toBeNull();

    // 删除隔离副本
    expect(await store.removeQuarantined(key)).toBe(true);
    expect(await store.removeQuarantined(key)).toBe(false);
    expect(await store.quarantine(key)).toBe('missing');
  });
  await step('隔离期内同内容再次 put：通过硬链接复活在线文件且不提前删隔离副本（事务回滚不破坏隔离区）', async () => {
    const dir = await tempDir();
    const store = new FsBlobStore({ kind: 'sim', dir });
    const b = bytes(2048, 37);
    const h = sha(b);
    const { key } = await store.put('training', h, b, b.length);
    expect(await store.quarantine(key)).toBe('moved');

    const res = await store.put('training', h, b, b.length);
    expect(res).toEqual({ key, existed: true });
    expect(await readAll(await store.get(key, b.length))).toEqual(b);
    // 隔离副本保留到调用方事务提交后再显式 removeQuarantined
    expect((await stat(store.quarantinePathOf(key))).size).toBe(b.length);
    expect(await store.removeQuarantined(key)).toBe(true);
    expect(await readAll(await store.get(key, b.length))).toEqual(b);
  });
  await step('local 后端防护：low_space 允许 quarantine/restore/remove/listObjects（用于腾空间），但 marker_missing/same_device 一律拒绝', async () => {
    const b = bytes(1024, 41);
    const h = sha(b);
    const ok = await localVolume();
    const { key } = await ok.store.put('training', h, b, b.length);

    // 卷空间低（low_space）：禁止新写 put，但允许隔离、扫描、拿回与删除释放空间
    const lowStore = new FsBlobStore({ kind: 'local', dir: ok.dir, volume: { instance: 'test', probe: okProbe({ free: 1024 ** 3 }) } });
    expect(await lowStore.health()).toEqual({ ok: false, problem: 'low_space' });
    expect((await rejects(lowStore.put('training', sha(bytes(10, 42)), bytes(10, 42), 10))).code).toBe('BLOB_STORE_UNAVAILABLE');
    expect((await lowStore.listObjects('training')).map((f) => f.key)).toEqual([key]);
    expect(await lowStore.quarantine(key)).toBe('moved');
    expect(await lowStore.restoreQuarantined(key, h, b.length)).toBe('restored');
    expect(await lowStore.quarantine(key)).toBe('moved');
    expect(await lowStore.removeQuarantined(key)).toBe(true);

    // 同设备或标记缺失：所有隔离与扫描操作均报 BLOB_STORE_UNAVAILABLE
    const sameDev = new FsBlobStore({ kind: 'local', dir: ok.dir, volume: { instance: 'test', probe: okProbe({ sameDevice: true }) } });
    expect((await rejects(sameDev.listObjects())).code).toBe('BLOB_STORE_UNAVAILABLE');
    expect((await rejects(sameDev.quarantine(key))).code).toBe('BLOB_STORE_UNAVAILABLE');
    expect((await rejects(sameDev.restoreQuarantined(key, h, b.length))).code).toBe('BLOB_STORE_UNAVAILABLE');
    expect((await rejects(sameDev.removeQuarantined(key))).code).toBe('BLOB_STORE_UNAVAILABLE');

    const noMarker = await localVolume(null);
    expect((await rejects(noMarker.store.listObjects())).code).toBe('BLOB_STORE_UNAVAILABLE');
  });
});
