import { request, type APIRequestContext, type Page } from '@playwright/test';
import { DEMO_PASSWORD } from '../src/server/seed';

/**
 * R1.2 起默认「收款前必须先开班」：已登录的员工还没有当班班次时开一个（备用金 0），已经开班（409 SHIFT_OPEN）时跳过。
 * 只在会收款（充值、结账）的用例里调用；开班本身的页面流程原来在 r1-funds.spec.ts（旧版收银台的结账框里），8.3.23 随旧版删了。
 */
export async function ensureShift(page: Page) {
  const res = await page.request.post('/api/shifts', { data: { openingCash: 0 } });
  if (res.status() !== 200 && res.status() !== 409) throw new Error(`开班失败：${res.status()} ${await res.text()}`);
}

interface ShiftView {
  id: number;
  blind?: boolean;
  /** 已经提交过的实点（提交以后不能再改，交班要与它一致） */
  blindCount?: { countedCash: number; countedHkd: number | null } | null;
  /** 报过以后又有现金进出、作废了的实点：重新报的时候带上最后一个的编号 */
  blindVoided?: { id: number }[];
  summary: { cash: { expected: number }; hkd?: { expected: number } };
}

/** 店主账号读这个班次（有「查看历史营业日」，交班盲点不挡）：收银员没提交实点以前看不到应有现金 */
async function ownerView(shiftId: number): Promise<ShiftView> {
  const ctx = await request.newContext({ baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:8080' });
  try {
    const login = await ctx.post('/api/auth/login', { data: { username: 'linlan', password: DEMO_PASSWORD } });
    if (!login.ok()) throw new Error(`店主登录失败：${login.status()} ${await login.text()}`);
    const res = await ctx.get(`/api/shifts/${shiftId}`);
    if (!res.ok()) throw new Error(`读班次失败：${res.status()} ${await res.text()}`);
    return (await res.json()) as ShiftView;
  } finally {
    await ctx.dispose();
  }
}

/**
 * 用例收尾：按应有现金交掉一个班次（应有现金为负时实点按 0）。收银台改版 CX72 起交班盲点默认开：
 * 先提交实点、再交班，实点与提交的一致；当班的人看不到应有现金时由店主账号读出。返回交班的回复，调用的地方自己核对
 */
export async function closeShiftAtExpected(req: APIRequestContext, shift: ShiftView, note: string) {
  const s = shift.blind ? await ownerView(shift.id) : shift;
  const expected = s.summary.cash.expected;
  const done = s.blindCount ?? null;
  const countedCash = done ? Number(done.countedCash) : Math.max(0, expected);
  const countedHkd = s.summary.hkd ? (done?.countedHkd ?? Math.max(0, s.summary.hkd.expected)) : undefined;
  if (!done) {
    const recountOf = s.blindVoided?.at(-1)?.id;
    const counted = await req.post(`/api/shifts/${shift.id}/blind-count`, { data: { countedCash, ...(countedHkd === undefined ? {} : { countedHkd }), ...(recountOf ? { recountOf } : {}) } });
    if (!counted.ok()) throw new Error(`提交实点失败：${counted.status()} ${await counted.text()}`);
  }
  return req.post(`/api/shifts/${shift.id}/close`, { data: { countedCash, expectedCash: expected, ...(countedHkd === undefined ? {} : { countedHkd, expectedHkd: s.summary.hkd!.expected }), note } });
}
