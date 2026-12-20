// 康美养生 VIP 优先服务（店主 2026-12-19 确认《康美养生 VIP 优先服务方案 V1.0》）：
// 仅适用于「安排项目开房候排（room_await）」与「排队等房（room_wait）」两个场景，前后端共用此纯函数算法：
//   · 两条队列：
//     - 优先服务队列：已加入 VIP 队列的客人 + 员工核实等满 20 分钟后手动纳入「优先保护」的普通客人；
//       两类客人同等优先，队内按原项目登记 / 排队时间先后排序（保留原时间）；
//     - 普通服务队列：其余等候客人，按原登记 / 排队时间先后排序；
//   · 2:1 实际插队原则：
//     - 普通客人先登记时，可先安排两位后登记的优先客人，再安排先登记的普通客人（VIP 与优先保护共用名额）；
//     - 只有实际插队（优先客人登记时间晚于排首位的普通客人，却先被安排）才占名额；
//       优先客人原本就先登记、按顺序安排的不占名额（即使已连续安排两位 VIP，后到的普通客人也不能排到先来的 VIP 前面）；
//     - 只有一队有人等候时，直接按该队顺序连续安排，不预留位置。

/** 优先服务队列连续实际插队名额上限（2:1 原则） */
export const VIP_CUT_IN_LIMIT = 2;

/** 普通客人须主动反馈且系统核实等满该分钟数后，员工才可手动点「加入优先保护」 */
export const PRIORITY_PROTECT_MINUTES = 20;

export type VipQueueScope = 'room_await' | 'room_wait';

/** 排队等房按目标房型分桶的桶键（空 = 兼容未指定房型的旧排队） */
export const waitBucketKey = (targetCategoryId: number | null | undefined): string => (targetCategoryId === null || targetCategoryId === undefined ? 'any' : `cat:${targetCategoryId}`);

export interface PriorityQueueEntry {
  id: number | string;
  vip: boolean;
  priorityProtected: boolean;
  /** 原登记 / 原排队时刻（ISO 字符串；手动加入优先保护后保持不变） */
  since: string;
}

export interface PriorityQueueStep<T extends PriorityQueueEntry> {
  entry: T;
  /** 本次安排是否属于实际插到更早登记普通客人前面的插队（占优先名额） */
  cutIn: boolean;
  /** 这一步执行后，该桶已连续实际插队的名额数（0..2） */
  usedAfter: number;
  /** 简明中文说明（页面队列行与操作日志共用） */
  reason: string;
}

/** 是否在优先服务队列中（VIP 与手动优先保护同等优先） */
export const isPriorityMember = (e: Pick<PriorityQueueEntry, 'vip' | 'priorityProtected'>): boolean => Boolean(e.vip || e.priorityProtected);

const sinceMs = (since: string): number => {
  const t = Date.parse(since);
  return Number.isFinite(t) ? t : 0;
};

const compareEntry = (a: PriorityQueueEntry, b: PriorityQueueEntry): number => {
  const diff = sinceMs(a.since) - sinceMs(b.since);
  if (diff !== 0) return diff;
  if (typeof a.id === 'number' && typeof b.id === 'number') return a.id - b.id;
  return String(a.id).localeCompare(String(b.id));
};

const clampUsed = (n: number): number => Math.max(0, Math.min(VIP_CUT_IN_LIMIT, Math.trunc(Number.isFinite(n) ? n : 0)));

/**
 * 预测从当前队列快照与当前已用实际插队名额出发的完整安排顺序。
 * enabled 为 false（后台关闭 VIP 队列开关）时退化为全队按原登记时间先后排序。
 */
export function predictPriorityOrder<T extends PriorityQueueEntry>(entries: readonly T[], initialUsedCutIns: number, enabled = true): PriorityQueueStep<T>[] {
  if (!enabled) {
    return [...entries].sort(compareEntry).map((entry) => ({
      entry,
      cutIn: false,
      usedAfter: 0,
      reason: '按登记先后顺序',
    }));
  }
  const prio = entries.filter(isPriorityMember).sort(compareEntry);
  const norm = entries.filter((e) => !isPriorityMember(e)).sort(compareEntry);
  const out: PriorityQueueStep<T>[] = [];
  let used = clampUsed(initialUsedCutIns);

  while (prio.length > 0 || norm.length > 0) {
    if (prio.length === 0) {
      const next = norm.shift()!;
      used = 0;
      out.push({ entry: next, cutIn: false, usedAfter: 0, reason: '普通队列按登记先后' });
    } else if (norm.length === 0) {
      const next = prio.shift()!;
      used = 0;
      out.push({ entry: next, cutIn: false, usedAfter: 0, reason: '优先队列按登记先后（不预留）' });
    } else {
      const p = prio[0]!;
      const n = norm[0]!;
      if (sinceMs(p.since) <= sinceMs(n.since)) {
        prio.shift();
        out.push({ entry: p, cutIn: false, usedAfter: used, reason: '原登记更早，按序安排（不占名额）' });
      } else if (used < VIP_CUT_IN_LIMIT) {
        prio.shift();
        used += 1;
        out.push({ entry: p, cutIn: true, usedAfter: used, reason: `实际插队 · 占优先名额 ${used}/${VIP_CUT_IN_LIMIT}` });
      } else {
        norm.shift();
        used = 0;
        out.push({ entry: n, cutIn: false, usedAfter: 0, reason: '优先名额已满 2 位，轮到先登记普通客人' });
      }
    }
  }
  return out;
}

/**
 * 实际完成一次安排/留房后，计算该队列桶下一步的 2:1 实际插队计数（服务端落库用）：
 * - 安排了普通客人，或安排时已无其他等候中的普通客人 → 清零为 0；
 * - 安排了优先客人，且其原登记时间晚于剩余等候普通客人里最早的一位 → 属于实际插队，名额 +1（上限 2）；
 * - 安排了优先客人，但其原登记时间不晚于剩余普通客人 → 按自然顺序安排，不占名额，计数保持不变。
 */
export function nextCutInCount(selected: PriorityQueueEntry, remainingOthers: readonly PriorityQueueEntry[], currentUsedCutIns: number, enabled = true): { cutIn: boolean; nextUsed: number } {
  if (!enabled) return { cutIn: false, nextUsed: 0 };
  const used = clampUsed(currentUsedCutIns);
  if (!isPriorityMember(selected)) return { cutIn: false, nextUsed: 0 };
  const norms = remainingOthers.filter((e) => !isPriorityMember(e));
  if (norms.length === 0) return { cutIn: false, nextUsed: 0 };
  const earliestNorm = norms.reduce((min, cur) => Math.min(min, sinceMs(cur.since)), Number.POSITIVE_INFINITY);
  if (sinceMs(selected.since) > earliestNorm) {
    return { cutIn: true, nextUsed: Math.min(VIP_CUT_IN_LIMIT, used + 1) };
  }
  return { cutIn: false, nextUsed: used };
}

/** 到指定时刻（服务端钟）已经等候了多少整分钟 */
export const waitedMinutesAt = (sinceIso: string, nowMs: number): number => Math.max(0, Math.floor((nowMs - sinceMs(sinceIso)) / 60_000));

/** 是否已满足「普通客人手动加入优先保护」条件（不自动转入，须满 20 分钟由员工手动操作） */
export const canJoinPriorityProtection = (entry: { vip?: boolean; priorityProtected?: boolean; since: string }, nowMs: number): boolean =>
  !entry.vip && !entry.priorityProtected && waitedMinutesAt(entry.since, nowMs) >= PRIORITY_PROTECT_MINUTES;
