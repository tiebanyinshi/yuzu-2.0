// 饭堂门口终端页（8.2.43）的名单：一笔结果怎么写成名单上的一行（成功、已打过、认不出、没登记上）。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import type { CanteenCheckinRow, CheckinResult } from '../src/shared/canteen';
import { entryOf } from '../src/client/features/canteen-terminal/CanteenTerminalPage';

const row = (over: Partial<CanteenCheckinRow> = {}): CanteenCheckinRow =>
  ({
    id: 7,
    employeeId: 3,
    empNo: 'A012',
    name: '小林',
    department: '前厅',
    avatar: '',
    date: '2026-11-30',
    meal: 'lunch',
    method: 'scan',
    note: '',
    scannedAt: '2026-11-30T04:05:06.000Z',
    recordedAt: '2026-11-30T04:05:06.000Z',
    recorderName: '终端：饭堂门口',
    voidedAt: null,
    voidReason: null,
    voidedByName: null,
    ...over,
  }) as CanteenCheckinRow;

describe('终端名单的一行', () => {
  it('成功：写名字、工号与部门、这一餐第几位', () => {
    const ok: CheckinResult = { status: 'ok', checkin: row(), mealCount: 12 };
    expect(entryOf({ ok }, 1)).toMatchObject({ status: 'ok', name: '小林', sub: 'A012 · 前厅', message: '可以开饭 · 午餐第 12 位' });
  });
  it('已打过：写第一次是几点打的', () => {
    const e = entryOf({ ok: { status: 'already', checkin: row(), mealCount: 12 } }, 1);
    expect(e.status).toBe('already');
    expect(e.message).toMatch(/^这一餐 \d\d:\d\d:\d\d 已经打过卡$/);
  });
  it('码不对、过期、停用：未通过（未识别到汤崎身份）；不在开饭时间、断网：没登记上', () => {
    for (const code of ['CODE_INVALID', 'CODE_EXPIRED', 'EMPLOYEE_INACTIVE']) {
      expect(entryOf({ error: { code, message: 'x' } }, 1)).toMatchObject({ status: 'fail', name: null, sub: '未识别到汤崎身份' });
    }
    for (const code of ['NOT_MEAL_TIME', 'NETWORK']) expect(entryOf({ error: { code, message: 'x' } }, 1)).toMatchObject({ status: 'error', sub: '没登记上' });
  });
});
