// 会员权益集成用例共用的几步：按编号取权益、照样改几项、上下架，看会员等级、按规则赠送充值。都走接口。

import { expect } from 'vitest';
import type { Benefit, BenefitCatalog } from '../src/shared/benefits';
import { rechargeOutcome, type MemberGradeInfo, type MembershipRules } from '../src/shared/membership';
import { api, rechargeBody, type TestContext } from './helpers';

/** ctx 在 beforeAll 里才建好，所以给取它的函数 */
export function benefitKit(ctx: () => TestContext) {
  const catalog = async () => (await api(ctx().app, ctx().owner, 'GET', '/api/benefits')).body as BenefitCatalog;
  const byCode = async (code: string) => (await catalog()).items.find((b) => b.code === code)!;
  /** 改一项权益的几格，别的照旧 */
  const edit = async (code: string, patch: Partial<Benefit>) => {
    const { id, version, name, category, startGrade, startTier, period, quantity, tierQuantities, templateId, events, festivalDates, discountTarget, weekdays, monthDays, content, conditions } =
      await byCode(code);
    const kept = { name, category, startGrade, startTier, period, quantity, tierQuantities, templateId, events, festivalDates, discountTarget, weekdays, monthDays, content, conditions };
    const r = await api(ctx().app, ctx().owner, 'PUT', `/api/benefits/${id}`, { expectedVersion: version, ...kept, ...patch });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body as Benefit;
  };
  const setStatus = async (code: string, status: 'published' | 'paused') => {
    const b = await byCode(code);
    return api(ctx().app, ctx().owner, 'POST', `/api/benefits/${b.id}/status`, { expectedVersion: b.version, status });
  };
  const rules = async () => (await api(ctx().app, ctx().clerk, 'GET', '/api/membership/rules')).body as MembershipRules;
  const gradeOf = async (memberId: number) => (await api(ctx().app, ctx().owner, 'GET', `/api/members/${memberId}/grade`)).body as MemberGradeInfo;
  /** 充值，赠送照会员规则自动算的那个数交 */
  const recharge = async (memberId: number, paid: number) => {
    const info = await gradeOf(memberId);
    const bonus = rechargeOutcome(await rules(), info.state.grade, info.rollingRechargeCents, paid).bonusCents;
    const r = await api(ctx().app, ctx().clerk, 'POST', '/api/recharges', rechargeBody(memberId, paid, bonus, { bonusMode: 'auto' }));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  return { catalog, byCode, edit, setStatus, rules, gradeOf, recharge };
}
