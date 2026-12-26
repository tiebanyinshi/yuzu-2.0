// 部门资产（店主 2026-12-25，docs/DEPT_ASSETS.md 第 4 节）：部门看自己的设备（资产卡片）、换保管人与位置、申请报损。前后端共用。

import type { AssetCategory, AssetStatus } from './assets';

/** 报损最多附几张照片 */
export const SCRAP_PHOTOS_MAX = 6;

/** 部门看到的一张资产卡片：没有原值 */
export interface DeptAsset {
  id: number;
  assetNo: string;
  name: string;
  category: AssetCategory;
  status: AssetStatus;
  /** 放在小仓的哪个位置；没标为空，原来写的文字在 location */
  placeId: number | null;
  location: string;
  keeper: string;
  acquiredOn: string;
  version: number;
  /** 在等审批的报损申请；没有为空 */
  scrap: { id: number; reason: string; createdByName: string; canCancel: boolean } | null;
}

export interface DeptAssetList {
  items: DeptAsset[];
  can: {
    /** 换保管人：部门主管、店主 */
    keeper: boolean;
    /** 标位置：本部门的人、店主、管所有小仓的 */
    place: boolean;
    /** 申请报损：本部门的人、店主 */
    scrap: boolean;
  };
}
