// 钟单取消、退钟、转走、换给别人以后，技师排回哪里（docs/PENDING_DECISIONS.md「退钟、取消派钟」「休息、离岗回牌」，JF3、TK9）。
// 拦的是：派钟以后又往后排过的（拒钟排到队尾、接单超时倒牌、回牌、又派了一钟、做完一钟），钟单一取消就全抹掉、排回第一；
// 手上两个钟都取消、一钟没做的，只因先取消了前一个就掉到队尾。没有别的变动的照旧回派钟前的位置。
// 合成数据：三位同工种技师 01、02、03，01 关联了手机端。排位一律走接口摆，不直接改库。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ClockroomBoard, ClockroomRules } from '../src/shared/clockroom';
import { changeState, voidSession } from '../src/server/modules/clockroom';
import { sweepMobileDispatchTimeouts } from '../src/server/modules/clockroom-mobile-timeout';
import { postCharges } from '../src/server/modules/frontdesk/bills';
import { checkin } from '../src/server/modules/frontdesk/visits';
import { createStaff } from '../src/server/modules/staff';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { addItem, addTechnician, checkinTag, seqTag } from './desk-kit';
import { api, PASSWORD, setup, type TestContext } from './helpers';
import { allowAllRoomMatrix, importSpaces } from './room-kit';

let ctx: TestContext;
let item = 0;
let otherItem = 0;
let tagNo = 0;
const spaceId: Record<string, number> = {};
const tech: Record<string, number> = {};
const NOS = ['01', '02', '03'] as const;
const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', ...[1, 2].map((n) => `L3,S,S40${n},SPA,2,合成SPA${n}号,,合成 S40${n},`)].join('\r\n');

