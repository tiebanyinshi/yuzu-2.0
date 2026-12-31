import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FRONTLINE_PATHS } from '../src/client/features/frontline/frontlinePaths';

// 收银台敲牌号回车，敲的正好是一张有客人的桌、手牌只是末位对得上（试营业前排查，2026-12-31）：
// 桌 A01 与手牌 A6001，原来直接打开 A6001 的账，正在结账时还会把它加进这一组，一收就收到别人头上
const TABLES = [
  { id: 5, name: 'A01', session: { id: 51 } },
  { id: 6, name: 'A02', session: null },
];
const get = vi.fn((_url: string) => Promise.resolve({ tables: TABLES }) as Promise<unknown>);
vi.mock('../src/client/lib/api', async (orig) => ({ ...(await orig<typeof import('../src/client/lib/api')>()), api: { get: (url: string) => get(url) } }));

const { freshTag, tagOrTable } = await import('../src/client/features/frontline/cashierDeskTables');

const went = vi.fn();
const said = vi.fn();
const asTag = vi.fn();
const press = (q: string, code: string) => tagOrTable(q, { code }, { navigate: went, toast: said, asTag });

beforeEach(() => vi.clearAllMocks());

describe('敲的是桌号还是手牌号', () => {
  it('桌上有客人、手牌只对上末位：去桌台选中这张桌，不打开手牌', async () => {
    await press('A01', 'A6001');
    expect(went).toHaveBeenCalledWith(`${FRONTLINE_PATHS.tables}?pick=5`);
    expect(said).toHaveBeenCalledWith(expect.objectContaining({ title: 'A01 是桌号：到「桌台」收这一桌的餐费' }));
    expect(asTag).not.toHaveBeenCalled();
  });

  it('那张桌没客人、没有这张桌、桌台没取到：照旧是手牌', async () => {
    await press('A02', 'A6002');
    await press('A03', 'A6003');
    get.mockRejectedValueOnce(new Error('断网'));
    await press('A01', 'A6001');
    expect(asTag).toHaveBeenCalledTimes(3);
    expect(went).not.toHaveBeenCalled();
  });

  it('敲完整牌号、只敲数字的：是手牌，不去查桌台', async () => {
    await press('A6001', 'A6001');
    await press('01', 'A6001');
    expect(asTag).toHaveBeenCalledTimes(2);
    expect(get).not.toHaveBeenCalled();
  });
});

describe('别的电脑刚发的牌，这台的手牌板还没有', () => {
  const board = (visit: { id: number } | null) => ({ refetch: () => Promise.resolve({ data: { tags: [{ code: 'A8060', visit }] } }) }) as unknown as Parameters<typeof freshTag>[0];
  it('当场再取一次：有在店客人就认得，没有就照旧说没有', async () => {
    expect(await freshTag(board({ id: 9 }), 'A8060')).toMatchObject({ code: 'A8060' });
    expect(await freshTag(board(null), 'A8060')).toBeNull();
    expect(await freshTag(board({ id: 9 }), 'A8061')).toBeNull();
  });
});
