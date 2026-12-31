/**
 * 桌台「主牌」：散桌、景观包厢开台时感应的那张手牌。开台接口不收手牌（要主线补），先写进这次开台的称呼「主牌 A8061」；
 * 餐费记在桌上、在桌台结，不在手牌账单里。桌台页（找桌、格子）、收银台（结手牌前提醒桌上还有多少没结）与服务端认同一个写法
 */
export const MAIN_TAG_PREFIX = '主牌 ';
export const mainTagLabel = (code: string) => `${MAIN_TAG_PREFIX}${code}`;
export const mainTagOf = (guestLabel: string | null | undefined): string | null => {
  const m = /^主牌 ([0-9A-Z]+)$/.exec((guestLabel ?? '').trim());
  return m ? m[1]! : null;
};

/** 一张手牌当主牌的、还没结的桌台单（结账核对带给收银台） */
export interface OpenTableBill {
  sessionId: number;
  /** 去哪张桌结：并进别桌的是主台 */
  tableId: number;
  tableName: string;
  /** 并进了哪张桌（在那边一起结）；没并的为 null */
  mergedInto: string | null;
  /** 这次结账里的哪张牌 */
  tagCode: string;
  amount: number;
  /** 转挂账的单：桌子已经空出来，单还没结 */
  parked: boolean;
}