const board = async () => (await api<ClockroomBoard>(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body;
/** 在岗的按排位念出来 */
const queue = async () =>
  (await board()).technicians
    .filter((t) => t.state === 'on')
    .sort((a, b) => a.position! - b.position!)
    .map((t) => t.techNo)
    .join(' ');
/** 01 与 03 谁在前（02 接了手，不看他） */
const firstOf0103 = async () => (await queue()).split(' ').find((no) => no !== '02');
const post = async <T = unknown>(url: string, body: object, cookie = ctx.clerk) => {
  const r = await api<T>(ctx.app, cookie, 'POST', url, body);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const state = (no: string, action: string, reason?: string) => post(`/api/clockroom/technicians/${tech[no]}/state`, { action, ...(reason ? { reason } : {}) });
const moveBefore = (no: string, before: string) => post(`/api/clockroom/technicians/${tech[no]}/move-before`, { clientKey: randomUUID(), beforeId: tech[before], reason: '钟房调整' });
const cancel = (id: number, reason = '客人不做了') => post(`/api/clockroom/sessions/${id}/void`, { reason }, ctx.owner);
const act = (id: number, what: 'start' | 'finish') => post(`/api/clockroom/sessions/${id}/${what}`, {});

async function dispatch(no: string, callType: 'rotation' | 'designated', o: { startNow?: boolean; room?: string } = {}) {
  const visitId = (await checkinTag(ctx, seqTag('Q', ++tagNo), { zone: 'female' })).id;
  const b = await post<ClockroomBoard>('/api/clockroom/dispatch', {
    clientKey: randomUUID(),
    visitId,
    itemId: item,
    quantity: 1,
    technicianId: tech[no],
    callType,
    startNow: !!o.startNow,
    expectedTotal: 20000,
    ...(o.room ? { spaceId: spaceId[o.room] } : {}),
  });
  return Number(b.sessions.find((x) => Number(x.visitId) === visitId)!.id);
}

/** 01 满时限没在手机端接单：系统倒牌 */
async function acceptTimeout(sessionId: number) {
  const [s] = await ctx.sql<{ deadline: Date }[]>`SELECT mobile_accept_deadline AS deadline FROM technician_sessions WHERE id = ${sessionId}`;
  expect(await sweepMobileDispatchTimeouts({ sql: ctx.sql, config: ctx.config }, new Date(new Date(s!.deadline).getTime() + 5000))).toMatchObject({ expired: 1 });
  expect(await queue()).toBe('02 03 01');
}

async function withRules(patch: Partial<ClockroomRules>, run: () => Promise<void>) {
  const put = async (body: object) => {
    const r = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-rules', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  await put(patch);
  try {
    await run();
  } finally {
    await put({ afterRotation: 'dispatch', afterDesignated: 'rotation', rejectKeepsPlace: true });
  }
}

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  await post('/api/frontdesk/tags/batch', { prefix: 'Q', from: 1, to: 80, width: 3, zone: 'female' }, ctx.owner);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  const spa = { category: 'SPA身体', durationMinutes: 60, technicianRequired: true, price: 20000 };
  item = await addItem(ctx, { name: '合成SPA六十', ...spa });
  otherItem = await addItem(ctx, { name: '合成SPA另一种', ...spa });
  for (const no of NOS) tech[no] = await addTechnician(ctx, { techNo: no, name: `合成${no}`, gender: 'female', grade: 'professional', kind: 'SPA' });
  const staffId = await createStaff(ctx.sql, { username: 'undoqueuea', displayName: '合成技师甲', role: 'clerk', position: 'wellness.staff', password: PASSWORD, mustChangePassword: false });
  expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/tech-mobile/links/${tech['01']}`, { staffId })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/tech-mobile/settings', { dispatchAcceptEnabled: true })).status).toBe(200);
  await allowAllRoomMatrix(ctx);
}, 90_000);
afterAll(async () => ctx?.close());

beforeEach(async () => {
  // 手上的钟收掉、三位下牌，再按 01、02、03 的先后上牌
  for (const s of (await board()).sessions) if (s.status === 'waiting' || s.status === 'serving') await cancel(s.id, '用例清理');
  for (const t of (await board()).technicians) if (t.state !== 'off') await state(t.techNo, 'sign_out');
  for (const no of NOS) await state(no, 'sign_in');
  expect(await queue()).toBe('01 02 03');
});

describe('派钟以后又往后排过的：钟单取消，排位照现在的', () => {
  it('拒钟：钟房先排到队尾、再取消派钟，仍在队尾（两步换个先后结果一样）', async () => {
    const a = await dispatch('01', 'rotation');
    await state('01', 'to_end', '叫钟不到、拒钟');
    await cancel(a, '01 号拒钟');
    expect(await queue()).toBe('02 03 01');
  });

  it('前台作废那条明细（不走钟房取消）也一样', async () => {
    const a = await dispatch('01', 'rotation');
    await state('01', 'to_end', '叫钟不到、拒钟');
    const visitId = (await board()).sessions.find((s) => Number(s.id) === a)!.visitId;
    const line = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}`)).body.lines[0];
    await post(`/api/frontdesk/lines/${line.id}/void`, { reason: '挂错了' });
    expect(await queue()).toBe('02 03 01');
  });

  it('接单超时系统倒牌（JF3）以后：取消派钟、转给 02，01 都仍在 03 后面', async () => {
    const a = await dispatch('01', 'designated', { room: 'S401' });
    await acceptTimeout(a);
    await cancel(a, '01 号不接钟');
    expect(await queue()).toBe('02 03 01');
    await moveBefore('01', '02');
    const b = await dispatch('01', 'designated', { room: 'S402' });
    await acceptTimeout(b);
    await post(`/api/clockroom/sessions/${b}/transfer`, { clientKey: randomUUID(), technicianId: tech['02'], callType: 'designated', reason: '01 号不接钟' });
    expect(await firstOf0103()).toBe('03');
  });

  it('排到队尾以后把这一单换项目换给 02，01 仍在 03 后面', async () => {
    const a = await dispatch('01', 'rotation', { startNow: true });
    await state('01', 'to_end', '客人投诉');
    await post(`/api/clockroom/sessions/${a}/change`, {
      clientKey: randomUUID(),
      itemId: otherItem,
      quantity: 1,
      technicianId: tech['02'],
      callType: 'rotation',
      reason: '客人要换',
      expectedTotal: 20000,
    });
    expect(await firstOf0103()).toBe('03');
  });

  it('暂离时被点钟、回牌排到队尾，客人取消，仍在队尾', async () => {
    await state('01', 'rest');
    const a = await dispatch('01', 'designated');
    await state('01', 'back');
    await cancel(a);
    expect(await queue()).toBe('02 03 01');
  });

  it('手上一个轮钟又排了一个点钟：前一个退掉、后一个做完，做了一钟的在队尾（TK9）', async () => {
    const a = await dispatch('01', 'rotation', { startNow: true });
    const b = await dispatch('01', 'designated');
    await cancel(a, '客人要换技师');
    await act(b, 'start');
    await act(b, 'finish');
    expect(await queue()).toBe('02 03 01');
  });

  it.each([
    ['点钟下钟后排尾', { afterDesignated: 'finish' }, 'designated'],
    ['轮钟下钟后排尾', { afterRotation: 'finish' }, 'rotation'],
  ] as const)('%s：第一个做完排到队尾，第二个取消，仍在队尾', async (_name, rules, first) => {
    await withRules(rules, async () => {
      const a = await dispatch('01', first, { startNow: true });
      const b = await dispatch('01', 'designated');
      await act(a, 'finish');
      expect(await queue()).toBe('02 03 01');
      await cancel(b);
      expect(await queue()).toBe('02 03 01');
    });
  });

  it('「点钟期间轮到就排到队尾」时钟房另外把他排到队尾的：不是这个点钟带来的，点钟退了仍在队尾', async () => {
    await withRules({ afterDesignated: 'passed' }, async () => {
      const a = await dispatch('01', 'designated', { startNow: true });
      await dispatch('02', 'rotation');
      await state('01', 'to_end', '客人投诉');
      await cancel(a, '客人要换技师');
      expect(await firstOf0103()).toBe('03');
    });
  });

  it('昨天派的钟今天才退：照今天上牌的先后排', async () => {
    const deps = { sql: ctx.sql, config: ctx.config };
    const actor = { id: ctx.ownerId, username: 'owner', displayName: '测试店主', role: 'owner' as const, duties: [], mustChangePassword: false };
    const yesterday = new Date(Date.now() - 24 * 3600_000);
    for (const no of NOS) await state(no, 'sign_out');
    await changeState(deps, tech['01']!, { action: 'sign_in' }, { actor, at: yesterday });
    const c = await checkin(deps, { clientKey: randomUUID(), guests: [{ tagCode: seqTag('Q', ++tagNo), zone: 'female' }] }, { actor, at: yesterday });
    const visitId = c.visits[0]!.id;
    await postCharges(
      deps,
      visitId,
      { clientKey: randomUUID(), lines: [{ itemId: item, quantity: 1, technicianId: tech['01']!, callType: 'designated' }], expectedTotal: 20000 },
      { actor, at: new Date(yesterday.getTime() + 1000) },
      { session: { dispatch: { startNow: true } } },
    );
    const [s] = await ctx.sql<{ id: number }[]>`SELECT id FROM technician_sessions WHERE visit_id = ${visitId}`;
    for (const no of ['02', '03', '01']) await state(no, 'sign_in');
    expect(await queue()).toBe('02 03 01');
    await voidSession(deps, Number(s!.id), { reason: '昨天忘了退' }, { actor });
    expect(await queue()).toBe('02 03 01');
  });
});

