import type { Db } from '../db';

/** 交班前：这个班次还有没入账、还在支付中的扫码收款 */
export async function unsettledPayOfShift(db: Db, shiftId: number): Promise<{ unconsumed: number; paying: number }> {
  const [r] = await db<{ unconsumed: number; paying: number }[]>`
    SELECT count(*) FILTER (WHERE status = 'paid' AND consumed_kind IS NULL AND refund_cents < amount_cents)::int AS unconsumed,
           count(*) FILTER (WHERE status = 'paying')::int AS paying
    FROM pay_transactions WHERE shift_id = ${shiftId}`;
  return r!;
}
