// 会员钱包的对照测试（docs/VERIFICATION.md 第 8 节）：随机生成一串操作——充值、储值消费、余额不够的消费、撤销消费、
// 同一编号原样重提、同一编号换内容重提、中途换扣款规则——一边发给真的接口，一边在用例里用最笨的办法记一份账；
// 每一步两边的余额都得一样，最后流水、单据、余额三处对得上。
// 例子用例各管一个场景；这一份管的是「场景怎么组合都不出错」：先充后扣再撤、撤了再扣、重提夹在中间、规则改来改去。
// 种子固定（tests/property.ts），每次生成的序列一样；本机多试：FC_RUNS=200 npx vitest run tests/wallet-model.test.ts
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEDUCTION_RULES, type DeductionRule } from '../src/shared/deduction';
import { api, balanceOf, consumeBody, createMember, login, rechargeBody, setRule, setup, type TestContext } from './helpers';
import { fc, RUNS, SEED } from './property';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx.close());

const MEMBERS = 3;
type Op =
  | { kind: 'recharge'; member: number; paid: number; bonusShare: number }
  | { kind: 'consume'; member: number; share: number }
  | { kind: 'reverse'; member: number; pick: number; again: boolean }
  | { kind: 'replay'; pick: number; tamper: boolean }
  | { kind: 'rule'; rule: DeductionRule };

const member = fc.integer({ min: 0, max: MEMBERS - 1 });
const op: fc.Arbitrary<Op> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('recharge' as const), member, paid: fc.integer({ min: 1, max: 300_000 }), bonusShare: fc.integer({ min: 0, max: 30 }) }) },
  // share：扣现有余额的百分之几；超过 100 就是不够扣
  { weight: 5, arbitrary: fc.record({ kind: fc.constant('consume' as const), member, share: fc.integer({ min: 1, max: 130 }) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('reverse' as const), member, pick: fc.nat(), again: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('replay' as const), pick: fc.nat(), tamper: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('rule' as const), rule: fc.constantFrom<DeductionRule>(...DEDUCTION_RULES) }) },
);

/** 用例里记的那份账：最笨的办法，只有加减 */
interface Account {
  id: number;
  principal: number;
  bonus: number;
  consumptions: { id: number; principal: number; bonus: number; reversed: boolean }[];
}
/**
 * 用例自己拆本金 / 赠金，不调 splitDeduction：页面和服务端用的是同一个函数，照着它算就查不出它错。
 * 按比例：赠金部分是不超过「金额 × 赠金占比」的最大整数分（一分一分试太慢，折半找），零头算本金
 */
function naiveSplit(amount: number, acct: Account, rule: DeductionRule) {
  if (rule === 'principal_first') {
    const principal = Math.min(amount, acct.principal);
    return { principal, bonus: amount - principal };
  }
  if (rule === 'bonus_first') {
    const bonus = Math.min(amount, acct.bonus);
    return { principal: amount - bonus, bonus };
  }
  const total = BigInt(acct.principal + acct.bonus);
  let low = 0;
  let high = Math.min(amount, acct.bonus);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (BigInt(mid) * total <= BigInt(amount) * BigInt(acct.bonus)) low = mid;
    else high = mid - 1;
  }
  return { principal: amount - low, bonus: low };
}

/** 发过并成功的写请求：留着原样重提 */
interface Sent {
  url: string;
  body: Record<string, unknown>;
  /** 同一个编号、金额多一分：换了内容的重提 */
  tampered: Record<string, unknown>;
  docNo: string;
}

/** 这一轮走到了哪些情形：收尾时核对每一种都走到过（用例没走到的分支等于没测） */
const seen = { recharge: 0, consume: 0, insufficient: 0, reverse: 0, reverseAgain: 0, replay: 0, tampered: 0, rule: 0 };

