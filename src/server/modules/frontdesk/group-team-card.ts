// 团队手牌的套餐与备注（2026-12-04 收银需求 10：团队手牌入场后，客人消费时在下单和买单的地方都要能看到完整的团队套餐和备注）。
// 只读：按来访的 group_booking_id 找团队预订（买单方式、主手牌付哪些在建预订时从套餐抄了一份，以预订上的为准），套餐的名字、说明、
// 每人参考价照套餐现在的（清单套餐的清单与每人价照预订记下的那一份，1206-10；每人成交价、保底人数照预订上的，2026-12-11）；主手牌按同行组的 master_visit_id。收银台、点单页都调 GET /api/frontdesk/visits/:id/team。

import { quotaTotal, type VisitTeamCard } from '@shared/group-reception';
import type { Db } from '../../db';
import { currentStoreId } from '../../lib/store-context';
import { loadFrontdeskRules } from './common';
import { rulesOf } from './group-cover-rules';

export async function teamCardOf(db: Db, visitId: number): Promise<VisitTeamCard | null> {
  const [row] = await db<
    {
      bookingId: number;
      bookingNo: string;
      teamName: string;
      leaderName: string;
      leaderPhone: string;
      packageName: string | null;
      packageNote: string | null;
      perPersonPriceCents: number | null;
      dealPriceCents: number | string | null;
      minCount: number | null;
      ticketTypeName: string | null;
      payMode: VisitTeamCard['payMode'];
      masterCoverRules: Parameters<typeof rulesOf>[0];
      specialRequirements: string;
      masterVisitId: number | null;
      masterTagCode: string | null;
    }[]
  >`
    SELECT b.id AS booking_id, b.booking_no, b.team_name, b.leader_name, b.leader_phone, p.name AS package_name, p.note AS package_note,
           p.per_person_price_cents, b.deal_price_cents, b.min_count, tt.name AS ticket_type_name, b.pay_mode, b.master_cover_rules, b.special_requirements,
           g.master_visit_id, mt.code AS master_tag_code
    FROM visits v
    JOIN group_bookings b ON b.id = v.group_booking_id
    LEFT JOIN group_packages p ON p.id = b.package_id
    LEFT JOIN ticket_types tt ON tt.id = b.ticket_type_id
    LEFT JOIN visit_groups g ON g.id = b.visit_group_id
    LEFT JOIN visits mv ON mv.id = g.master_visit_id AND mv.status <> 'cancelled'
    LEFT JOIN hand_tags mt ON mt.id = mv.tag_id
    WHERE v.id = ${visitId} AND b.store_id = ${currentStoreId()}`;
  if (!row) return null;
  const rules = rulesOf(row.masterCoverRules);
  const ids = [...new Set([...rules.includedItemIds, ...rules.selfPayItemIds])];
  const items = ids.length ? await db<{ id: number; name: string }[]>`SELECT id, name FROM service_items WHERE id = ANY(${ids}::bigint[])` : [];
  const nameOf = (id: number) => items.find((x) => Number(x.id) === id)?.name ?? `项目 ${id}`;
  return {
    bookingId: Number(row.bookingId),
    bookingNo: row.bookingNo,
    teamName: row.teamName,
    leaderName: row.leaderName,
    leaderPhone: row.leaderPhone,
    packageName: row.packageName,
    packageNote: row.packageNote ?? '',
    perPersonPriceCents: rules.lines ? quotaTotal(rules.lines) : row.perPersonPriceCents === null ? null : Number(row.perPersonPriceCents),
    // 店主 2026-12-11（TD2/TD3）：预订上记的每人成交价与保底人数，收银台、点单页对照用
    dealPriceCents: rules.lines && row.dealPriceCents !== null ? Number(row.dealPriceCents) : null,
    minCount: rules.lines && row.minCount !== null ? Number(row.minCount) : null,
    // 店主 2026-12-13：清单套餐的门市价含服务费（成交价是含服务费的一口价），卡片照它比
    serviceFeeBp: (await loadFrontdeskRules(db)).serviceFeeBp,
    ticketTypeName: row.ticketTypeName,
    payMode: row.payMode,
    quota: rules.lines ?? null,
    coverTicket: rules.coverTicket,
    coveredCategories: rules.includedCategories,
    coveredItems: rules.includedItemIds.map(nameOf),
    selfPayItems: rules.selfPayItemIds.map(nameOf),
    specialRequirements: row.specialRequirements,
    masterTagCode: row.masterTagCode,
    isMaster: row.masterVisitId !== null && Number(row.masterVisitId) === visitId,
  };
}
