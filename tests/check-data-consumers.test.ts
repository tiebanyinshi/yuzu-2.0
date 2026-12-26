// 价格、名称、上下架的读写清单（scripts/check-data-consumers.mjs，check:code 第 13–15 条，docs/DATA_CONSUMERS.md）：
// 每条规则各有「该拦的拦住」「不该拦的放过」；仓库现在的样子与登记表对得上由 `npm run check:code` 自己查，这里不重复。
import { describe, expect, it } from 'vitest';
import {
  cacheProblems,
  clientFacts,
  consumerProblems,
  domainsOf,
  hiddenValues,
  retiredProblems,
  tableFacts,
  // @ts-expect-error 脚本是 .mjs，没有类型声明（导入跨几行时写在 from 那一行的上面）
} from '../scripts/check-data-consumers.mjs';

interface Problem {
  rel: string;
  line: number;
  text: string;
}
const texts = (list: Problem[]) => list.map((p) => `${p.rel} ${p.text}`);
const TABLE = { prices: [['catalog'], ['price-catalog']], rooms: [['admin', 'rooms']] };
const CACHE = {
  NARROW_KEYS: [['catalog']],
  DIRECT_OK: [] as { file: string; key: string[]; why: string }[],
  PRICE_READS: ['/api/catalog', '/api/price-catalog/*'],
  READ_OK: [] as { file: string; url: string; why: string }[],
  UNSEEN_KEYS: [['admin', 'rooms']],
  PRICE_WRITES: [
    { url: '/api/items/preview', domain: null, why: '只预览' },
    { url: '/api/items/*', domain: 'prices' },
  ],
};
/** 每份用例都带上这两处查询，领域里的前缀才算有人在用 */
const QUERIES = {
  rel: 'src/client/q.ts',
  code: `
    useQuery({ queryKey: ['catalog', all], queryFn: () => api.get('/api/catalog') });
    useQuery({ queryKey: ['price-catalog', 'active'], queryFn: () => api.get('/api/price-catalog/active') });`,
};
const cache = (files: Record<string, string>, cfg: Partial<typeof CACHE> = {}) =>
  cacheProblems(clientFacts([QUERIES, ...Object.entries(files).map(([rel, code]) => ({ rel: `src/client/${rel}`, code }))]), TABLE, { ...CACHE, ...cfg }) as Problem[];

