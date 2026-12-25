// 通联每天对账那一行的徽标（src/shared/pay-reconcile.ts 的 payReconcileVerdict）。秒级，不连数据库。
// 原来只分「N 笔对不上」和「对得上」：已撤单、没付成的交易连查 3 次通联都没回话时，那一天照样是绿色的「对得上」——
// 没查到不等于对上了（客人到底付没付还不知道）。
import { expect, it } from 'vitest';
import { payReconcileVerdict } from '../src/shared/pay-reconcile';

it('对账徽标三种：有对不上的写几笔对不上；没有对不上但有没查到的写几笔没查到，不写对得上；都查到都对上才写对得上', () => {
  expect(payReconcileVerdict({ mismatchCount: 0, unreachable: 0 })).toEqual({ kind: 'ok', label: '对得上' });
  // 修之前这一种是绿色的「对得上」
  expect(payReconcileVerdict({ mismatchCount: 0, unreachable: 2 })).toEqual({ kind: 'unchecked', label: '2 笔没查到' });
  expect(payReconcileVerdict({ mismatchCount: 3, unreachable: 0 })).toEqual({ kind: 'mismatch', label: '3 笔对不上' });
  // 两样都有：先说对不上的（没回话的笔数照旧写在后面那一句里）
  expect(payReconcileVerdict({ mismatchCount: 3, unreachable: 1 })).toEqual({ kind: 'mismatch', label: '3 笔对不上' });
});
