import { describe, expect, it } from 'vitest';
import type { CheckoutDetail } from '@shared/checkout';
import type { BoardTag } from '@shared/frontdesk';
import type { LockerSyncItemView } from '@shared/lockers';
import { buildFaultTagAsk, faultRepairNote, faultSwipeAction, lockerFaultLabel, nextBufAfterManualAdd } from '../src/client/features/frontline/issueDeskFault';
import { returnedFaultTagsOf } from '../src/client/features/frontline/cashierDeskLockerFault';
import { buildOffShelfGroups, buildRecoveredList, classifyTriageScan, formatOffShelfChecklist, resolveHardwareFault } from '../src/client/features/frontline/lockerDeskTriageModel';

function mkTag(over: Partial<BoardTag> & { id: number; code: string }): BoardTag {
  return {
    zone: 'male',
    kind: 'normal',
    vipLevel: null,
    cabinetTier: null,
    active: true,
    isSynthetic: false,
    locked: false,
    lockReason: null,
    serviceStatus: 'normal',
    serviceNote: null,
    lockerFault: null,
    visit: null,
    lastReleasedAt: null,
    ...over,
  };
}

function mkSync(over: Partial<LockerSyncItemView> & { tagId: number; code: string }): LockerSyncItemView {
  return {
    inStore: false,
    needsCleaning: false,
    expectedMode: 'free',
    desiredMode: 'free',
    desiredSeq: 1,
    desiredSource: 'manual',
    desiredReason: null,
    desiredAt: null,
    appliedMode: 'free',
    syncStatus: 'synced',
    lastAttemptAt: null,
    syncedAt: null,
    lastError: null,
    retryCount: 0,
    nextRetryAt: null,
    remoteMode: 'free',
    remoteRunStatus: 'ok',
    remoteSellStatus: 'unsold',
    remoteHandStatus: 'absent',
    remoteCardUid: null,
    remoteReportedAt: '2026-12-31T10:00:00Z',
    localCardUid: null,
    issues: [],
    ...over,
  };
}

describe('发卡台故障手牌下方问句拦截（issueDeskFault）', () => {
  it('默认首选项为「不发，换一张」，按权限决定是否展示「不发，并标为待修」', () => {
    const t = mkTag({ id: 1, code: 'A8110', lockerFault: 'lock_fault' });
    const askWithPerm = buildFaultTagAsk(t, true);
    expect(askWithPerm.title).toContain('A8110');
    expect(askWithPerm.title).toContain('锁具异常');
    expect(askWithPerm.options?.map((o) => o.value)).toEqual(['skip', 'repair', 'force']);

    const askNoPerm = buildFaultTagAsk(mkTag({ id: 2, code: 'B8206', lockerFault: 'comm_fault' }), false);
    expect(askNoPerm.title).toContain('锁离线');
    expect(askNoPerm.options?.map((o) => o.value)).toEqual(['skip', 'force']);
    expect(lockerFaultLabel('comm_fault')).toBe('锁离线');
    expect(faultRepairNote('lock_fault')).toContain('锁具异常');
  });

  it('下方问句打开期间刷同一张红牌保持拦截，刷另一张手牌无缝切换', () => {
    expect(faultSwipeAction(null, 'A8110')).toBe('none');
    expect(faultSwipeAction('A8110', 'A8110')).toBe('same');
    expect(faultSwipeAction('A8110', 'A8112')).toBe('switch');
  });

  it('应急加入手牌后正确更新男女数量格文本且清除三位数牌号输入', () => {
    expect(nextBufAfterManualAdd({ male: '0', female: '' }, 'male', 1)).toEqual({ male: '1', female: '' });
    expect(nextBufAfterManualAdd({ male: '3', female: '' }, 'male', 1)).toEqual({ male: '3', female: '' });
    expect(nextBufAfterManualAdd({ male: '8110', female: '' }, 'male', 1)).toEqual({ male: '1', female: '' });
    expect(nextBufAfterManualAdd({ male: 'A81', female: '' }, 'male', 0)).toEqual({ male: '', female: '' });
  });
});

describe('收银台离场红牌回流分拣（cashierDeskLockerFault）', () => {
  const tags = [
    mkTag({ id: 1, code: 'A8110', lockerFault: 'lock_fault' }),
    mkTag({ id: 2, code: 'A8112', lockerFault: null }),
    mkTag({ id: 3, code: 'B8206', lockerFault: 'comm_fault', serviceStatus: 'repair' }),
  ];

  it('从普通结账离场手牌中筛出红牌，自动排除买单不离场的留店手牌', () => {
    const detail = {
      id: 99,
      bills: [
        { visitId: 101, tagCode: 'A8110' },
        { visitId: 102, tagCode: 'A8112' },
        { visitId: 103, tagCode: 'B8206' },
      ],
    } as unknown as CheckoutDetail;

    const allReturned = returnedFaultTagsOf(detail, [], null, tags);
    expect(allReturned.map((x) => x.code)).toEqual(['A8110', 'B8206']);

    const withStay = returnedFaultTagsOf(detail, [103], null, tags);
    expect(withStay.map((x) => x.code)).toEqual(['A8110']);
  });

  it('支持团员离场结清场景的红牌识别与去重', () => {
    const leaveDone = { codes: ['A8110', 'A8112', 'A8110'], paid: 10000, change: 0, masterAmount: 0, masterTagCode: 'A8001' };
    const out = returnedFaultTagsOf(null, undefined, leaveDone, tags);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ code: 'A8110', fault: 'lock_fault', serviceStatus: 'normal' });
  });
});