describe('页面缓存（第 13 条）', () => {
  it('读得出领域表：常量、展开、as const', () => {
    const code = `
      const ITEMS = [['catalog'], ['price-catalog']] as const satisfies Prefixes;
      export const QUERY_DOMAINS = {
        prices: [...ITEMS, ['inv', 'recipes']],
        rooms: [['admin', 'rooms']],
      } as const satisfies Record<string, Prefixes>;`;
    expect(domainsOf(code)).toEqual({ prices: [['catalog'], ['price-catalog'], ['inv', 'recipes']], rooms: [['admin', 'rooms']] });
  });

  it('价格类的键直接失效要拦，写成常量、从别的文件导入的也认得；登记过的放过，登记了用不着的提醒删', () => {
    const keys = { 'keys.ts': `export const qk = { catalog: (all: boolean) => ['catalog', all] as const };\nexport const OTHER = ['members'] as const;` };
    const page = `import { qk, OTHER } from './keys';\nqc.invalidateQueries({ queryKey: qk.catalog(true) });\nqc.invalidateQueries({ queryKey: OTHER });`;
    const found = cache({ ...keys, 'a.tsx': page });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ rel: 'src/client/a.tsx', line: 2 });
    expect(found[0]!.text).toContain('invalidateDomain');
    const ok = { file: 'src/client/a.tsx', key: ['catalog'], why: '价格变了重取' };
    expect(cache({ ...keys, 'a.tsx': page }, { DIRECT_OK: [ok] })).toEqual([]);
    expect(texts(cache({}, { DIRECT_OK: [ok] }))).toEqual([expect.stringContaining('用不着了')]);
  });

  it('读价格接口的查询，键不在任何领域里要拦；登记成打印、预览的放过', () => {
    const code = `useQuery({ queryKey: ['new-board'], queryFn: () => api.get('/api/price-catalog/links') });`;
    expect(texts(cache({ 'b.tsx': code }))).toEqual([expect.stringMatching(/new-board.*不在任何领域里/)]);
    expect(cache({ 'b.tsx': code }, { READ_OK: [{ file: 'src/client/b.tsx', url: '/api/price-catalog/links', why: '打印件' }] })).toEqual([]);
    // 不是价格类的接口不管
    expect(cache({ 'b.tsx': `useQuery({ queryKey: ['x'], queryFn: () => api.get('/api/members') });` })).toEqual([]);
  });

  it('领域里写了没有查询在用的键（写错一个字母等于没刷）要拦', () => {
    expect(texts(cache({}, { UNSEEN_KEYS: [] }))).toEqual([expect.stringMatching(/领域 rooms .*'admin', 'rooms'.*没有任何查询在用/)]);
  });

  describe('写价格接口的页面', () => {
    const flush = `invalidateDomain(qc, 'prices');`;
    /** 弹窗：存好以后做 done；onSaved 交给打开它的 */
    const dialog = (done = '') => `export function PriceDialog({ onSaved }) { const save = async () => { await api.put(\`/api/items/\${id}\`, body); ${done} }; return <Button onClick={save} />; }`;
    const opener = (attr: string, name = 'Page') => `import { PriceDialog } from './d';\nexport function ${name}() { const qc = useQueryClient(); return <PriceDialog ${attr} />; }`;

    it('自己没失效、也没人接着失效要拦，报出是从哪一路打开的', () => {
      expect(texts(cache({ 'd.tsx': dialog() }))).toEqual([expect.stringMatching(/写 \/api\/items\/\* 以后没有失效「prices」/)]);
      const found = cache({ 'd.tsx': dialog('onSaved();'), 'good.tsx': opener(`onSaved={() => ${flush.slice(0, -1)}}`), 'bad.tsx': opener('onSaved={close}') });
      expect(texts(found)).toEqual([expect.stringContaining('src/client/bad.tsx')]);
    });
    it('自己失效、打开它的接着失效、用公共的刷新函数失效都放过；只读、只预览的不管', () => {
      expect(cache({ 'd.tsx': dialog(flush) })).toEqual([]);
      expect(cache({ 'd.tsx': dialog('onSaved();'), 'p.tsx': opener(`onSaved={() => ${flush.slice(0, -1)}}`) })).toEqual([]);
      expect(cache({ 'd.tsx': `import { refreshPrices } from './ops';\n${dialog('refreshPrices(qc);')}`, 'ops.ts': `export const refreshPrices = (qc) => ${flush}` })).toEqual([]);
      expect(cache({ 'r.tsx': `api.get('/api/items/1'); api.post('/api/items/preview', x);` })).toEqual([]);
    });
    it('同一个文件里别处保存刷过，不顶这一处：漏的那一处照样拦', () => {
      const row = (done: string) =>
        `export function Row() { const m = useMutation({ mutationFn: () => api.put('/api/items/1', body), onSuccess: () => { ${done} } }); return <a onClick={() => m.mutate()} />; }`;
      expect(cache({ 'd.tsx': `${dialog(flush)}\n${row(flush)}` })).toEqual([]);
      const found = cache({ 'd.tsx': `${dialog(flush)}\n${row('close();')}` });
      expect(found).toHaveLength(1);
      expect(found[0]!.line).toBe(2);
      // 同一个组件里两处保存、只有一处刷了
      const two = `export function T() { const a = async () => { await api.put('/api/items/1', x); ${flush} };\nconst b = async () => { await api.put('/api/items/2', x); };\nreturn <a onClick={a} onBlur={b} />; }`;
      expect(cache({ 'd.tsx': two }).map((p) => p.line)).toEqual([2]);
    });
    it('弹窗存好了没告诉外面，打开它的刷过别的也不算', () => {
      expect(cache({ 'd.tsx': dialog(), 'p.tsx': `import { PriceDialog } from './d';\nexport function P() { const x = () => ${flush} return <PriceDialog onSaved={x} />; }` })).toHaveLength(1);
    });
    it('弹窗在别的文件里：只看打开它的那一处传进去的，那个页面、更外层别处刷过都不算', () => {
      const other = `export function Other() { return <a onClick={() => ${flush.slice(0, -1)}} />; }`;
      const top = `import { Page } from './p';\nexport function Top() { const x = () => ${flush} return <><Page /><a onClick={x} /></>; }`;
      expect(texts(cache({ 'd.tsx': dialog('onSaved();'), 'p.tsx': `${opener('onSaved={close}')}\n${other}`, 'top.tsx': top }))).toEqual([expect.stringContaining('从 src/client/p.tsx:2 打开')]);
      // 打开两次，只有一次接着刷
      const twice = `import { PriceDialog } from './d';\nexport function Page() { const saved = () => ${flush}\nreturn <><PriceDialog onSaved={saved} />\n<PriceDialog onSaved={close} /></>; }`;
      expect(texts(cache({ 'd.tsx': dialog('onSaved();'), 'p.tsx': twice }))).toEqual([expect.stringContaining('从 src/client/p.tsx:4 打开')]);
    });
    it('隔着只传属性的文件、给别处调的保存函数、对象里的方法，都一路看到刷新的那一处', () => {
      const files = (last: string) => ({
        'd.tsx': dialog('onSaved();'),
        'm.tsx': `import { PriceDialog as D } from './d';\nexport const Middle = memo(function Middle({ onSaved }) { return <D onSaved={onSaved} />; });`,
        'p.tsx': `import { Middle } from './m';\nexport function Page() { const saved = () => { ${last} }; return <Middle onSaved={saved} />; }`,
      });
      expect(cache(files(flush))).toEqual([]);
      expect(texts(cache(files('close();')))).toEqual([expect.stringContaining('从 src/client/m.tsx:2 ← src/client/p.tsx:2 打开')]);
      const via = (api: string, call: string, done: string) => ({
        'ops.ts': api,
        'p.tsx': `import { ${call.split('.')[0]} } from './ops';\nexport function P() { const go = async () => { await ${call}(1); ${done} }; return <a onClick={go} />; }`,
      });
      for (const [api, call] of [
        [`export const savePrice = (id) => api.put('/api/items/1', id);`, 'savePrice'],
        [`export const itemsApi = { list: () => api.get('/api/items/1'), save: (id) => api.put('/api/items/1', id) };`, 'itemsApi.save'],
      ] as const) {
        expect(cache(via(api, call, flush))).toEqual([]);
        expect(texts(cache(via(api, call, 'close();')))).toEqual([expect.stringContaining('从 src/client/p.tsx:2 打开')]);
      }
      expect(
        cache({
          ...via(`export const itemsApi = { list: () => api.get('/api/items/1'), save: (id) => api.put('/api/items/1', id) };`, 'itemsApi.save', flush),
          'r.tsx': `import { itemsApi } from './ops';\nexport function R() { itemsApi.list(); return null; }`,
        }),
      ).toEqual([]);
    });
    it('同一个文件里一层层传进去的刷新认得；本地函数、调它的按钮里刷的也认', () => {
      const chain = `function Inner({ apply }) { const save = async () => { apply(await api.put('/api/items/1', x)); }; return <a onClick={save} />; }
        function Middle(p) { return <Inner {...p} />; }
        export function Outer() { const apply = (next) => { ${flush} }; return <Middle apply={apply} />; }`;
      expect(cache({ 'd.tsx': chain })).toEqual([]);
      expect(cache({ 'd.tsx': chain.replace(flush, 'close();') })).toHaveLength(1);
      expect(
        cache({ 'd.tsx': `export function A() { const refresh = () => ${flush} const save = async () => { await api.put('/api/items/1', x); refresh(); }; return <a onClick={save} />; }` }),
      ).toEqual([]);
      expect(cache({ 'd.tsx': `export function A() { const save = () => api.put('/api/items/1', x); return <a onClick={async () => { await save(); ${flush} }} />; }` })).toEqual([]);
    });
    it('地址写成文件顶上的常量，后面再拼一段的，看用它的每一处', () => {
      const file = (path: string, done = '') =>
        `const URL = '/api/items';\nexport function A() { const q = useQuery({ queryKey: ['x'], queryFn: () => api.get(URL) }); const save = async () => { await api.post(${path}, x); ${done} }; return <a onClick={save} />; }`;
      expect(cache({ 'd.tsx': file("URL + '/preview'") })).toEqual([]);
      expect(cache({ 'd.tsx': file('`${URL}/preview`') })).toEqual([]);
      expect(cache({ 'd.tsx': file('URL') }).map((p) => p.line)).toEqual([2]);
      expect(cache({ 'd.tsx': file('`${URL}/${id}`', flush) })).toEqual([]);
    });
    it('地址常量从别的文件导入的，看导入了去用的每一处；改了名导入的也认', () => {
      const lib = { 'lib.ts': `export const ITEMS_API = '/api/items';\nexport const useItems = () => useQuery({ queryKey: ['x'], queryFn: () => api.get(ITEMS_API) });` };
      const page = (done: string) =>
        `import { ITEMS_API as URL } from './lib';\nexport function A() { const save = async () => { await api.post(\`\${URL}/import\`, x); ${done} }; return <a onClick={save} />; }`;
      expect(cache({ ...lib, 'p.tsx': page(flush) })).toEqual([]);
      expect(cache({ ...lib, 'p.tsx': page('') }).map((p) => `${p.rel}:${p.line}`)).toEqual(['src/client/p.tsx:2']);
    });
    it('出错、超时那条路上刷的，不顶存好以后漏刷的', () => {
      const file = (ok: string, bad: string) =>
        `export function A() { const save = async () => { try { await api.put('/api/items/1', x); ${ok} } catch (e) { ${bad} } }; return <a onClick={save} />; }`;
      expect(cache({ 'd.tsx': file('', flush) })).toHaveLength(1);
      expect(cache({ 'd.tsx': file(flush, flush) })).toEqual([]);
      const hook = (ok: string) =>
        `export function A() { const fail = () => ${flush} const { run } = useTaggedSaving((e) => fail(e)); const save = () => run(async () => { await api.put('/api/items/1', x); ${ok} }); return <a onClick={save} />; }`;
      expect(cache({ 'd.tsx': hook('') })).toHaveLength(1);
      expect(cache({ 'd.tsx': hook(flush) })).toEqual([]);
      const arrow = `() => ${flush.slice(0, -1)}`;
      expect(cache({ 'd.tsx': dialog('onSaved();'), 'p.tsx': opener(`onSaved={close} onUncertain={${arrow}}`) })).toHaveLength(1);
      expect(cache({ 'd.tsx': dialog('onSaved();'), 'p.tsx': opener(`onSaved={${arrow}} onUncertain={${arrow}}`) })).toEqual([]);
    });
    it('一次写入动到几个领域的，每个都要失效', () => {
      const both = { PRICE_WRITES: [{ url: '/api/items/*', domain: ['prices', 'rooms'] }] } as unknown as Partial<typeof CACHE>;
      expect(cache({ 'd.tsx': dialog(`invalidateDomain(qc, ['prices', 'rooms']);`) }, both)).toEqual([]);
      expect(texts(cache({ 'd.tsx': dialog(flush) }, both))).toEqual([expect.stringContaining('没有失效「rooms」')]);
    });
    it('引用了公共刷新函数却没调，不算；失效错了领域也不算', () => {
      const ops = { 'ops.ts': `export const refreshPrices = (qc) => ${flush}` };
      expect(cache({ ...ops, 'd.tsx': `import { refreshPrices } from './ops';\n${dialog()}` })).toHaveLength(1);
      expect(cache({ 'd.tsx': dialog(`invalidateDomain(qc, 'rooms');`) })).toHaveLength(1);
    });
  });
});

