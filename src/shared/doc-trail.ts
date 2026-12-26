// 单据上「谁在什么时候做了什么」的几项：登记、确认、退回、作废。各种单据的返回都带同样的字段，写在一处。

/** 作废的痕迹：没作废的三项都为空 */
export interface VoidTrail {
  voidedByName: string | null;
  voidedAt: string | null;
  voidReason: string | null;
}

/** 要审批的单据（采购付款、期初未付、出入库单、报销单）从登记到作废的痕迹 */
export interface DocTrail extends VoidTrail {
  note: string;
  createdBy: number;
  createdByName: string;
  createdAt: string;
  confirmedByName: string | null;
  confirmedAt: string | null;
  returnedReason: string | null;
  isSynthetic: boolean;
}
