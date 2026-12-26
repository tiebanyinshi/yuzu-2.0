// 8.2.20 休闲娱乐（docs/V82220_LEISURE.md）：网吧、桌球等按台位开单计时，前后端共用。

/** 价目表里的一种娱乐（「娱乐价格」表按时长收费的那几行）按什么建台位与计费 */
export interface LeisurePlanRow {
  /** 价目表里的名称（就是业态名，最多 8 字） */
  name: string;
  /** 对接的收银项目（价目表切换生效时建的）；没有的建不了计费 */
  itemId: number | null;
  itemName: string | null;
  /** 基础价（分）与含的时长（分钟） */
  basePrice: number;
  minMinutes: number;
  /** 加钟价（分，每 stepMinutes 分钟）；价目表没写加钟时按基础价折算每小时价 */
  extraPrice: number;
  stepMinutes: number;
  extraGuessed: boolean;
  /** 价目表写的台数（写了设备号的是设备号的个数）、台账里这个业态已有的台位数 */
  units: number;
  /** 价目表「其他备注」写的设备号 / 房间号（店主 2026-12-11）：台位就用这些编码建；没写为空，按台数用前缀编号 */
  codes: string[];
  existing: number;
  /** 建台位用的编码前缀（大写字母开头） */
  prefix: string;
  /** 建不了的原因（没对接收银项目、时长超过 10 小时……）；能建为 null */
  problem: string | null;
}

export interface LeisurePlan {
  catalogTitle: string | null;
  floors: { id: number; code: string; name: string }[];
  rows: LeisurePlanRow[];
}

export interface LeisureSetupResult {
  types: string[];
  created: string[];
  /** 编码已经有了（同一业态的不重复建；别的业态占用的也跳过） */
  skipped: { code: string; reason: string }[];
}

/**
 * 价目表切换生效以后按「娱乐价格」自动设台位的结果（店主 2026-12-11：导入的娱乐要在房态「休闲娱乐 → 台位」里出来），随切换生效的结果回给页面
 */
export interface LeisureSyncResult {
  /** 设成台位或跟着价目表更新了计费的业态 */
  types: string[];
  /** 新建的台位（编码） */
  created: string[];
  /** 没设成台位、台位没建够的：业态与原因（没对接收银项目、还在房型里、没有楼层……） */
  blocked: { name: string; reason: string }[];
  /** 整个没做的原因（经办人没有「系统设置」权限、出错了）；做了或不用做为 null */
  skippedAll: string | null;
  /** 没权限没做成、又确实有要改的：哪几种台位（没有要改的不算没同步） */
  pending?: string[];
}

/** 常见娱乐的编码前缀；别的按 E + 序号字母 */
const PREFIXES: Record<string, string> = { 网吧: 'NB', 电竞: 'DJ', 桌球: 'ZQ', 台球: 'TQ', 棋牌: 'QP', 麻将: 'MJ', 电玩: 'DW', 乒乓球: 'PP', 飞镖: 'FB' };
export function leisurePrefix(name: string, index: number): string {
  const hit = Object.entries(PREFIXES).find(([k]) => name.includes(k));
  return hit ? hit[1] : `E${String.fromCharCode(65 + (index % 26))}`;
}

/** 台位编码：前缀 + 两位序号（NB01） */
export const leisureCode = (prefix: string, n: number) => `${prefix}${String(n).padStart(2, '0')}`;