describe('跨模块读清单（第 14 条）', () => {
  const T = {
    items: {
      what: '收银项目',
      watch: ['name', 'price', 'active'],
      readersWith: /\bprice\b/,
      domains: ['prices'],
      after: '台位计费跟着对',
      library: {} as Record<string, { by?: string; why: string }>,
      writers: { 'w.ts': ['UPDATE price'] } as Record<string, string[]>,
      readers: { 'r.ts': '算成本' } as Record<string, string>,
    },
  };
  const base = { 'w.ts': "await tx`UPDATE items SET price = ${p}, updated_at = now() WHERE id = ${id}`; productWrite(deps, '改价');", 'r.ts': 'await db`SELECT price FROM items`;' };
  const run = (files: Record<string, string>, items: Partial<typeof T.items> = {}, syncs: Record<string, string[]> = {}) => {
    const tables = { items: { ...T.items, ...items } };
    const list = Object.entries(files).map(([rel, code]) => ({ rel, code }));
    return consumerProblems(tableFacts(list, tables), TABLE, new Map(list.map((f) => [f.rel, f.code])), { TABLES: tables, SYNC_CALLERS: syncs }) as Problem[];
  };

  it('与登记一样的放过；改的不是登记的字段、只加锁、注释里提到的都不算', () => {
    expect(run(base)).toEqual([]);
    expect(run({ ...base, 'x.ts': 'await tx`UPDATE items SET sort_order = ${n}`; await tx`SELECT id FROM items WHERE id = 1 FOR NO KEY UPDATE`; // UPDATE items SET price' })).toEqual([]);
  });

  it('写的字段变了、多了一个写的：拦住，并列出要核对的读取方、缓存、同步', () => {
    const changed = run({ ...base, 'w.ts': "await tx`UPDATE items SET name = ${n}, price = ${p}`; productWrite(deps, '改价');" });
    expect(changed).toHaveLength(1);
    expect(changed[0]!.text).toContain('登记的是 UPDATE price，现在是 UPDATE name price');
    for (const part of ['r.ts（算成本）', '「prices」', '台位计费跟着对']) expect(changed[0]!.text).toContain(part);
    expect(texts(run({ ...base, 'n.ts': "await tx`INSERT INTO items (name, price) VALUES (1, 2)`; productWrite(deps, 'x');" }))).toEqual([expect.stringContaining('新写了 items')]);
    // 整行动态写认不出改了哪几格，按全改算
    expect(run({ ...base, 'w.ts': "await tx`UPDATE items SET ${tx(patch)}`; productWrite(deps, 'x');" })[0]!.text).toContain('UPDATE *');
  });

  it('多了一个读价格的要登记；只读名称的不用逐个登记，报错里写有几个', () => {
    expect(texts(run({ ...base, 'n.ts': 'await db`SELECT i.price FROM lines l JOIN items i ON i.id = l.item_id`;' }))).toEqual([expect.stringContaining('新读了 items')]);
    expect(run({ ...base, 'n.ts': 'await db`SELECT name FROM items`;' })).toEqual([]);
    const both = run({ 'r.ts': base['r.ts'], 'n.ts': 'await db`SELECT name FROM items`;', 'w.ts': "await tx`DELETE FROM items`; productWrite(deps, 'x');" });
    expect(both[0]!.text).toContain('另有 1 个文件');
  });

  it('不读、不写了的提醒删掉登记；没写用途的不行', () => {
    expect(texts(run({ 'w.ts': base['w.ts'] }))).toEqual([expect.stringContaining('r.ts 已经不读了')]);
    expect(texts(run({ 'r.ts': base['r.ts'] }))).toEqual([expect.stringContaining('w.ts 已经不写了'), expect.stringContaining('没有同步商品库')]);
    expect(texts(run(base, { readers: { 'r.ts': '' } }))).toEqual([expect.stringContaining('没写拿来做什么')]);
  });

  it('写了商品来源、没接商品库同步的拦住；写明由谁同步的放过，那边断了再拦', () => {
    const bare = { ...base, 'w.ts': 'await tx`UPDATE items SET price = 1`;' };
    expect(texts(run(bare))).toEqual([expect.stringContaining('没有同步商品库')]);
    const library = { 'w.ts': { by: 'routes.ts', why: '路由在那里' } };
    expect(run({ ...bare, 'routes.ts': "app.put('/x', { ...productWrite(deps, 'x') }, save);" }, { library })).toEqual([]);
    expect(texts(run({ ...bare, 'routes.ts': "app.put('/x', save);" }, { library }))).toEqual([expect.stringContaining('这里已经没有 productWrite 了')]);
  });

  it('价目表后面的同步绕开公共入口、把没做成吞掉都拦住', () => {
    const syncs = { syncTables: ['run.ts'] };
    expect(run({ ...base, 'run.ts': 'export async function syncTables(deps) {}\nawait syncTables(deps);' }, {}, syncs)).toEqual([]);
    expect(texts(run({ ...base, 'n.ts': 'await syncTables(deps);' }, {}, syncs))).toEqual([expect.stringContaining('只从 run.ts 调')]);
    expect(texts(run({ ...base, 'run.ts': 'await syncTables(deps).catch(() => undefined);' }, {}, syncs))).toEqual([expect.stringContaining('吞掉了')]);
  });
});