describe('手上两个钟都取消、一钟没做：不论先取消哪一个都回原位', () => {
  it.each(['先前后后', '先后后前'])('默认规则，%s', async (which) => {
    const ids = [await dispatch('01', 'rotation'), await dispatch('01', 'designated')];
    if (which === '先后后前') ids.reverse();
    for (const id of ids) await cancel(id);
    expect(await queue()).toBe('01 02 03');
  });

  it('点钟不动牌（keep）：先取消前一个，再取消后一个', async () => {
    await withRules({ afterDesignated: 'keep' }, async () => {
      const a = await dispatch('01', 'rotation');
      const b = await dispatch('01', 'designated');
      await cancel(a);
      expect(await queue()).toBe('01 02 03');
      await cancel(b);
      expect(await queue()).toBe('01 02 03');
    });
  });

  it('两钟之间被排到队尾过的，都取消了也仍在队尾', async () => {
    const a = await dispatch('01', 'rotation');
    await state('01', 'to_end', '叫钟不到、拒钟');
    const b = await dispatch('01', 'designated');
    await cancel(a);
    await cancel(b);
    expect(await queue()).toBe('02 03 01');
  });
});

describe('没有别的变动的：照旧回派钟前的位置', () => {
  it('派了就取消回第一；中间派了别人、别人被调位顺带挪了 1 毫秒的，也回第一', async () => {
    const a = await dispatch('01', 'rotation');
    expect(await queue()).toBe('02 03 01');
    await cancel(a);
    expect(await queue()).toBe('01 02 03');
    const b = await dispatch('01', 'rotation');
    await dispatch('02', 'rotation');
    await moveBefore('03', '02');
    await cancel(b);
    expect((await queue()).split(' ')[0]).toBe('01');
  });

  it('「点钟期间轮到就排到队尾」：因为占着这个点钟才被排尾的，点钟退了照旧回原位', async () => {
    await withRules({ afterDesignated: 'passed' }, async () => {
      const a = await dispatch('01', 'designated', { startNow: true });
      await dispatch('02', 'rotation');
      expect(await queue()).toBe('03 02 01');
      await cancel(a, '客人要换技师');
      expect((await queue()).split(' ')[0]).toBe('01');
    });
  });

  it('后台关了「被退钟回原位」：取消以后留在队尾', async () => {
    await withRules({ rejectKeepsPlace: false }, async () => {
      await cancel(await dispatch('01', 'rotation'));
      expect(await queue()).toBe('02 03 01');
    });
  });

  it('连续被退 3 次照旧排到队尾', async () => {
    // 先做完一钟把连续被退的次数清零
    const done = await dispatch('01', 'rotation', { startNow: true });
    await act(done, 'finish');
    await moveBefore('01', '02');
    for (let i = 1; i <= 3; i++) {
      await cancel(await dispatch('01', 'rotation', { startNow: true }), '客人要换技师');
      expect(await queue()).toBe(i < 3 ? '01 02 03' : '02 03 01');
    }
  });
});
