// 没有权限时页面怎么说（试营业前排查，2026-12-31）：
//   · 发卡台客人卡「超时加收」：前台员工没有 auth.checkinRisk，原来填完金额、原因才被拒，拒绝的话叫人「当场授权」，页面上没有地方授权；
//     现在那一项就写清找谁、选了不再往下问；服务端拒绝的说法和页面同一句。
import { readFileSync } from 'node:fs';
import { expect, vi } from 'vitest';
import { test } from './steps';
import type { VisitDetail } from '../src/shared/frontdesk';
import { guestCardActs, SURCHARGE_WHO } from '../src/client/features/frontline/IssueDeskGuests';

type Ctx = Parameters<typeof guestCardActs>[0];
type Question = Parameters<Ctx['kit']['askFor']>[0];

const visit = { id: 7, checkedInAt: '2026-12-31T02:00:00Z', tag: { id: 1, code: 'A8001' }, bill: { amountCents: 49900 }, group: null, member: null, awayLock: null } as unknown as VisitDetail;

/** 客人卡「异常处置」走一遍：依次回答各句，返回问过的每一句、弹过的提示、交过的单子 */
async function incidentWith(canSurcharge: boolean, answers: (string | null)[]) {
  const asked: Question[] = [];
  const toasts: { title: string; body?: string }[] = [];
  const submit = vi.fn(async (make: (key: string) => { body: Record<string, unknown> }) => {
    submitted.push(make('k1').body);
    return visit;
  });
  const submitted: Record<string, unknown>[] = [];
  const acts = guestCardActs({
    kit: { askFor: async (q: Question) => (asked.push(q), answers.shift() ?? null) },
    toast: (t: { title: string; body?: string }) => void toasts.push(t),
    incidentOp: { submit },
    after: () => undefined,
    fail: () => undefined,
    now: Date.parse('2026-12-31T04:00:00Z'),
    tags: [],
    cats: [],
    swapReasons: [],
    canSurcharge,
  } as unknown as Ctx);
  acts.find((a) => a.name === '异常处置')!.run(visit);
  await vi.waitFor(() => expect(toasts.length + submitted.length).toBeGreaterThan(0));
  return { asked, toasts, submitted };
}

test('客人卡「超时加收」：没有权限的先说清找谁，不让填完才被拒；有权限的照旧', async ({ step }) => {
  await step('前台员工：那一项写着要谁来做，选了不问金额、不提交，告诉他可以先上报', async () => {
    const r = await incidentWith(false, ['surcharge', '50 超时 2 小时']);
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]!.options!.find((o) => o.value === 'surcharge')!.sub).toBe(SURCHARGE_WHO);
    expect(r.submitted).toEqual([]);
    expect(r.toasts[0]).toMatchObject({ title: `超时加收${SURCHARGE_WHO}` });
    expect(r.toasts[0]!.body).toContain('上报');
  });
  await step('前厅部负责人：照旧一行写金额和原因，挂到这张牌上', async () => {
    const r = await incidentWith(true, ['surcharge', '50 超时 2 小时']);
    expect(r.asked[0]!.options!.find((o) => o.value === 'surcharge')!.sub).toBe('挂一笔到这张牌上，结账时一起收');
    expect(r.submitted).toEqual([{ clientKey: 'k1', kind: 'surcharge', amount: 5000, note: '超时 2 小时', grantId: null }]);
  });
  await step('服务端拒绝时的说法与页面同一句，不叫人「当场授权」', () => {
    const src = readFileSync(new URL('../src/server/modules/frontdesk/incidents.ts', import.meta.url), 'utf8');
    expect(src).toContain(`'SURCHARGE_AUTH_REQUIRED', '超时加收${SURCHARGE_WHO}'`);
  });
});
