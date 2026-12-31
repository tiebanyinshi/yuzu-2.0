// 8.2.27 发卡台区域状态（docs/V82227_DESK_UI.md）：空闲 / 正常 / 繁忙 / 已满与推荐顺序。纯函数，不要数据库。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { areaStatuses, type AreaTag } from '../src/shared/desk-areas';

const NOW = Date.parse('2026-11-27T12:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const tag = (code: string, visitMin: number | null, extra: Partial<AreaTag> = {}): AreaTag => ({
  code,
  zone: 'male',
  kind: 'normal',
  active: true,
  locked: false,
  serviceStatus: 'normal',
  visit: visitMin === null ? null : { checkedInAt: ago(visitMin) },
  ...extra,
});

test('区域状态', async ({ step }) => {
  await step('15 分钟内发了 3 张是繁忙、没发是空闲、没空牌是已满；推荐空闲里在店占比低的；VIP、停用的不算', () => {
    const tags = [
      // A 区：繁忙（最近发了 3 张）
      tag('A01', 1),
      tag('A02', 5),
      tag('A03', 10),
      tag('A04', null),
      // B 区：正常（最近发了 1 张）
      tag('B01', 3),
      tag('B02', null),
      // C 区：空闲，在店 1/2
      tag('C01', 60),
      tag('C02', null),
      // D 区：空闲，在店 0/2 → 推荐
      tag('D01', null),
      tag('D02', null),
      // E 区：已满
      tag('E01', 30),
      tag('E02', null, { locked: true }),
      tag('V01', null, { kind: 'vip' }),
      tag('F01', null, { active: false }),
    ];
    const s = areaStatuses(tags, NOW);
    expect(s.map((x) => [x.area, x.state, x.recommended])).toEqual([
      ['D', 'idle', true],
      ['C', 'idle', false],
      ['B', 'normal', false],
      ['A', 'busy', false],
      ['E', 'full', false],
    ]);
    expect(s.find((x) => x.area === 'A')).toMatchObject({ total: 4, inStore: 3, free: 1, recent: 3 });
  });
  await step('男宾、女宾各推荐一个；全满的分区不推荐', () => {
    const s = areaStatuses([tag('A01', null), tag('B01', 2, { zone: 'female' })], NOW);
    expect(s.filter((x) => x.recommended).map((x) => `${x.zone}${x.area}`)).toEqual(['maleA']);
  });
});

describe('按人数发牌（8.2.27）', () => {
  it('按推荐的区挑空牌、区里按牌号顺序，一个区不够接着下一个；跳过已用的', async () => {
    const { pickAreaTags } = await import('../src/shared/desk-areas');
    const tags = [tag('A01', 2), tag('A02', null), tag('A10', null), tag('A9', null), tag('B01', null), tag('B02', null), tag('C01', null, { zone: 'female' })];
    // B 区空闲（推荐），A 区正常
    expect(pickAreaTags(tags, 'male', 3, NOW)).toEqual(['B01', 'B02', 'A02']);
    expect(pickAreaTags(tags, 'male', 3, NOW, new Set(['B01']))).toEqual(['B02', 'A02', 'A9']);
    expect(pickAreaTags(tags, 'male', 9, NOW)).toHaveLength(5);
    expect(pickAreaTags(tags, 'female', 1, NOW)).toEqual(['C01']);
  });

  it('发卡台智能避障分牌：自动跳过泰格离线（comm_fault）与锁异常（lock_fault）柜，仍允许手工点选应急覆写', async () => {
    const { pickAreaTags } = await import('../src/shared/desk-areas');
    const { planTags } = await import('../src/client/features/frontline/issueDeskModel');
    const tags = [
      // A 区全部空柜均故障 → free=0（full），faultFree=2，不参与自动推荐
      tag('A01', null, { lockerFault: 'comm_fault' }),
      tag('A02', null, { lockerFault: 'lock_fault' }),
      // B 区 1 离线 + 2 正常
      tag('B01', null, { lockerFault: 'comm_fault' }),
      tag('B02', null),
      tag('B03', null),
    ];
    const areas = areaStatuses(tags, NOW);
    expect(areas.find((a) => a.area === 'A')).toMatchObject({ free: 0, faultFree: 2, state: 'full', recommended: false });
    expect(areas.find((a) => a.area === 'B')).toMatchObject({ free: 2, faultFree: 1, state: 'idle', recommended: true });
    expect(pickAreaTags(tags, 'male', 3, NOW)).toEqual(['B02', 'B03']);

    // planTags 先分好柜；好柜不够才用只是「离线」的（试营业前排查，2026-12-31：网关掉线时整店都报离线，原来一张都分不出），
    // 锁异常的照旧跳过、报缺口；手工选入的故障柜仍允许应急保留在单内
    const boardTags = tags.map((t, idx) => ({
      ...t,
      id: idx + 1,
      vipLevel: null,
      lockReason: null,
      isSynthetic: false,
      serviceNote: null,
      cabinetTier: null,
      lastReleasedAt: null,
      visit: null,
    }));
    const autoPlan = planTags(boardTags, areas, (s) => (s === 'male' ? 3 : 0), { male: null, female: null }, { male: [], female: [] });
    expect(autoPlan.male).toEqual({ codes: ['B02', 'B03', 'B01'], short: 0, areas: ['B'] });
    const tooMany = planTags(boardTags, areas, (s) => (s === 'male' ? 5 : 0), { male: null, female: null }, { male: [], female: [] });
    expect(tooMany.male).toEqual({ codes: ['B02', 'B03', 'B01', 'A01'], short: 1, areas: ['B', 'A'] });

    const manualOverride = planTags(boardTags, areas, (s) => (s === 'male' ? 2 : 0), { male: null, female: null }, { male: ['A01'], female: [] });
    expect(manualOverride.male).toEqual({ codes: ['A01', 'B02'], short: 0, areas: ['A', 'B'] });
  });
});
