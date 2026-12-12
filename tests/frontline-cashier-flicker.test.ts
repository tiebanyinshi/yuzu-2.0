// 收银台「操作时闪屏、选中乱跳」（店主 2026-12-12 截图）的纯逻辑，秒级，不连数据库：
// ① batchedVisit（frontdesk/queries.ts）：在同组里换焦点（Tab、点左栏的牌）时，这张手牌的详情还没取过，先拿中栏批量取回的那份顶上
//    （useVisit 的 fromBatch），不让整页先闪成「在店手牌」再回来；几份批量里有同一张时用最新的；
// ② keepScanned（cashierDeskTeam.ts）：焦点那张还在取（组标识还是空的）时不算换组，滴过的原样留着——原来中间那一下组是空的，
//    先滴的那张被清掉，勾选跳成别的；真换了一组、放下这一组（关掉手牌）照旧收拾；
// ③ curLineOf（CashierLineOps.tsx）：退掉选中的那一行以后选它下面的一行（下面没有选上面的），不再跳回第一行。
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { VisitBatchItem } from '../src/shared/frontdesk';
import { batchedVisit, fk } from '../src/client/features/frontdesk/queries';
import { keepScanned } from '../src/client/features/frontline/cashierDeskTeam';
import { curLineOf } from '../src/client/features/frontline/CashierLineOps';
import type { Mate } from '../src/client/features/frontline/cashierDeskModel';

const item = (id: number, note: string) => ({ id, history: [], memberAvailable: null, note }) as unknown as VisitBatchItem;

describe('batchedVisit：同组换焦点时先用批量取回的那份顶上', () => {
  it('批量里有这一张：拿出来；没有：undefined（照旧等取回来）', () => {
    const qc = new QueryClient();
    qc.setQueryData(fk.visitsBatch([1, 2]), [item(1, 'a'), item(2, 'b')]);
    expect((batchedVisit(qc, 2) as unknown as { note: string }).note).toBe('b');
    expect(batchedVisit(qc, 3)).toBeUndefined();
  });

  it('几份批量里都有这一张：用最新取回的那份；单张详情的缓存不算批量', () => {
    const qc = new QueryClient();
    qc.setQueryData(fk.visitsBatch([1, 2]), [item(1, 'old'), item(2, 'old')], { updatedAt: 1_000 });
    qc.setQueryData(fk.visitsBatch([1, 2, 3]), [item(1, 'new'), item(2, 'new'), item(3, 'new')], { updatedAt: 2_000 });
    qc.setQueryData(fk.visit(9), { id: 9 });
    expect((batchedVisit(qc, 2) as unknown as { note: string }).note).toBe('new');
    expect(batchedVisit(qc, 9)).toBeUndefined();
  });
});

const mate = (visitId: number): Mate => ({ visitId, tagCode: `A${visitId}`, label: '散客', amountCents: 0, lineCount: 0 });

describe('keepScanned：焦点那张还在取时不算换组', () => {
  const team = [mate(1), mate(2), mate(3)];

  it('同组换到还没取过的那张（组标识一时是空的）：滴过的原样留着，勾选不跳', () => {
    const scanned = [1];
    expect(keepScanned(scanned, { selectedId: 2, teamKey: '', mates: [] })).toBe(scanned);
    // 取回来以后组还是这一组：照旧只留组里的
    expect(keepScanned(scanned, { selectedId: 2, teamKey: 'g1', mates: team })).toEqual([1]);
  });

  it('真换了一组：只留新组里的和焦点那张', () => {
    expect(keepScanned([1, 2, 9], { selectedId: 9, teamKey: 'v9', mates: [mate(9)] })).toEqual([9]);
  });

  it('放下这一组（关掉手牌，没有焦点）：清空', () => {
    expect(keepScanned([1, 2], { selectedId: null, teamKey: '', mates: [] })).toEqual([]);
  });

  it('没有要清的：原样返回同一个数组（不触发重画）', () => {
    const scanned = [1, 3];
    expect(keepScanned(scanned, { selectedId: 1, teamKey: 'g1', mates: team })).toBe(scanned);
  });
});

describe('curLineOf：退掉选中的那一行，选中不跳回第一行', () => {
  const lines = [
    { id: 11, status: 'active' as const },
    { id: 12, status: 'voided' as const },
    { id: 13, status: 'active' as const },
    { id: 14, status: 'active' as const },
  ];
  const voided = (id: number) => lines.map((l) => (l.id === id ? { ...l, status: 'voided' as const } : l));

  it('选中的还在：就是它', () => {
    expect(curLineOf(lines, 13)?.id).toBe(13);
  });

  it('选中的退掉了：选它下面的一行（跳过已退的）', () => {
    expect(curLineOf(voided(11), 11)?.id).toBe(13);
    expect(curLineOf(voided(13), 13)?.id).toBe(14);
  });

  it('退掉的是最后一行：选上面的一行（跳过已退的）', () => {
    expect(curLineOf(voided(14), 14)?.id).toBe(13);
    const tail = voided(14).map((l) => (l.id === 13 ? { ...l, status: 'voided' as const } : l));
    expect(curLineOf(tail, 14)?.id).toBe(11);
  });

  it('没选过、不是这张手牌的行（转走了、换了焦点）：第一行；全退了：null', () => {
    expect(curLineOf(lines, null)?.id).toBe(11);
    expect(curLineOf(lines, 999)?.id).toBe(11);
    expect(
      curLineOf(
        voided(11).map((l) => ({ ...l, status: 'voided' as const })),
        13,
      ),
    ).toBeNull();
  });
});
