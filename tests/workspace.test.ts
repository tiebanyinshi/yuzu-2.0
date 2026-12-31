import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { test } from './steps';
import { useTemplate } from './test-db-mode';
// @ts-expect-error CLI 只需 Node 内置模块
import { pgArgs } from '../scripts/workspace/pg-client.mjs';
// @ts-expect-error CLI 只需 Node 内置模块
import { allocate } from '../scripts/workspace/dispatch.mjs';
// @ts-expect-error CLI 只需 Node 内置模块
import { compareHandoff, officialOrigin } from '../scripts/workspace/source.mjs';
// @ts-expect-error CLI 只需 Node 内置模块
import { originOf, probe } from '../scripts/workspace/probe.mjs';
// @ts-expect-error CLI 只需 Node 内置模块
import { labArgs, labBatches, localEndpoint, localPort, sharedWorkers } from '../scripts/workspace/lab.mjs';

describe('跨机器交接', () => {
  it('按已占用范围、合并结果和优先级分工，夜间只接一项明确委托', () => {
    const task = (id: string, path: string, after: string[] = []) => ({ id, paths: [path], night: true, after });
    const tasks = [
      task('done', 'tests/old.test.ts'),
      task('busy', 'tests/open.test.ts'),
      task('tree', 'tests/hold'),
      task('waiting', 'tests/next.test.ts', ['busy']),
      task('money', 'src/shared/money.ts'),
      { ...task('day', 'tests/day.test.ts'), night: false },
      task('first', 'tests/Sale.test.ts', ['done']),
      task('overlap', 'tests/sale.test.ts'),
      task('other', 'tests/other.test.ts'),
      task('owner', 'tests/open.test.ts'),
    ];
    const facts = {
      occupied: [{ path: 'tests/hold/item.test.ts', owner: '#8' }],
      states: new Map([
        ['done', { state: 'merged' }],
        ['owner', { state: 'active' }],
      ]),
    };
    const ready = (night: boolean) => allocate(tasks, { ...facts, night }).flatMap((t: { state: string; id: string }) => (t.state === 'ready' ? [t.id] : []));
    expect(ready(false)).toEqual(['money', 'day', 'first', 'other']);
    expect(ready(true)).toEqual(['first']);
    expect(() => allocate([task('bad', 'docs/../file')], facts)).toThrow('路径');
    expect(() => allocate([task('loop', 'tests/cycle.test.ts', ['loop'])], facts)).toThrow('依赖顺序');
  });
  const fact = { schema: 1, repository: 'tiebanyinshi/yuzu-2.0', head: 'a'.repeat(40), base: 'b'.repeat(40), files: ['a.ts'], tree: 'tree', lockSha256: 'lock' };
  test('源码交接、版本核对与官方来源', async ({ step }) => {
    await step('交接不依赖 JSON 字段先后，也不接受额外字段或遗漏', () => {
      expect(compareHandoff(fact, Object.fromEntries(Object.entries(fact).reverse()))).toEqual({ match: true, head: fact.head, base: fact.base, files: 1 });
      for (const change of [{ head: fact.base }, { base: fact.head }, { files: [] }, { lockSha256: 'other' }, { tree: null }, { action: 'run' }, { repository: undefined }])
        expect(() => compareHandoff(fact, { ...fact, ...change })).toThrow('交接不一致');
    });
    await step('打包只接受官方 Git 仓库', () => {
      for (const prefix of ['https://github.com/', 'git@github.com:', 'ssh://git@github.com/']) expect(officialOrigin(prefix + fact.repository + '.git')).toBe(true);
      for (const other of [null, 'yuzu.bundle', 'https://github.com/other/yuzu-2.0', 'https://github.com/' + fact.repository + '-old']) expect(officialOrigin(other)).toBe(false);
    });
  });
});

const expected = { instance: 'demo', commit: 'c'.repeat(40), version: '8.4.0' };
const client = '/assets/index_1-2.js';
const root = 'https://app.example.test';
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const js = (value: string) => new Response(value, { headers: { 'content-type': 'application/javascript' } });
function transport(changes: Record<string, () => Response> = {}) {
  const requests: string[] = [];
  const get = async (url: string, options: RequestInit) => {
    expect(options.method).toBe('GET');
    expect(options.redirect).toBe('error');
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(url.startsWith(root + '/')).toBe(true);
    const path = url.slice(root.length);
    requests.push(path);
    if (changes[path]) return changes[path]();
    switch (path) {
      case '/api/ping':
        return json({ ...expected, ok: true, client });
      case '/api/health':
        return json({ ...expected, ok: true, blobStore: { ok: true } });
      case '/':
        return new Response('<html><script type="module" src="' + client + '"></script>', { headers: { 'content-type': 'text/html' } });
      case client:
        return js('export {}');
      default:
        throw new Error('请求路径不正确');
    }
  };
  return { get, requests };
}

