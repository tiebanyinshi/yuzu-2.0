// 吧台、点单页敲一个号找「点给谁」（dishOrderKit.ts 的 whichTarget，两页共用）：点不了的当场说，说的是这个岗位照着就能做的（试营业前排查，2026-12-31）。
import { expect } from 'vitest';
import { test } from './steps';
import { whichTarget } from '../src/client/features/frontline/dishOrderKit';
import type { TablesBoard } from '../src/shared/dining';
import { ALL_PERMISSIONS } from '../src/shared/permissions';
import { positionDefaults, type BuiltinPositionKey } from '../src/shared/positions';

const none = { status: 'rejected' as const, reason: null };
const table = (name: string) => ({ id: 1, name, session: null }) as unknown as TablesBoard['tables'][number];

/** 这个岗位（默认权限）在吧台 / 点单页敲这个号：选中了谁、页面说了什么 */
const enter = async (position: BuiltinPositionKey, o: Partial<Parameters<typeof whichTarget>[0]> & { code: string }) => {
  const said: string[] = [];
  const session = { staff: { role: 'cashier', position }, permissions: positionDefaults(position, ALL_PERMISSIONS) };
  const kit = { session, askFor: async () => null } as unknown as Parameters<typeof whichTarget>[0]['kit'];
  const t = await whichTarget({ kit, toast: (x) => void said.push([x.title, x.body].filter(Boolean).join('｜')), byTag: none, byRoom: none, table: undefined, again: '点', ...o });
  return { t, said };
};

test('敲的桌还没开台：提示写这个岗位做得到的', async ({ step }) => {
  await step('看得到桌台页、能开台的岗位照旧叫他去开', async () => {
    for (const p of ['dining.staff', 'front.staff'] as const)
      expect(await enter(p, { code: 'A03', table: table('A03'), again: '点菜' })).toEqual({ t: null, said: ['桌 A03 还没开台｜先到桌台页开台，再回来点菜'] });
  });
  await step('娱乐部没有「桌台」页签、康美部没有开台的权限：不叫他们去桌台页', async () => {
    for (const p of ['ent.staff', 'ent.lead', 'kangmei.staff'] as const)
      expect(await enter(p, { code: 'A03', table: table('A03') })).toEqual({ t: null, said: ['桌 A03 还没开台｜请前厅部或餐饮部开台，再回来点；客人有手牌就改敲手牌'] });
  });
});
