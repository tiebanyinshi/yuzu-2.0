// 部门按位置盘点（docs/DEPT_ASSETS.md 第 5.1 节）：前后端共用的类型与「应有多少」的算法。

import type { CountReason, InvDocStatus, InvDocType } from './inventory';
import type { ManageMode } from './material-categories';

/** 「没标位置」那一处在接口里的编号 */
export const NO_PLACE = 0;
/** 「软件、会员、账号」（虚拟资产）那一处的编号 */
export const VIRTUAL_SPOT = -1;

export type CountStatus = 'open' | 'submitted' | 'cancelled';
/** fill 填的数；match 看着应有数点了「其余都对」 */
export type CountHow = 'fill' | 'match';
/** 对得上 / 有差异 / 账上没有、补进来 / 这次没盘到 */
export type CountOutcome = 'same' | 'diff' | 'opening' | 'left';

/**
 * 这一处应该有多少；算不出来（要人填）返回 null：
 *   · 只放一处的：就是账上的数；
 *   · 放几处、各处应放数量都填了、加起来正好是账上的：这一处的应放数量；
 *   · 其余的：别处都点过了，剩下的都该在这里；还有别处没点的，先盘的这处要填。
 * spots 是这样东西现在放着的每一处（含这一处）；counted 是已经点过、点完没有收发的数。
 */
export function expectedAt(spots: readonly { placeId: number; parMilli: number | null; counted: number | null }[], placeId: number, bookMilli: number): number | null {
  const here = spots.find((s) => s.placeId === placeId);
  if (!here) return null;
  if (spots.length === 1) return bookMilli;
  if (spots.every((s) => s.parMilli !== null) && spots.reduce((n, s) => n + s.parMilli!, 0) === bookMilli) return here.parMilli;
  let rest = bookMilli;
  for (const s of spots) {
    if (s === here) continue;
    if (s.counted === null) return null;
    rest -= s.counted;
  }
  return rest >= 0 ? rest : null;
}

export interface CountSummary {
  id: number;
  countNo: string;
  status: CountStatus;
  /** 这次一起盘设备和虚拟资产 */
  withAssets: boolean;
  startedByName: string;
  startedAt: string;
  submittedByName: string | null;
  submittedAt: string | null;
  cancelReason: string;
  /** 提交以后才有 */
  tally: Record<CountOutcome, number> | null;
}

export interface CountSpot {
  /** 0 = 没标位置的 */
  placeId: number;
  name: string;
  note: string;
  /** 这一处要盘几样 */
  items: number;
  /** 有人点过「盘完」 */
  done: boolean;
  doneByName: string | null;
  doneAt: string | null;
  claimedBy: { id: number; name: string; at: string } | null;
  /** 盘完以后又有收发、或者又多出来的，要重数几样 */
  recount: number;
  version: number;
}

export interface CountItem {
  materialId: number;
  code: string;
  name: string;
  specification: string;
  category: string;
  inventoryUnit: string;
  decimals: number;
  /** 整个小仓账上有多少 */
  bookMilli: number;
  /** 这一处应该有多少；null = 放在几处、算不出来，要填 */
  expectedMilli: number | null;
  /** 也放在别处的：哪一处、点过了多少 */
  others: { name: string; countedMilli: number | null }[];
  /** 已经点过的数 */
  counted: { milli: number; how: CountHow; byName: string } | null;
  /** 点过以后又有收发，要重数 */
  stale: boolean;
}

export interface CountDetail extends CountSummary {
  warehouse: { id: number; name: string };
  department: { id: number; name: string };
  spots: CountSpot[];
  canCount: boolean;
}

export type CountAssetKind = 'fixed' | 'virtual';
/** 设备：在 / 找不到 / 坏了；虚拟资产：在用 / 不用了；left 这次没盘到 */
export type CountAssetState = 'here' | 'missing' | 'broken' | 'unused' | 'left';

/** 这件设备盘过以后（或还在等审批）的那张报损申请 */
export interface AssetScrapState {
  status: 'submitted' | 'confirmed' | 'returned' | 'cancelled';
  requestNo: string;
  /** 不同意的原因 */
  handleNote: string;
}

