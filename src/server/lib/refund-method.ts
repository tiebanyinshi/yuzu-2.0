// 次卡退卡、会员卡退押金照原来收的方式退（JD12）：服务端的核对与记法。规则与文字在 @shared/refund-method，页面用的是同一份。

import { z } from 'zod';
import type { PaymentMethod } from '@shared/labels';
import { METHOD_REASON_MAX, reasonWithMethodChange, refundMethodChanged, refundMethodProblem } from '@shared/refund-method';
import { unprocessable } from './errors';

/** 换方式的原因：换了方式才要；没换的带了也不记 */
export const MethodReason = z.string().trim().min(2, '换方式的原因至少写 2 个字').max(METHOD_REASON_MAX, `换方式的原因最多 ${METHOD_REASON_MAX} 字`).optional();

/**
 * 换了方式没写原因的拒绝，什么都不记；写了的接在退卡原因后面存（退卡单、台账上直接看得到），原来怎么收的、为什么换记进操作记录。
 * 原来的方式在锁里读（次卡一行、会员一行），所以放在调用方的事务里核对
 */
export function refundMethodDecision(
  o: { origin: PaymentMethod | null; method: PaymentMethod | null; amount: number; methodReason?: string },
  reason: string,
): { reason: string; audit: { originMethod?: PaymentMethod; methodReason?: string } } {
  if (!o.method) return { reason, audit: {} };
  const choice = { origin: o.origin, method: o.method, amount: o.amount, reason: o.methodReason };
  const problem = refundMethodProblem(choice);
  if (problem) throw unprocessable('REFUND_METHOD_REASON', `${problem}。页面上没有填这个原因的地方，先刷新页面`, { origin: o.origin, field: 'methodReason' });
  return { reason: reasonWithMethodChange(reason, choice), audit: refundMethodChanged(choice) ? { originMethod: o.origin!, methodReason: o.methodReason } : {} };
}