async function runSequence(ops: Op[], round: number) {
  // 每一轮重新登录：限流按会话算（每个会话每分钟 600 次，src/server/lib/protect.ts），一个会话跑到底，轮数一多就被限住
  const me: TestContext = { ...ctx, owner: await login(ctx.app, 'owner') };
  const accounts: Account[] = [];
  for (let i = 0; i < MEMBERS; i++) {
    const m = await createMember(me, `对照会员${round}-${i}`);
    accounts.push({ id: m.id, principal: 0, bonus: 0, consumptions: [] });
  }
  let rule: DeductionRule = 'principal_first';
  await setRule(me, rule);
  const sent: Sent[] = [];
  const same = async (acct: Account, step: string) => expect(await balanceOf(me, acct.id), step).toEqual({ principal: acct.principal, bonus: acct.bonus });

  for (const [n, o] of ops.entries()) {
    const step = `第 ${round} 轮第 ${n + 1} 步 ${JSON.stringify(o)}`;
    if (o.kind === 'rule') {
      rule = o.rule;
      await setRule(me, rule);
      seen.rule += 1;
      continue;
    }
    if (o.kind === 'replay') {
      if (!sent.length) continue;
      const prev = sent[o.pick % sent.length]!;
      // 原样重提：返回原来那张单，不再入账；同一个编号换了金额：明确拒绝，也不入账
      const body = o.tamper ? { ...prev.body, ...prev.tampered } : prev.body;
      const res = await api(me.app, me.owner, 'POST', prev.url, body);
      if (o.tamper) {
        expect(res.status, `${step} ${JSON.stringify(res.body)}`).toBe(409);
        expect(res.body.error.code, step).toBe('IDEMPOTENCY_CONFLICT');
        seen.tampered += 1;
      } else {
        expect(res.status, step).toBe(200);
        expect(res.body.replayed, step).toBe(true);
        expect((res.body.recharge ?? res.body.consumption).docNo, step).toBe(prev.docNo);
        seen.replay += 1;
      }
      for (const a of accounts) await same(a, step);
      continue;
    }
    const acct = accounts[o.member]!;
    if (o.kind === 'recharge') {
      const bonus = Math.floor((o.paid * o.bonusShare) / 100);
      const body = rechargeBody(acct.id, o.paid, bonus);
      const res = await api(me.app, me.owner, 'POST', '/api/recharges', body);
      expect(res.status, `${step} ${JSON.stringify(res.body)}`).toBe(200);
      acct.principal += o.paid;
      acct.bonus += bonus;
      seen.recharge += 1;
      expect(res.body.balanceAfter, step).toEqual({ principal: acct.principal, bonus: acct.bonus });
      sent.push({ url: '/api/recharges', body, tampered: { paidAmount: o.paid + 1 }, docNo: res.body.recharge.docNo });
    } else if (o.kind === 'consume') {
      const available = acct.principal + acct.bonus;
      const amount = Math.max(1, Math.floor((available * o.share) / 100));
      // 不够扣的那笔随便报一个构成：服务端先看够不够
      const split = amount > available ? { principal: amount, bonus: 0 } : naiveSplit(amount, acct, rule);
      const body = consumeBody(acct.id, amount, { expectedSplit: split });
      const res = await api(me.app, me.owner, 'POST', '/api/consumptions', body);
      if (amount > available) {
        // 不够扣：整笔拒绝，一分不动
        expect(res.status, step).toBe(422);
        expect(res.body.error.code, step).toBe('INSUFFICIENT_BALANCE');
        seen.insufficient += 1;
      } else {
        expect(res.status, `${step} ${JSON.stringify(res.body)}`).toBe(200);
        expect(res.body.consumption, step).toMatchObject({ deductionRule: rule, principalAmount: split.principal, bonusAmount: split.bonus });
        acct.principal -= split.principal;
        acct.bonus -= split.bonus;
        seen.consume += 1;
        acct.consumptions.push({ id: res.body.consumption.id, principal: split.principal, bonus: split.bonus, reversed: false });
        sent.push({ url: '/api/consumptions', body, tampered: { customLines: [{ name: '测试消费', amount: amount + 1 }], expectedTotal: amount + 1 }, docNo: res.body.consumption.docNo });
      }
    } else {
      if (!acct.consumptions.length) continue;
      // again：专挑撤过的再撤一次（随机挑很少挑中）
      const reversedOnes = acct.consumptions.filter((x) => x.reversed);
      const pool = o.again && reversedOnes.length ? reversedOnes : acct.consumptions;
      const c = pool[o.pick % pool.length]!;
      const res = await api(me.app, me.owner, 'POST', `/api/consumptions/${c.id}/reverse`, { idempotencyKey: randomUUID(), reason: '对照测试撤销' });
      if (c.reversed) {
        // 撤过的不能再撤：不会恢复第二次
        expect(res.status, step).toBe(409);
        expect(res.body.error.code, step).toBe('ALREADY_REVERSED');
        seen.reverseAgain += 1;
      } else {
        expect(res.status, `${step} ${JSON.stringify(res.body)}`).toBe(200);
        // 按原单当时的本金 / 赠金构成恢复，不看现在的规则
        expect(res.body.reversal, step).toMatchObject({ principalAmount: c.principal, bonusAmount: c.bonus });
        acct.principal += c.principal;
        acct.bonus += c.bonus;
        c.reversed = true;
        seen.reverse += 1;
      }
    }
    await same(acct, step);
  }

  // 收尾：每位会员的流水从头加到尾 = 余额，流水上记的「之后余额」一条接一条对得上，没有哪一刻是负的
  for (const acct of accounts) {
    await same(acct, `第 ${round} 轮收尾`);
    const rows = await ctx.sql<{ principalDelta: string; bonusDelta: string; principalAfter: string; bonusAfter: string }[]>`
      SELECT principal_delta, bonus_delta, principal_after, bonus_after FROM ledger_entries WHERE member_id = ${acct.id} ORDER BY id`;
    let p = 0;
    let b = 0;
    for (const r of rows) {
      p += Number(r.principalDelta);
      b += Number(r.bonusDelta);
      expect({ p, b }).toEqual({ p: Number(r.principalAfter), b: Number(r.bonusAfter) });
      expect(p >= 0 && b >= 0).toBe(true);
    }
    expect({ p, b }).toEqual({ p: acct.principal, b: acct.bonus });
    // 单据数：成功的消费一张一条流水，撤销的另有一条；重提、被拒绝的都没有多出流水
    const reversed = acct.consumptions.filter((c) => c.reversed).length;
    const [count] = await ctx.sql<{ consume: number; reversal: number }[]>`
      SELECT count(*) FILTER (WHERE entry_type = 'consume')::int AS consume, count(*) FILTER (WHERE entry_type = 'reversal')::int AS reversal
      FROM ledger_entries WHERE member_id = ${acct.id}`;
    expect(count).toEqual({ consume: acct.consumptions.length, reversal: reversed });
  }
}

describe('会员钱包：随机操作序列，接口与笨办法记的账每一步都一样', () => {
  // 每条序列最多 25 步，默认 12 条（约 300 次接口调用）；FC_RUNS 给了就照它
  const rounds = process.env.FC_RUNS ? RUNS : 12;
  it(`${rounds} 条随机序列（种子 ${SEED}）`, async () => {
    let round = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 5, maxLength: 25 }), async (ops) => {
        round += 1;
        await runSequence(ops, round);
      }),
      { seed: SEED, numRuns: rounds, endOnFailure: true },
    );
    // 固定种子下每种情形都走到过；换了生成办法、走不到某一种了，这里会红
    if (!process.env.FC_SEED && !process.env.FC_RUNS) for (const [kind, times] of Object.entries(seen)) expect(times, `没走到的情形：${kind}`).toBeGreaterThan(0);
    console.info(`钱包对照：${JSON.stringify(seen)}`);
  }, 120_000);
});
