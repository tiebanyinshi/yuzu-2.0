// 同房先做完的客人去别的房接着做（试营业前排查，2026-12-31）：几位客人同一间房，先做完的那位接着要做这间做不了的项目
// （例如先 SPA、后足疗）。原来哪条路都走不通：「退房」要等同房的人都做完，「换房」只能换同一类房，再登记又说「先在那间房退房」，
// 只好先到收银台结账。现在他另登记到别的房间、床位，就算离开原来那间：他的登记单按退房收尾，同房的人照常用那间。
//   · 只管钟都下了、没有排着的钟、房里还有别的客人的；他是最后一位的照旧先退房（要看过房费，房间转待清）；
//   · 有房费记在他这张登记单上、还没收的（按导入的房间价格、按业态规则收的旧算法）不许就这么走：先到收银台收，免得这一段记重、记漏；
//   · 计费单（新房费计价）是整间房一份，留给还在房里的人接着算，与「只换一位」同一个口径（room-center-guest-move.ts）。
// 锁：调用方（assertNotRegistered）已经锁住这张登记单；不锁、不改原来那间的房态行（与床位、轰趴房下钟即走同一个做法）。

import { formatYuan } from '@shared/money';
import type { Db, Tx } from '../db';
import { conflict } from '../lib/errors';
import { logRoomEvent } from './room-center-core';
import { cashierRoomFees } from './room-center-fees';

/** 房里还有没有别的客人开着登记单（r 是要走的那位的登记单） */
export const othersInRoomSql = (db: Db | Tx) => db`EXISTS (SELECT 1 FROM room_registrations o WHERE o.space_id = r.space_id AND o.id <> r.id AND o.status = 'open')`;
/** 这位客人还有没有排着的钟（到点要派进他登记的那间房） */
export const queuedClockSql = (db: Db | Tx) => db`EXISTS (SELECT 1 FROM queued_clocks q WHERE q.visit_id = r.visit_id AND q.status = 'queued')`;

/** 离开原来那间：登记单按退房收尾、原来那间记一条事件。有排着的钟、有房费没收的拒绝，写明先做什么 */
export async function leaveSharedRoomTx(
  tx: Tx,
  r: { id: number; spaceId: number; visitId: number; tagCode: string; label: string; billAmount: number; queued: boolean },
  c: { at: Date; actorId: number; to: string },
): Promise<void> {
  if (r.queued) throw conflict('QUEUE_PENDING', `手牌 ${r.tagCode} 在 ${r.label} 还有排着的钟：先在「排队的钟」里现在就派或退掉，再安排去别的房`);
  const fee = (await cashierRoomFees(tx, [r.visitId], c.at)).find((f) => f.registrationId === r.id);
  if (fee) {
    throw conflict('ROOM_FEE_DUE', `手牌 ${r.tagCode} 在 ${r.label} 有房费 ${formatYuan(fee.quote.amount)} 还没收：先到收银台结清（客人不走就用「买单不离场」），再安排去别的房`, {
      roomFee: fee.quote.amount,
    });
  }
  await tx`
    UPDATE room_registrations SET status = 'closed', closed_at = greatest(opened_at, ${c.at}), closed_by = ${c.actorId}, close_kind = 'checkout', unpaid_cents = ${r.billAmount}
    WHERE id = ${r.id}`;
  await logRoomEvent(tx, {
    spaceId: r.spaceId,
    kind: 'checkout',
    registrationId: r.id,
    detail: { room: r.label, tag: r.tagCode, unpaid: r.billAmount, inHouse: r.billAmount > 0, auto: 'next_room', to: c.to },
    staffId: c.actorId,
    at: c.at,
  });
}