describe('柜况页红牌清池下架、待上架与扫牌快速分拣（lockerDeskTriageModel）', () => {
  const tags = [
    mkTag({ id: 1, code: 'A8061', zone: 'male', lockerFault: 'comm_fault' }),
    mkTag({
      id: 2,
      code: 'A8110',
      zone: 'male',
      lockerFault: 'lock_fault',
      visit: {
        id: 10,
        visitNo: 'V1',
        checkedInAt: '',
        guestLabel: '散客',
        memberName: null,
        memberGradeLabel: null,
        groupId: null,
        groupNo: null,
        groupOpenCount: 1,
        guestCategory: null,
        isLead: true,
        awaySince: null,
        awayLocked: false,
        awayLockUntil: null,
        pendingCount: 0,
        kids: { male: 0, female: 0 },
      } as unknown as BoardTag['visit'],
    }),
    mkTag({ id: 3, code: 'A6015', zone: 'female', lockerFault: 'comm_fault' }),
    mkTag({ id: 4, code: 'B8206', zone: 'male', serviceStatus: 'repair', lockerFault: null }),
    mkTag({ id: 5, code: 'B8208', zone: 'male', serviceStatus: 'paused', lockerFault: 'comm_fault' }),
    mkTag({ id: 6, code: 'C8501', zone: 'male', lockerFault: null }),
    mkTag({ id: 7, code: '9001', zone: 'female', kind: 'vip', vipLevel: 1, lockerFault: 'comm_fault' }),
  ];
  const syncMap = new Map<number, LockerSyncItemView>([
    [1, mkSync({ tagId: 1, code: 'A8061', remoteRunStatus: 'comm_fault' })],
    [2, mkSync({ tagId: 2, code: 'A8110', remoteRunStatus: 'lock_fault', inStore: true })],
    [3, mkSync({ tagId: 3, code: 'A6015', remoteRunStatus: 'comm_fault' })],
    [4, mkSync({ tagId: 4, code: 'B8206', remoteRunStatus: 'ok' })],
    [5, mkSync({ tagId: 5, code: 'B8208', remoteRunStatus: 'comm_fault' })],
    [6, mkSync({ tagId: 6, code: 'C8501', remoteRunStatus: 'ok' })],
  ]);

  it('实时 syncOverview 状态优先于手牌板快照', () => {
    expect(resolveHardwareFault(mkTag({ id: 4, code: 'B8206', lockerFault: 'lock_fault' }), syncMap.get(4))).toBeNull();
    expect(resolveHardwareFault(mkTag({ id: 7, code: '9001', lockerFault: 'comm_fault' }), undefined)).toBe('comm_fault');
  });

  it('按男宾/女宾、普通/VIP 分组生成待下架红牌清单并区分空闲与在用', () => {
    const groups = buildOffShelfGroups(tags, syncMap);
    const flatCodes = groups.flatMap((g) => g.items.map((x) => x.tag.code));
    expect(flatCodes).toEqual(['A8061', 'A8110', 'A6015', '9001']);
    expect(groups[0]?.idleCount).toBe(1);
    expect(groups[0]?.inUseCount).toBe(1);

    const text = formatOffShelfChecklist(groups, '汤崎门店');
    expect(text).toContain('发卡台红牌物理下架清单');
    expect(text).toContain('A8061[离线]');
    expect(text).toContain('A8110[异常]');
    expect(text).toContain('9001[离线]');
  });

  it('自动识别已标维修/暂停但泰格回报已恢复 ok 的待重新上架手牌', () => {
    const rec = buildRecoveredList(tags, syncMap);
    expect(rec.map((r) => r.tag.code)).toEqual(['B8206']);
    expect(rec[0]?.prevStatus).toBe('repair');
  });

  it('扫牌快速分拣准确区分绿牌、未隔离红牌、已隔离牌、在用牌与未知牌', () => {
    expect(classifyTriageScan('c8501', tags, syncMap).verdict).toBe('ok');
    expect(classifyTriageScan('A8061', tags, syncMap).verdict).toBe('fault_active');
    expect(classifyTriageScan('B8206', tags, syncMap).verdict).toBe('isolated');
    expect(classifyTriageScan('A8110', tags, syncMap).verdict).toBe('in_use');
    expect(classifyTriageScan('Z9999', tags, syncMap).verdict).toBe('unknown');
  });
});
