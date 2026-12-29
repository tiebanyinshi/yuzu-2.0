import { storedQuota, type GroupCoverRules } from '@shared/group-reception';

/** 预订详情、团队手牌和离场分账都按预订时存下的规则读取，兼容没有清单的旧套餐。 */
export const rulesOf = (r: Partial<GroupCoverRules> | null | undefined): GroupCoverRules => {
  const lines = storedQuota(r?.lines);
  return {
    coverTicket: r?.coverTicket ?? true,
    includedItemIds: (r?.includedItemIds ?? []).map(Number),
    includedCategories: r?.includedCategories ?? [],
    selfPayItemIds: (r?.selfPayItemIds ?? []).map(Number),
    // 清单套餐抄来的（1206-10）：名字、单价是建预订时的
    ...(lines ? { lines: lines.map((l) => ({ kind: l.kind, refId: l.refId, tier: l.tier, name: l.name ?? '', qty: l.qty, unitCents: l.unitCents ?? 0 })) } : {}),
  };
};
