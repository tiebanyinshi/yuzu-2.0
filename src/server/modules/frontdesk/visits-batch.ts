// 收银台批量取手牌详情（8.3.26，I22 中栏连续账单、I14 / I15 会员条）：只读。
// 每张照单张详情（getVisit），另带会员此刻能用的储值（口径同结账：扣掉已到期没作废的赠金，加回这张手牌押着的储值押金）。

import type { MemberAvailable, VisitBatchItem } from '@shared/frontdesk';
import type { Db } from '../../db';
import type { Deps } from '../../lib/context';
import { loadSettings } from '../settings';
import { spendQuotaOf } from '../spend-quota';
import { spendRuleOf, type SpendRule } from '@shared/spend-quota';
import { businessDate } from './common';
import { depositsOf } from './tag-deposit-read';
import { getVisit } from './visits';

/** 这几位会员已经到期、还没被每分钟的扫描作废的赠金（结账记账前会先作废，页面上不能当可用） */
async function expiredBonusOf(db: Db, memberIds: readonly number[], at: Date): Promise<Map<number, number>> {
  if (memberIds.length === 0) return new Map();
  const rows = await db<{ memberId: number; amount: number }[]>`
    SELECT member_id, coalesce(sum(remaining), 0)::bigint AS amount FROM bonus_lots
    WHERE member_id IN ${db([...memberIds])} AND remaining > 0 AND expires_at <= ${at} GROUP BY member_id`;
  return new Map(rows.map((r) => [Number(r.memberId), Number(r.amount)]));
}

/** 某张手牌上的会员此刻能用多少储值（没有会员为 null） */
async function memberAvailableOf(db: Db, visit: Pick<VisitBatchItem, 'id' | 'member'>, at: Date, rule: SpendRule, date: string): Promise<MemberAvailable | null> {
  const m = visit.member;
  if (!m) return null;
  const expired = (await expiredBonusOf(db, [m.id], at)).get(m.id) ?? 0;
  const held = (await depositsOf(db, [visit.id], true)).filter((d) => d.memberId === m.id && d.split && !d.carried); // 转记的（CX103）最后转到结账单，不退回卡里
  const reversing = (
    await db<{ consumptionId: number }[]>`
      SELECT consumption_id FROM tag_deposits WHERE visit_id = ${visit.id} AND status = 'held' AND consumption_id IS NOT NULL AND NOT carried`
  ).map((r) => Number(r.consumptionId));
  const principal = Number(m.principalBalance) + held.reduce((s, d) => s + d.split!.principal, 0);
  const bonus = Math.max(0, Number(m.bonusBalance) - expired) + held.reduce((s, d) => s + d.split!.bonus, 0);
  const spendQuota = await spendQuotaOf(db, m.id, date, rule, reversing);
  const total = principal + bonus;
  // AW19：外出再收预付时押着的储值不退，额度按没退回来的算（没押着的就是同一个数）
  const quotaHeld = reversing.length ? await spendQuotaOf(db, m.id, date, rule) : spendQuota;
  return { principal, bonus, total, spendQuota, quotaHeld, cap: Math.max(0, Math.min(total, spendQuota ? spendQuota.remaining : total)) };
}

/** 按入参顺序返回（已去重）；某一张不存在照单张详情报「来访记录不存在」 */
export async function getVisitsBatch(db: Db, deps: Deps, ids: readonly number[], includeHistory: boolean): Promise<VisitBatchItem[]> {
  const at = new Date();
  const date = await businessDate(db, deps, at);
  const rule = spendRuleOf(await loadSettings(db));
  const out: VisitBatchItem[] = [];
  for (const id of new Set(ids)) {
    const v = await getVisit(db, id, deps.config.timezone);
    out.push({ ...v, history: includeHistory ? v.history : [], memberAvailable: await memberAvailableOf(db, v, at, rule, date) });
  }
  return out;
}