test('检查页面、心跳、查库与附件状态', async ({ step }) => {
  await step('同一版本、完整提交、实例与实际客户端脚本，附件未配置单独表示', async () => {
    const { get, requests } = transport();
    expect(await probe(root, expected, get)).toMatchObject({ ...expected, ok: true, db: true, blob: true, client, retries: [] });
    expect(requests).toEqual(['/api/ping', '/api/health', '/', client]);
    const noBlob = transport({
      '/api/ping': () => json({ ...expected, ok: true, client, upgradeRemainingMs: 0 }),
      '/api/health': () => json({ ...expected, ok: true, blobStore: null }),
    });
    const result = await probe(root, expected, noBlob.get);
    expect(result.blob).toBeNull();
    expect(result).not.toHaveProperty('clockSkewMs');
  });
  await step('即使版本正确，升级期间也不报就绪', async () => {
    for (const upgradeRemainingMs of [5000, '错误正文']) {
      const { get, requests } = transport({ '/api/ping': () => json({ ...expected, ok: true, client, upgradeRemainingMs }) });
      await expect(probe(root, expected, get)).rejects.toThrow(upgradeRemainingMs === 5000 ? '升级中，尚未就绪' : '升级状态异常，尚未就绪');
      expect(requests).toEqual(['/api/ping']);
    }
  });
  await step('指定门店时区后，心跳和查库各自核对时区与一分钟钟差', async () => {
    const timezone = 'Asia/Shanghai';
    const now = Date.parse('2026-12-31T16:01:00.000Z');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const sample = (ms: number) => ({ timezone, time: new Date(now + ms).toISOString() });
    const replies = (ping: object, health: object) =>
      transport({
        '/api/ping': () => json({ ...expected, ok: true, client, ...ping }),
        '/api/health': () => json({ ...expected, ok: true, blobStore: null, ...health }),
      });
    try {
      const strict = { ...expected, timezone };
      const { get, requests } = replies(sample(-59_999), sample(59_999));
      expect(await probe(root, strict, get)).toMatchObject({ ok: true, timezone, clockSkewMs: { '/api/ping': -59_999, '/api/health': 59_999 } });
      expect(requests).toEqual(['/api/ping', '/api/health', '/', client]);
      for (const bad of [{ ...sample(0), timezone: 'UTC' }, sample(-120_000), sample(60_000), { timezone }, { timezone, time: '错误正文' }, {}]) {
        await expect(probe(root, strict, replies(bad, sample(0)).get)).rejects.toThrow(/ping.*(时区|时间|钟差)/);
        await expect(probe(root, strict, replies(sample(0), bad).get)).rejects.toThrow(/health.*(时区|时间|钟差)/);
      }
      for (const invalid of ['', '+08:00', 'Unknown/Zone']) await expect(probe(root, { ...expected, timezone: invalid }, get)).rejects.toThrow('门店时区名');
      expect(requests).toHaveLength(4);
    } finally {
      clock.mockRestore();
    }
  });
  await step('仅一次连接重试并保留首错', async () => {
    let count = 0;
    const { get } = transport({
      '/api/ping': () => {
        if (!count++) throw new DOMException('超时', 'TimeoutError');
        return json({ ...expected, ok: true, client });
      },
    });
    expect((await probe(root, expected, get)).retries).toEqual([{ path: '/api/ping', code: 'TimeoutError' }]);
    expect(count).toBe(2);
    const failed = transport({
      '/api/ping': () => {
        throw new DOMException('无法连接', 'TimeoutError');
      },
    });
    await expect(probe(root, expected, failed.get)).rejects.toThrow('重试次数 1');
    expect(failed.requests).toHaveLength(2);
  });
  await step('接口失败、字段漂移、正文异常、附件异常都不能报通过', async () => {
    const changes: Record<string, () => Response>[] = [
      { '/api/ping': () => json({ message: '不回显响应正文' }, 503) },
      { '/api/ping': () => json({ ...expected, ok: true, client: '/assets/wrong.js' }) },
      { '/api/health': () => json({ ...expected, ok: true, blobStore: { ok: false } }) },
      { '/api/health': () => json({ ...expected, ok: true, instance: 'prod', blobStore: null }) },
      { '/api/health': () => json({ ...expected, ok: true, commit: 'd'.repeat(40), blobStore: null }) },
      { '/api/health': () => json({ ...expected, ok: true, version: '8.4.1', blobStore: null }) },
      { '/api/health': () => json({ ...expected, ok: false, blobStore: null }) },
      { '/api/health': () => new Response('{', { headers: { 'content-type': 'application/json' } }) },
      { '/api/health': () => json('a'.repeat(524289)) },
      { '/': () => new Response('<script src="/assets/../wrong.js"></script>', { headers: { 'content-type': 'text/html' } }) },
      { [client]: () => js(' \n <html>') },
      { [client]: () => js('   ') },
      { [client]: () => json('fallback') },
    ];
    for (const change of changes) {
      const { get, requests } = transport(change);
      await expect(probe(root, expected, get)).rejects.toThrow(/响应|内容|超时|入口|附件|实例|脚本|JSON/);
      expect(new Set(requests).size).toBe(requests.length);
    }
  });
  await step('不接受带参数、路径、登录信息或外部明文 HTTP 的地址', () => {
    for (const u of ['http://app.example.test', root + '/path', root + '?x=1', root + '#x', 'https://test@app.example.test', 'file:///tmp']) expect(() => originOf(u)).toThrow();
    expect(originOf('http://127.0.0.1:3333/')).toBe('http://127.0.0.1:3333');
  });
});