export interface CountAsset {
  kind: CountAssetKind;
  id: number;
  no: string;
  name: string;
  /** 保管人、存放位置；虚拟资产是平台、账号、保管人、到期日 */
  detail: string;
  /** 归到哪一处盘 */
  spotId: number;
  /** 是这次要盘的（本部门、没报废没停用）；不是的是扫到的别人的 */
  mine: boolean;
  otherDepartment: string | null;
  mark: { state: CountAssetState; note: string; byName: string | null } | null;
  /** 卡片、虚拟资产现在的状态 */
  status: string;
  /** 找不到的设备库管查的结果 */
  resolution: 'found' | 'lost' | null;
  resolveNote: string;
  scrap: AssetScrapState | null;
}

export interface MissingAsset {
  id: number;
  assetId: number;
  assetNo: string;
  name: string;
  departmentName: string | null;
  keeper: string;
  location: string;
  placeName: string | null;
  note: string;
  checkedByName: string | null;
  checkedAt: string;
  countNo: string;
  resolution: 'lost' | null;
  resolveNote: string;
  scrap: AssetScrapState | null;
}

export interface CountSpotDetail {
  spot: CountSpot;
  items: CountItem[];
  assets: CountAsset[];
}

/** 按大类：账上几样、对得上几样、有差异几样、没盘到几样 */
export interface CountGroup {
  name: string;
  total: number;
  same: number;
  diff: number;
  left: number;
}

/** 看得到所有小仓的岗位的总览：一个部门一行 */
export interface CountOverviewRow {
  department: { id: number; name: string };
  /** 本月存货：月初有结存的里面盘到几样 */
  stock: { required: number; counted: number; done: boolean };
  open: { id: number; startedByName: string; startedAt: string; spots: number; done: number } | null;
  last: { id: number; on: string; groups: CountGroup[] } | null;
  assets: { total: number; lastOn: string | null; due: boolean };
}

export interface CountResultRow {
  materialId: number;
  code: string;
  name: string;
  specification: string;
  inventoryUnit: string;
  decimals: number;
  outcome: CountOutcome;
  bookMilli: number;
  countedMilli: number | null;
  mode: ManageMode;
  /** 大差异：要写原因类别与说明，提交后要审批 */
  big: boolean;
  /** 生成的单据（提交以后）与它现在的状态 */
  doc: { id: number; docNo: string; docType: InvDocType; status: InvDocStatus } | null;
  /** 生成单据时写的原因 */
  reason: CountReason | 'pending' | null;
  reasonNote: string;
}

export interface CountResult {
  /** 除了「对得上」的都逐样列出；对得上的只给几样 */
  same: number;
  rows: CountResultRow[];
  assets: CountAsset[];
  groups: CountGroup[];
  /** 没盘完的位置：提交前要勾「这几处这次不盘」 */
  leftSpots: { placeId: number; name: string; items: number }[];
  /** 要重数的：重数完才能提交 */
  recount: { placeId: number; placeName: string; materialId: number | null; name: string }[];
  /** 提交时带回来：和看到的不一样就不提交 */
  digest: string;
}

export interface DeptCounts {
  open: CountSummary | null;
  recent: CountSummary[];
  /** 设备和虚拟资产：几件、上次哪天盘的、这一期该不该盘 */
  assets: { total: number; lastOn: string | null; due: boolean };
  canCount: boolean;
}

/** 一次最多存几样 */
export const COUNT_MAX_LINES = 1000;
/** 一张单据最多 100 行（库存单据原来的限制）：差异多的分几张 */
export const COUNT_DOC_LINES = 100;

/** 盘点页填到一半的数：连同填的时候看到的账面一起记，换了页面、隔天回来才知道还算不算数 */
export interface CountFill {
  text: string;
  bookMilli: number;
}

/** 填到一半的数现在还能不能用：填的时候的账面和现在的不一样，中间有过收发，要重数（不能把旧数当成按新账面数的） */
export const fillOutdated = (fill: CountFill | undefined, bookMilli: number): boolean => !!fill && fill.bookMilli !== bookMilli;
