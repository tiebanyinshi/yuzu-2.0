// 整单调整（8.3.30 起，docs/CASHIER_V8326.md 第 33 节）前台、服务端共用的算法。
// 收银台抢救（店主 2026-12-05，docs/CASHIER_RESCUE.md 第 3.5 节）：原来收银台页面与服务端各写一份，合成这一份。

/** 整单打折按应收算出减多少（分）：应收 − 四舍五入（应收 × 折扣万分比 ÷ 10000） */
export const discountAmountOf = (base: number, rateBp: number): number => base - Math.round((base * rateBp) / 10000);
