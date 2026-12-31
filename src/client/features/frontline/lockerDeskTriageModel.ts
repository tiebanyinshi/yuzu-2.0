/**
 * 柜况页「红牌清池下架 · 已修好待上架 · 扫牌快速分拣」纯逻辑模型（店主 2026-12-31）：
 * 面向一线「人手拿物理手牌 → 读卡器滴卡」实际场景：
 *   1. 把全店当前仍处于正常可发状态（active && !locked && serviceStatus==='normal'）但泰格报离线/锁异常的红牌按区段排好清单，
 *      方便交接班 5 分钟照单把物理红牌抽进待修盒，并支持一键批量标为待修；
 *   2. 利用泰格实时推送，自动发现「曾标待修/暂停但硬件已恢复 ok」的柜子，提示重新上架回发卡架；
 *   3. 消毒/回收手牌上发卡台前的「快速扫牌分拣」（无提示音，纯大字视觉反馈 + 批量标待修）。
 */
import { normalizeTagCode, ZONE_LABELS, type BoardTag } from '@shared/frontdesk';
import { isLockerFaultNote, type LockerSyncItemView } from '@shared/lockers';
import { zoneKeyOf, zoneTitle } from './lockerDeskModel';
import { lockerFaultLabel, type LockerFaultKind } from './issueDeskFault';

export interface TriageOffShelfItem {
  tag: BoardTag;
  fault: LockerFaultKind;
  groupKey: string;
  groupLabel: string;
  inUse: boolean;
}

export interface TriageOffShelfGroup {
  groupKey: string;
  groupLabel: string;
  items: TriageOffShelfItem[];
  idleCount: number;
  inUseCount: number;
}

export interface TriageRecoveredItem {
  tag: BoardTag;
  prevStatus: 'repair' | 'paused';
  groupLabel: string;
}

export type TriageScanVerdict = 'ok' | 'fault_active' | 'isolated' | 'in_use' | 'unknown';

export interface TriageScanEntry {
  code: string;
  at: number;
  verdict: TriageScanVerdict;
  headline: string;
  detail: string;
  tagId?: number;
  fault?: LockerFaultKind;
}

/** 读取某个柜子当前的泰格硬件状态（优先实时 syncOverview，兜底手牌板 lockerFault） */
export function resolveHardwareFault(tag: BoardTag, sync?: LockerSyncItemView): LockerFaultKind | null {
  if (sync?.remoteRunStatus === 'comm_fault' || sync?.remoteRunStatus === 'lock_fault') return sync.remoteRunStatus;
  if (sync?.remoteRunStatus === 'ok') return null;
  return tag.lockerFault ?? null;
}

function groupSortKey(t: BoardTag): string {
  const sexRank = t.zone === 'male' ? '0' : '1';
  const kindRank = t.kind === 'vip' ? '1' : '0';
  return `${sexRank}:${kindRank}:${zoneKeyOf(t)}`;
}

/** 全店待下架红牌（正常在池但硬件报离线/锁异常）按男女宾+分区整理 */
export function buildOffShelfGroups(tags: readonly BoardTag[], syncByTagId: ReadonlyMap<number, LockerSyncItemView>): TriageOffShelfGroup[] {
  const map = new Map<string, TriageOffShelfGroup>();
  const sorted = [...tags].sort((a, b) => {
    const ka = groupSortKey(a);
    const kb = groupSortKey(b);
    if (ka !== kb) return ka.localeCompare(kb, 'en');
    return a.code.localeCompare(b.code, 'en', { numeric: true });
  });
  for (const tag of sorted) {
    if (!tag.active || tag.locked || tag.serviceStatus !== 'normal') continue;
    const fault = resolveHardwareFault(tag, syncByTagId.get(tag.id));
    if (!fault) continue;
    const zKey = zoneKeyOf(tag);
    const groupKey = `${tag.zone}:${zKey}`;
    const groupLabel = zoneTitle(zKey);
    let g = map.get(groupKey);
    if (!g) {
      g = { groupKey, groupLabel, items: [], idleCount: 0, inUseCount: 0 };
      map.set(groupKey, g);
    }
    const inUse = Boolean(tag.visit);
    g.items.push({ tag, fault, groupKey, groupLabel, inUse });
    if (inUse) g.inUseCount += 1;
    else g.idleCount += 1;
  }
  return Array.from(map.values());
}

/**
 * 全店已修复待重新上架清单：当初是因为锁离线、锁具异常标的，现在泰格报锁正常。
 * 人工报修的（门坏、漏水）锁一直在线，不能算「已修好」，留在维修中等人看过按 F3（试营业前排查，2026-12-31）
 */