describe('一次性库边界', () => {
  it('逐个指定实际测试文件，按文件数限并发', () => {
    const file = 'tests/inventory.test.ts';
    expect(labArgs(['--workers=4', file])).toEqual({ files: [file], workers: 1 });
    for (const args of [
      [],
      [file, file],
      ['--workers=0', file],
      ['--workers=2', '--workers=4', file],
      ['--workers=8', file],
      ['tests/none-unlisted.test.ts'],
      ['tests/../inventory.test.ts'],
      ['--watch'],
    ])
      expect(() => labArgs(args)).toThrow();
  });
  it('按最近用时分批，新增文件、尾批、指定串行都恰好执行一次', () => {
    expect(sharedWorkers(6, false, ['self'], 'self')).toBe(6);
    expect(sharedWorkers(6, false, ['other', 'self'], 'self')).toBe(2);
    expect(sharedWorkers(4, true, ['self', 'other'], 'self')).toBe(4);
    expect(sharedWorkers(1, false, ['other'], 'self')).toBe(1);
    const files = Array.from({ length: 506 }, (_, i) => 'tests/part-' + i + '.test.ts');
    const times = { [files[100]!]: 2, [files[9]!]: 6 };
    for (const workers of [1, 2, 4, 6]) {
      for (const n of [1, 2, 19, 20, 21, 59, 60, 61, 80, 81, 120, 121, 239, 242, 506]) {
        const selected = Object.freeze(files.slice(0, n));
        const batches: string[][] = labBatches(selected, workers, times);
        expect(batches).toHaveLength(workers === 1 ? 1 : Math.ceil(n / (10 * workers)));
        expect(batches.flat().sort()).toEqual([...selected].sort());
        if (n > 100) {
          expect(batches[0]![0]).toBe(files[9]);
          expect(batches.length === 1 ? batches[0]![1] : batches[1]![0]).toBe(files[100]);
        }
        const sizes = batches.map((batch) => batch.length);
        expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
        if (workers > 1) expect(batches.every((batch) => batch.length > 0 && batch.length <= 10 * workers)).toBe(true);
      }
    }
  });
  it('门店时区仅接受一个有效的时区名，允许独立选择并发数', () => {
    const file = 'tests/inventory.test.ts';
    expect(labArgs([file, '--workers=2', '--timezone=Etc/GMT-1'])).toEqual({ files: [file], workers: 1, timezone: 'Etc/GMT-1' });
    expect(labArgs(['--timezone=Asia/Shanghai', file]).timezone).toBe('Asia/Shanghai');
    for (const args of [['--timezone='], ['--timezone=Nowhere/Shop'], ['--timezone=UTC', '--timezone=UTC'], ['--timezone=+18:00'], ['--timezone=Asia/Shanghai', '--workers=0']])
      expect(() => labArgs([...args, file])).toThrow();
  });
  test('本机套接字、端口与模板库隔离', async ({ step }) => {
    await step('已选 Docker 上下文优先，测试和备份固定到同一个本机套接字', () => {
      const local = 'unix:///var/run/docker.sock';
      const pipe = 'npipe:////./pipe/docker_engine';
      const named = { DOCKER_HOST: local, DOCKER_CONTEXT: 'desktop' };
      expect(localEndpoint(named, (name: string) => (name === 'desktop' ? pipe : ''))).toBe(pipe);
      expect(localEndpoint({ DOCKER_HOST: local }, () => 'unexpected')).toBe(local);
      expect(localEndpoint({}, () => local)).toBe(local);
      for (const endpoint of ['tcp://host:2376', 'ssh://remote', 'npipe:////host/pipe/shared', 'unix://relative', local + '\n' + local, '']) {
        expect(() => localEndpoint(named, () => endpoint)).toThrow(/本机 Docker/);
      }
    });
    await step('端口只接受唯一 IPv4 回环映射', () => {
      expect(localPort('127.0.0.1:50123\n')).toBe(50123);
      for (const port of ['0.0.0.0:1201', '127.0.0.1:2\n127.0.0.1:3', '127.0.0.1:0', '127.0.0.1:65536', '']) expect(() => localPort(port)).toThrow();
    });
    await step('保留单库默认与并行配置，显式模板另限一次性库', () => {
      const legacy = 'postgres://localhost:5432/yuzu-ci-test';
      const temp = 'postgres://127.0.0.1:50000/yuzu_test_0123456789ab';
      expect(useTemplate(1, false, legacy)).toBe(false);
      expect(useTemplate(2, false, legacy)).toBe(true);
      expect(useTemplate(1, true, temp)).toBe(true);
      for (const url of [legacy, temp.replace('127.0.0.1', 'db.example.test'), temp + '?host=other', temp.replace('0123456789ab', 'prod')]) expect(() => useTemplate(1, true, url)).toThrow();
      for (const url of [legacy + 'a'.repeat(53), legacy + '%22']) expect(() => useTemplate(4, false, url)).toThrow();
    });
  });
});

