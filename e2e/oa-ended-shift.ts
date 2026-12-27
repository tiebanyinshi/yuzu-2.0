import { expect, type Page } from '@playwright/test';
import postgres from 'postgres';
import { shiftDate } from '../src/shared/labels';

// 门店零点过后还不足半小时，改用刚结束的前一日短班，保留实际结算与补卡步骤。
export function endedShift(clock: { now: number; today: string }) {
  const minute = ((clock.now % 1440) + 1440) % 1440;
  const earlier = minute < 31;
  const startMinute = earlier ? 23 * 60 : minute - 30;
  // 不能补排昨天。临近零点时也不要把跨日中的“今天”交给发布接口。
  const publishDay = minute >= 1438 ? shiftDate(clock.today, 1) : clock.today;
  return { publishDay, targetDay: earlier ? shiftDate(clock.today, -1) : clock.today, startMinute, endMinute: startMinute + 10 };
}

// 跟储值分批的验收一样，只给一次性本机库补历史夹具，不能复用应用默认的 DATABASE_URL。
export function fixtureDatabase(raw: string, base: string) {
  try {
    const app = new URL(base);
    const db = new URL(raw);
    const local = (host: string) => ['127.0.0.1', 'localhost', '[::1]'].includes(host);
    return (
      app.protocol === 'http:' &&
      local(app.hostname) &&
      ['postgres:', 'postgresql:'].includes(db.protocol) &&
      local(db.hostname) &&
      !db.search &&
      !db.hash &&
      /^\/yuzu_(?:e2e(?:_l[0-9]+)?|verify_run_[0-9]+_[0-9]+)$/.test(db.pathname)
    );
  } catch {
    return false;
  }
}

/** 排班、发布都经过原接口。跨日才按本次发布的短班补一条历史夹具，保留原排班。不预填结算或打卡。 */
export async function placeEndedShift(shift: ReturnType<typeof endedShift>, employee: { storeId: number; staffId: number; publishKey: string; shiftId: number }) {
  if (shift.publishDay === shift.targetDay) return;
  const raw = process.env.E2E_OA_FIXTURE_DB ?? '';
  if (!fixtureDatabase(raw, process.env.E2E_BASE_URL ?? '') || shiftDate(shift.targetDay, 1) !== shift.publishDay)
    throw new Error('午夜考勤验收需要本机一次性库，请用 npm run verify -- --spec 指定考勤文件');
  const sql = postgres(raw, { max: 1, onnotice: () => undefined });
  try {
    const rows = await sql`INSERT INTO oa_schedules (store_id, staff_id, work_date, shift_id, status, created_by, updated_by, published_by, published_at)
      SELECT o.store_id, o.staff_id, ${shift.targetDay}, o.shift_id, 'published', o.created_by, o.updated_by, o.published_by, o.published_at
      FROM oa_schedules o JOIN oa_schedule_publishes p ON p.id = o.publish_id JOIN oa_shifts h ON h.id = o.shift_id
      WHERE p.client_key = ${employee.publishKey} AND o.staff_id = ${employee.staffId}
        AND o.store_id = ${employee.storeId} AND o.shift_id = ${employee.shiftId}
        AND h.start_minute = ${shift.startMinute} AND h.end_minute = ${shift.endMinute}
        AND o.work_date = ${shift.publishDay} AND o.status = 'published' AND NOT o.pending_delete RETURNING id`;
    expect(rows).toHaveLength(1);
  } finally {
    await sql.end();
  }
}

export async function openAttendance(page: Page, targetDay: string) {
  await page.goto('/oa/attendance');
  const label = page.getByTestId('my-att-month');
  const month = targetDay.slice(0, 7).replace('-', ' 年 ') + ' 月';
  await expect(label).toBeVisible({ timeout: 20000 });
  if ((await label.innerText()).trim() !== month) await page.getByTestId('my-att-prev-month').click();
  await expect(label).toHaveText(month);
}