export function buildRecoveredList(tags: readonly BoardTag[], syncByTagId: ReadonlyMap<number, LockerSyncItemView>): TriageRecoveredItem[] {
  const out: TriageRecoveredItem[] = [];
  for (const tag of tags) {
    if (!tag.active || tag.locked || tag.visit) continue;
    if (tag.serviceStatus !== 'repair' && tag.serviceStatus !== 'paused') continue;
    if (!isLockerFaultNote(tag.serviceNote)) continue;
    const sync = syncByTagId.get(tag.id);
    // 只有明确收到泰格回报 remoteRunStatus === 'ok' 才提示可重新上架
    if (sync?.remoteRunStatus !== 'ok') continue;
    out.push({ tag, prevStatus: tag.serviceStatus, groupLabel: zoneTitle(zoneKeyOf(tag)) });
  }
  return out.sort((a, b) => a.tag.code.localeCompare(b.tag.code, 'en', { numeric: true }));
}

/** 导出给发卡台/工程部的纯文本物理下架清单 */
export function formatOffShelfChecklist(groups: readonly TriageOffShelfGroup[], storeName: string): string {
  const total = groups.reduce((s, g) => s + g.items.length, 0);
  const idleTotal = groups.reduce((s, g) => s + g.idleCount, 0);
  const inUseTotal = groups.reduce((s, g) => s + g.inUseCount, 0);
  const lines: string[] = [`【${storeName} · 发卡台红牌物理下架清单】`, `共 ${total} 个（空闲立即可抽 ${idleTotal} 个${inUseTotal > 0 ? `，在用待离场回收 ${inUseTotal} 个` : ''}）`, ''];
  for (const g of groups) {
    const idleItems = g.items.filter((x) => !x.inUse);
    const inUseItems = g.items.filter((x) => x.inUse);
    lines.push(`■ ${g.groupLabel}（${g.items.length} 个）`);
    if (idleItems.length) {
      lines.push(`  空闲抽离：${idleItems.map((x) => `${x.tag.code}[${x.fault === 'lock_fault' ? '异常' : '离线'}]`).join('、')}`);
    }
    if (inUseItems.length) {
      lines.push(`  在用待收：${inUseItems.map((x) => `${x.tag.code}[${x.fault === 'lock_fault' ? '异常' : '离线'}]`).join('、')}`);
    }
  }
  return lines.join('\n');
}

/** 扫牌快速分拣：判断刚滴入的一张手牌应放「发卡架」还是「红牌待修盒」 */
export function classifyTriageScan(raw: string, tags: readonly BoardTag[], syncByTagId: ReadonlyMap<number, LockerSyncItemView>, at = Date.now()): TriageScanEntry {
  const code = normalizeTagCode(raw);
  const tag = tags.find((x) => x.code === code);
  if (!tag) {
    return {
      code,
      at,
      verdict: 'unknown',
      headline: `${code} · 未找到手牌`,
      detail: '不在本店手牌号段内，请核对牌号',
    };
  }
  const fault = resolveHardwareFault(tag, syncByTagId.get(tag.id));
  const areaText = `${ZONE_LABELS[tag.zone].short} · ${zoneTitle(zoneKeyOf(tag), true)}`;
  if (tag.visit) {
    return {
      code: tag.code,
      at,
      verdict: 'in_use',
      headline: `${tag.code} · 客人在用中，勿放发卡架`,
      detail: `${areaText}${fault ? ` · 柜锁${lockerFaultLabel(fault)}（离场后请进待修盒）` : ' · 该手牌在店未结账，请核对'}`,
      tagId: tag.id,
      fault: fault ?? undefined,
    };
  }
  if (!tag.active || tag.locked || tag.serviceStatus !== 'normal') {
    const why = !tag.active ? '已停用' : tag.locked ? `已锁定（${tag.lockReason || '锁定'}）` : tag.serviceStatus === 'repair' ? '已标维修中' : '已暂停使用';
    return {
      code: tag.code,
      at,
      verdict: 'isolated',
      headline: `${tag.code} · 放入待修 / 隔离盒`,
      detail: `${areaText} · ${why}${fault ? ` · 泰格${lockerFaultLabel(fault)}` : ''}`,
      tagId: tag.id,
      fault: fault ?? undefined,
    };
  }
  if (fault) {
    const label = lockerFaultLabel(fault);
    return {
      code: tag.code,
      at,
      verdict: 'fault_active',
      headline: `${tag.code} · ${label}，放入待修盒！`,
      detail: `${areaText} · 当前仍在正常牌池中，请勿放回发卡架（可顺手批量标为待修）`,
      tagId: tag.id,
      fault,
    };
  }
  return {
    code: tag.code,
    at,
    verdict: 'ok',
    headline: `${tag.code} · 正常，放发卡架`,
    detail: `${areaText} · 柜锁正常，可直接上架发牌`,
    tagId: tag.id,
  };
}
