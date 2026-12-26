// 价目表与房间、台位之间「提交以后另起一个事务做的同步」没做成时的留痕（店主 2026-12-26；docs/PRICE_CATALOG.md 第 18 节）。
// 主操作已经生效、同步没成：不把整笔报成失败，记下哪一样没同步、为什么，在后台「房间」「价目与套餐」和前台台位、房态上提示，能点「重新同步」。

export const PRICE_SYNC_KINDS = ['leisure', 'rooms', 'massage_types', 'draft_plan'] as const;
/** leisure 台位计费跟价目表；rooms 价目表 → 按摩项目分类、项目与房间；massage_types 项目与房间 → 价目表的支持房型；draft_plan 导入时人工确认的分类 */
export type PriceSyncKind = (typeof PRICE_SYNC_KINDS)[number];

/** 哪一样没同步 */
export const PRICE_SYNC_LABELS: Record<PriceSyncKind, string> = {
  leisure: '台位计费没跟上价目表',
  rooms: '按摩项目分类、「项目与房间」没跟上价目表',
  massage_types: '价目表的支持房型没跟上「项目与房间」',
  draft_plan: '导入时确认的按摩项目分类没记下',
};

/** 没同步以前现在照什么在用、点「重新同步」会怎么做 */
export const PRICE_SYNC_HINTS: Record<PriceSyncKind, string> = {
  leisure: '价钱已经是新的，起步时长和加钟还是原来的。重新同步后台位照价目表收；单独设过价的台位不动。',
  rooms: '排房还照原来的分类和能做的房间。重新同步会按价目表重设「能做 / 不能做」，首选保留；这期间在「项目与房间」手工改过的会被盖掉。',
  massage_types: '排房已经照「项目与房间」的新设置，价目表里写的支持房型还是旧的。重新同步只改价目表，不动「项目与房间」。',
  draft_plan: '不重新同步的话，切换生效时按系统自动匹配归类。',
};

/** 没做成的一次同步 */
export interface PriceSyncFailure {
  id: string;
  kind: PriceSyncKind;
  /** 哪一步操作之后没同步成（「切换生效「…」」「改价「…」」） */
  source: string;
  reason: string;
  /** 什么时候（ISO） */
  at: string;
  staffName: string | null;
}

export interface PriceSyncStatus {
  failures: PriceSyncFailure[];
}

/** 重新同步的结果：还没成的留在 failures 里 */
export interface PriceSyncRetryResult extends PriceSyncStatus {
  done: number;
  /** 没做的说明（没权限这些） */
  skipped: string[];
}

/** 这几样在哪一块页面上提示：台位页只看台位计费，房间页看排房那两样 */
export const TABLE_SYNC_KINDS: readonly PriceSyncKind[] = ['leisure'];
export const ROOM_SYNC_KINDS: readonly PriceSyncKind[] = ['rooms', 'massage_types'];