describe('测试容器内的 PostgreSQL 客户端', () => {
  const port = 49001;
  const db = 'yuzu_test_abc';
  const file = resolve('test.dump');
  const env = { PGHOST: '127.0.0.1', PGPORT: '49001', PGUSER: 'postgres', PGDATABASE: db };
  const restore = (addr: string) => ['--no-owner', '--exit-on-error', '-d', addr, file];
  test('同容器备份和外部地址拒绝', async ({ step }) => {
    await step('只向同一个容器传合法库名，文件通过标准流', () => {
      expect(pgArgs('pg_dump', ['-Fc', '-f', file], env, port)).toEqual({ dump: true, file, client: ['pg_dump', '-U', 'postgres', '-Fc', '-d', db] });
      const fromUrl = pgArgs('pg_restore', restore('postgres://postgres@127.0.0.1:49001/' + db), {}, port);
      expect(fromUrl).toEqual(pgArgs('pg_restore', restore(db), env, port));
      expect(fromUrl.client).toEqual(['pg_restore', '-U', 'postgres', '--no-owner', '--exit-on-error', '-d', db]);
    });
    await step('拒绝外部地址、错误端口、非测试库及不认识的参数', () => {
      for (const input of ['prod', 'postgres://postgres@127.0.0.1:49002/' + db, 'postgres://postgres@db.example.test:49001/' + db, 'postgres://postgres@127.0.0.1:49001/' + db + '?x=1'])
        expect(() => pgArgs('pg_restore', restore(input), env, port)).toThrow();
      expect(() => pgArgs('pg_dump', ['-Fc', '-f', file], { ...env, PGPORT: '49003' }, port)).toThrow();
      expect(() => pgArgs('pg_dump', ['-Fc', '-f', 'relative'], env, port)).toThrow();
      expect(() => pgArgs('pg_restore', [...restore(db), 'extra'], env, port)).toThrow();
    });
  });
});
