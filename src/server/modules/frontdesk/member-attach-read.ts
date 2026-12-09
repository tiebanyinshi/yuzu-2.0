// 手牌详情里收银台改版 ⑦ 加的几项（只读，getVisit 调）：会员是谁、什么时候、怎么挂上的（CX66 撤下会员按它）、
// 消费密码设没设、今天锁没锁（CX61），这张由哪张代付、替哪几张代付（CX49，两张都在店才算）。

import type { VisitDetail } from '@shared/frontdesk';
import type { MemberAttachVia } from '@shared/member-pin';
import type { Db } from '../../db';
import { payPinStatesOf } from './pay-pin';

export async function visitMemberExtras(
  db: Db,
  timezone: string,
  v: { id: number; status: string; memberId: number | null; checkedInAt: string; checkedInById: number; checkedInByName: string },
): Promise<Pick<VisitDetail, 'memberAttach' | 'payBy' | 'paysFor'> & { payPin: { set: boolean; locked: boolean; remaining: number } | null }> {
  const [row] = await db<{ at: string | null; byId: number | null; byName: string | null; via: MemberAttachVia | null; payById: number | null; payByCode: string | null }[]>`
    SELECT v.member_attached_at AS at, v.member_attached_by AS by_id, s.display_name AS by_name, v.member_attach_via AS via,
           p.id AS pay_by_id, ph.code AS pay_by_code
    FROM visits v LEFT JOIN staff s ON s.id = v.member_attached_by
    LEFT JOIN visits p ON p.id = v.pay_by_visit_id AND p.status = 'open' AND v.status = 'open' LEFT JOIN hand_tags ph ON ph.id = p.tag_id
    WHERE v.id = ${v.id}`;
  const paysFor =
    v.status === 'open'
      ? (
          await db<{ visitId: number; tagCode: string }[]>`
            SELECT f.id AS visit_id, h.code AS tag_code FROM visits f JOIN hand_tags h ON h.id = f.tag_id
            WHERE f.pay_by_visit_id = ${v.id} AND f.status = 'open' ORDER BY f.id`
        ).map((r) => ({ visitId: Number(r.visitId), tagCode: r.tagCode }))
      : [];
  const memberAttach =
    v.memberId === null
      ? null
      : row?.at
        ? { at: row.at, byId: Number(row.byId), byName: row.byName ?? '', via: row.via }
        : // 接待时就记的（或升级前补记的）：按开牌的人、开牌时间算
          { at: v.checkedInAt, byId: v.checkedInById, byName: v.checkedInByName, via: null };
  const pin = v.memberId === null ? undefined : (await payPinStatesOf(db, timezone, [v.memberId])).get(v.memberId);
  return {
    memberAttach,
    payBy: row?.payById ? { visitId: Number(row.payById), tagCode: row.payByCode ?? '' } : null,
    paysFor,
    payPin: pin ? { set: pin.set, locked: pin.locked, remaining: pin.remaining } : null,
  };
}
