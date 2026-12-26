// 通联每天对账（docs/ALLINPAY.md 第 9 节）：后台「通联对账」每个营业日那一行给什么结论。页面与用例共用。

import type { PayReconcileDay } from './integrations';

/**
 * 一天对账的结论（那一行的徽标）：有对不上的写几笔对不上；没有对不上、但有几笔通联一直没回话的写「N 笔没查到」，
 * 不写「对得上」——没查到不等于对上了，那几笔客人到底付没付还不知道（`AGENTS.md`「结果待确认」：查不到不能断定没生效）；
 * 该查的都查到了、都对上才写「对得上」。
 */
export function payReconcileVerdict(d: Pick<PayReconcileDay, 'mismatchCount' | 'unreachable'>): { kind: 'mismatch' | 'unchecked' | 'ok'; label: string } {
  if (d.mismatchCount > 0) return { kind: 'mismatch', label: `${d.mismatchCount} 笔对不上` };
  if (d.unreachable > 0) return { kind: 'unchecked', label: `${d.unreachable} 笔没查到` };
  return { kind: 'ok', label: '对得上' };
}
