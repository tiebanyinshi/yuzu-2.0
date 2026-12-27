// OA-08 浏览器验收：后台「考勤设置 → 考勤结果」重新结算一条已经结束的排班（没打卡 → 旷工），员工「办公 → 我的考勤」看得到（docs/OA.md 第 11 节）。
// 依赖演示数据（仅独立演示库），账号：店主 linlan，密码 yuzu2026。每次新开一个店员账号、一个考勤组，建一个已经结束的短班次
// 短班打卡窗口为 0。门店凌晨用前一日的已结束班次，收尾停用考勤组。
import { randomUUID } from 'node:crypto';
import { endedShift, fixtureDatabase, openAttendance, placeEndedShift } from './oa-ended-shift';
import { expect, test } from '@playwright/test';
import { passPortal } from './portal';

test.describe('OA-08 考勤结算', () => {
  test('门店零点、跨年、闰月及当日临界时刻都选到已结束的短班', () => {
    for (const [today, minute, targetDay, startMinute] of [
      ['2027-01-01', 0, '2026-12-31', 1380],
      ['2028-03-01', 30, '2028-02-29', 1380],
      ['2026-12-01', 1, '2026-11-30', 1380],
      ['2026-12-01', 31, '2026-12-01', 1],
      ['2026-12-31', 1437, '2026-12-31', 1407],
      ['2026-12-31', 1438, '2026-12-31', 1408],
      ['2026-12-31', 1439, '2026-12-31', 1409],
    ] as const) {
      const shift = endedShift({ today, now: 30000 * 1440 + minute });
      const publishDay = minute >= 1438 ? '2027-01-01' : today;
      expect(shift).toEqual({ publishDay, targetDay, startMinute, endMinute: startMinute + 10 });
      expect(shift.startMinute).toBeGreaterThanOrEqual(0);
      expect(shift.endMinute).toBeLessThan(shift.targetDay === today ? minute : 1440);
    }
  });

  test('历史排班夹具只接受本机的一次性验收库', () => {
    const local = 'http://127.0.0.1:8080';
    const db = 'postgres://127.0.0.1:5432/';
    for (const name of ['yuzu_verify_run_123_456', 'yuzu_e2e', 'yuzu_e2e_l2']) expect(fixtureDatabase(db + name, local)).toBe(true);
    for (const name of ['yuzu_verify_tpl_123_456', 'yuzu_verify_run_', 'yuzu_e2e_live', 'yuzu_e2e?host=remote', 'postgres', '']) expect(fixtureDatabase(db + name, local)).toBe(false);
    expect(fixtureDatabase('postgres://remote/yuzu_e2e', local)).toBe(false);
    expect(fixtureDatabase(db + 'yuzu_e2e', 'https://remote')).toBe(false);
    expect(fixtureDatabase('', local)).toBe(false);
  });

  test('已经结束的一班没打卡：重新结算后是旷工；员工在「我的考勤」里看到', async ({ page, browser }) => {
    await page.goto('/login');
    await page.fill('#username', 'linlan');
    await page.fill('#password', 'yuzu2026');
    await page.getByRole('button', { name: '登录' }).click();
    await passPortal(page);
    await page.waitForURL((u) => !u.pathname.startsWith('/login'));
    const today = (await (await page.request.get('/api/oa/attendance/today')).json()) as { now: number; today: string };
    const shift = endedShift(today);
    const { publishDay, targetDay, startMinute, endMinute } = shift;

    const stamp = Date.now().toString(36).slice(-5);
    const me = (await (await page.request.get('/api/auth/me')).json()) as { store: { id: number } };
    const username = `ad${stamp}`;
    const name = `考勤员${stamp}`;
    const hired = await page.request.post('/api/staff', { data: { username, displayName: name, position: 'front.staff', password: 'yuzu2026' } });
    expect(hired.status(), await hired.text()).toBe(201);
    const empId = ((await hired.json()) as { id: number }).id;
    const make = async (path: string, data: object) => {
      const r = await page.request.post(`/api/oa/attendance/${path}`, { data: { clientKey: randomUUID(), storeId: me.store.id, ...data } });
      expect(r.status(), await r.text()).toBe(201);
      return (await r.json()) as { shifts: { id: number; name: string }[]; groups: { id: number; name: string; version: number }[] };
    };
    const zero = { inAdvanceMinutes: 0, lateGraceMinutes: 0, inAfterMinutes: 0, outBeforeMinutes: 0, outDelayMinutes: 0 };
    let s = await make('shifts', { name: `短${stamp}`, startMinute, endMinute, ...zero });
    const shiftId = s.shifts.find((x) => x.name === `短${stamp}`)!.id;
    s = await make('groups', { name: `结算${stamp}`, gpsRequired: false, memberIds: [empId] });
    const group = s.groups.find((g) => g.name === `结算${stamp}`)!;
    const sch = await page.request.post('/api/oa/attendance/schedule', {
      data: {
        clientKey: randomUUID(),
        storeId: me.store.id,
        groupId: group.id,
        cells: [{ staffId: empId, date: publishDay, shiftIds: [shiftId], consecutive: false, expected: { shiftIds: [], consecutive: false } }],
      },
    });
    expect(sch.status(), await sch.text()).toBe(200);
    const publishKey = randomUUID();
    const pub = await page.request.post('/api/oa/attendance/schedule/publish', {
      data: { clientKey: publishKey, storeId: me.store.id, groupId: group.id, from: publishDay, to: publishDay },
    });
    expect(pub.status(), await pub.text()).toBe(200);

    await placeEndedShift(shift, { storeId: me.store.id, staffId: empId, publishKey, shiftId });

    // 后台：考勤结果 → 选班次日 → 重新结算
    await page.goto('/admin/attendance/results');
    await page.getByTestId('att-results-date').fill(targetDay);
    await page.getByTestId('att-results-settle').click();
    await expect(page.getByTestId(`att-result-${empId}`)).toContainText('旷工');

    // 员工：办公 → 我的考勤
    const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const emp = await ctx.newPage();
    expect((await emp.request.post('/api/auth/login', { data: { username, password: 'yuzu2026' } })).status()).toBe(200);
    expect((await emp.request.post('/api/auth/change-password', { data: { currentPassword: 'yuzu2026', newPassword: `Att-${stamp}-2026` } })).status()).toBe(200);
    await openAttendance(emp, targetDay);
    await expect(emp.getByTestId(`my-att-${targetDay}-${shiftId}`)).toContainText('旷工');
    await ctx.close();

    const off = await page.request.put(`/api/oa/attendance/groups/${group.id}`, { data: { name: `结算${stamp}`, gpsRequired: false, active: false, version: group.version } });
    expect(off.status(), await off.text()).toBe(200);
  });
});