describe('退役读取（第 15 条）', () => {
  const LIVE = "export const LIVE = `deleted_at IS NULL AND sheet NOT IN ('dish', 'room')`;";
  const MOVED = "export const PRICE_MOVED_KINDS: readonly PriceKind[] = ['ticket'];";
  const room = {
    id: 'room',
    what: '旧房间价格',
    values: ['sheet:room'],
    since: '2026-12-19',
    to: '房间价格表',
    touch: /entries/,
    sql: /\bsheet\s*=\s*'room'/,
    queries: { 'old.ts': { n: 1, why: '开着的单照旧价收完' } } as Record<string, { n: number; why: string }>,
    readers: ['oldRoomPrice'],
    callers: { 'old.ts': '在这里' } as Record<string, string>,
  };
  const cfg = { RETIRED: [room], ENTRY_READS: { table: 'entries', filtered: /§LIVE§/, hint: 'LIVE', allowed: { 'old.ts': { n: 1, why: '见 RETIRED' } } } };
  const OLD = "export async function oldRoomPrice(db) { return db`SELECT 1 FROM entries WHERE sheet = 'room'`; }";
  const run = (files: Record<string, string>, over: Partial<typeof cfg> = {}, hidden = ['sheet:room']) =>
    retiredProblems(
      Object.entries(files).map(([rel, code]) => ({ rel, code })),
      hidden,
      { ...cfg, ...over },
    ) as Problem[];

  it('读得出用 SQL 条件藏起来的值；藏了没登记搬去哪的拦住', () => {
    expect(hiddenValues(LIVE, MOVED)).toEqual(['sheet:dish', 'sheet:room', 'kind:ticket']);
    expect(texts(run({ 'old.ts': OLD }, {}, ['sheet:room', 'sheet:dish']))).toEqual([expect.stringMatching(/sheet:dish .*没登记搬去哪/)]);
  });

  it('名单里的照旧；别处再直接查、再用旧读取函数的拦住，告诉去读哪里', () => {
    expect(run({ 'old.ts': OLD })).toEqual([]);
    expect(texts(run({ 'old.ts': OLD, 'new.ts': "await db`SELECT 1 FROM entries e WHERE ${LIVE} AND e.sheet = 'room'`;" }))).toEqual([expect.stringMatching(/new\.ts .*改读：房间价格表/)]);
    expect(texts(run({ 'old.ts': OLD, 'new.ts': 'const p = await oldRoomPrice(db);' }))).toEqual([expect.stringContaining('不许再用 oldRoomPrice')]);
    // 注释里提到不算
    expect(run({ 'old.ts': OLD, 'new.ts': '// 原来走 oldRoomPrice，现在不读了' })).toEqual([]);
  });

  it('只减不增：同一个文件多查一句也拦；删干净了提醒把登记一起删', () => {
    expect(texts(run({ 'old.ts': `${OLD}\nawait db\`SELECT 2 FROM entries WHERE sheet = 'room'\`;` })).join('\n')).toMatch(/登记 1 句，现在 2 句/);
    expect(texts(run({}))).toEqual(expect.arrayContaining([expect.stringContaining('old.ts 已经不读了')]));
  });

  it('查条目没带公共条件的拦住，带了的放过', () => {
    expect(texts(run({ 'old.ts': OLD, 'x.ts': "await db`SELECT 1 FROM entries WHERE sheet <> 'dish'`;" }))).toEqual([expect.stringContaining('没带公共的')]);
    expect(run({ 'old.ts': OLD, 'x.ts': 'await db`SELECT 1 FROM entries WHERE ${LIVE}`; await tx`DELETE FROM entries WHERE set_id = 1`;' })).toEqual([]);
  });
});
