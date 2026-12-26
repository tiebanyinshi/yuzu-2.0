// 团员结账离场时刷会员卡付的消费单怎么认（CX103，docs/CASHIER_REVAMP.md 第 15.10 节）：交班、客户经理按「单独扣卡」统计时要排除它。
// 单独放在模块根目录、不引别的模块（写法同 team-leave-discounts.ts）：交班从 frontdesk 的入口引会绕成一圈
// （shifts → frontdesk → refunds → shifts），先加载退款的地方会拿到还没就绪的定义。

import type { Db } from '../db';

/**
 * 不是「团员结账离场时刷会员卡付的」消费单（CX103，docs/CASHIER_REVAMP.md 第 15.10 节）。这样的消费单 checkout_id 一直是空的（消费单写了不能改），
 * 钱算在团队最后那张结账单的收款里——按「checkout_id 为空 = 单独扣卡」统计的地方都要带上它，不然最后结账以后就算两次。
 * alias 是查询里消费单的别名；离场以后还没一起结账的、最后退回原卡的也不算单独扣卡
 */
export const notLeavePrepay = (db: Db, alias: string) => db`NOT EXISTS (SELECT 1 FROM tag_deposits lp WHERE lp.consumption_id = ${db(alias)}.id AND lp.carried)`;
