// 饭堂门口终端页（8.2.43）的名单：一笔结果怎么写成名单上的一行（成功、已打过、认不出、没登记上）。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import type { CanteenCheckinRow, CheckinResult } from '../src/shared/canteen';
import { CANTEEN_FACE_AUTO } from '../src/shared/canteen-terminal';
import { closedTextOf, entryOf, faceEntryOf, faceQuiet, faceShownOf, faceToSettle, fitScale } from '../src/client/features/canteen-terminal/CanteenTerminalPage';
import { browserCore, cameraTrouble, sameCamera, troubleDetail } from '../src/client/features/canteen-terminal/FacePanel';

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
    faceScore: null,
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

describe('刷脸的一行（8.3.87）', () => {
  it('认出来：和扫码一样写名字与第几位，前面标「刷脸」；认不出：未通过、写原因（请扫饭卡码）；用页面给的行号', () => {
    const ok = faceEntryOf({ status: 'ok', checkin: row({ method: 'face', faceScore: 0.82 }), mealCount: 3, score: 0.82 }, 1000, 'fK');
    expect(ok).toMatchObject({ key: 'fK', status: 'ok', name: '小林', checkinId: 7, message: '刷脸 · 可以开饭 · 午餐第 3 位' });
    const miss = faceEntryOf({ status: 'unrecognized', reason: 'no_match', message: '没认出来：请扫饭卡码' }, 1000, 'fK');
    expect(miss).toMatchObject({ key: 'fK', status: 'fail', name: null, sub: '刷脸没认出来', message: '没认出来：请扫饭卡码' });
  });
});

describe('自动刷脸（8.4.x）', () => {
  it('刷脸那一块底下的一条字：记上、已打过写名字，没认出来写原因', () => {
    const checkin = row({ method: 'face', faceScore: 0.82 });
    expect(faceShownOf({ status: 'ok', checkin, mealCount: 3, score: 0.82 })).toEqual({ tone: 'ok', text: '小林 · 可以开饭' });
    expect(faceShownOf({ status: 'already', checkin, mealCount: 3, score: 0.82 })).toEqual({ tone: 'already', text: '小林 · 这一餐已经打过卡' });
    expect(faceShownOf({ status: 'unrecognized', reason: 'no_match', message: '没认出来：请扫饭卡码' })).toEqual({ tone: 'miss', text: '没认出来：请扫饭卡码' });
  });
  it('自动刷到「已打过」：这个人刚在这台终端出过结果的不重复播报、不进名单；隔久了、手动点的、记上的照常', () => {
    const now = 1_000_000;
    expect(faceQuiet('already', true, now - 5000, now)).toBe(true);
    expect(faceQuiet('already', true, now - CANTEEN_FACE_AUTO.quietMs, now)).toBe(false);
    expect(faceQuiet('already', true, undefined, now)).toBe(false);
    expect(faceQuiet('already', false, now - 5000, now)).toBe(false);
    expect(faceQuiet('ok', true, now - 5000, now)).toBe(false);
  });
  it('定时「确认作废」不碰还在路上的刷脸（回复没到的那一笔作废了就记不上）；别的照常作废', () => {
    const pending = [
      { clientKey: 'a', at: 1 },
      { clientKey: 'b', at: 2 },
    ];
    expect(faceToSettle(pending, new Set(['b']))).toEqual([{ clientKey: 'a', at: 1 }]);
    // 刷新页面以后没有在路上的：存着的都去作废
    expect(faceToSettle(pending, new Set())).toEqual(pending);
    expect(faceToSettle(pending, new Set(['a', 'b']))).toEqual([]);
  });
});

describe('不在开饭时间那条字（店主 2026-12-07 FV26）', () => {
  const meals = [
    { meal: 'dinner', start: '17:00', end: '20:00', enabled: true },
    { meal: 'breakfast', start: '07:00', end: '09:00', enabled: true },
    { meal: 'lunch', start: '11:00', end: '13:30', enabled: true },
    { meal: 'supper', start: '22:00', end: '01:00', enabled: false },
  ] as Parameters<typeof closedTextOf>[0];
  it('写下一餐几点开始；最后一餐过了写明天的第一餐；关着的餐次不算', () => {
    expect(closedTextOf(meals, 9 * 60 + 30)).toBe('现在不是开饭时间 · 下一餐 午餐 11:00 开始');
    expect(closedTextOf(meals, 14 * 60)).toBe('现在不是开饭时间 · 下一餐 晚餐 17:00 开始');
    expect(closedTextOf(meals, 21 * 60)).toBe('现在不是开饭时间 · 下一餐 早餐 07:00 开始');
  });
  it('一餐都没开：只写前半句', () => {
    expect(closedTextOf([], 600)).toBe('现在不是开饭时间');
    expect(
      closedTextOf(
        meals.map((m) => ({ ...m, enabled: false })),
        600,
      ),
    ).toBe('现在不是开饭时间');
  });
});

describe('记住的摄像头（8.4.x，双目摄像头是彩色、红外两个）', () => {
  const rgb = { deviceId: 'id-rgb', label: 'USB Camera RGB' };
  const ir = { deviceId: 'id-ir', label: 'USB Camera IR' };
  it('先按编号找；编号变了（浏览器清过数据）按名字找回来', () => {
    expect(sameCamera([rgb, ir], { id: 'id-ir', label: 'USB Camera IR', index: 1 })).toBe(ir);
    // 编号变了、顺序也换了：名字只有一个叫这个的
    expect(sameCamera([ir, rgb], { id: 'old-id', label: 'USB Camera RGB', index: 0 })).toBe(rgb);
  });
  it('两路同名：按原来排第几个；对不上、没记过、拔掉了：回空（用默认的）', () => {
    const a = { deviceId: 'new-a', label: 'UVC Camera' };
    const b = { deviceId: 'new-b', label: 'UVC Camera' };
    expect(sameCamera([a, b], { id: 'old-b', label: 'UVC Camera', index: 1 })).toBe(b);
    // 原来排第 3 个，现在只有两个：不猜
    expect(sameCamera([a, b], { id: 'old-c', label: 'UVC Camera', index: 2 })).toBeNull();
    // 那个位置上现在是别的摄像头：不猜
    expect(sameCamera([rgb, a, b], { id: 'old-a', label: 'UVC Camera', index: 0 })).toBeNull();
    expect(sameCamera([rgb, ir], { id: 'gone', label: '别的摄像头', index: 0 })).toBeNull();
    expect(sameCamera([rgb, ir], { id: 'gone', label: '', index: 0 })).toBeNull();
    expect(sameCamera([rgb, ir], null)).toBeNull();
  });
});

describe('摄像头打不开写清原因（店主 2026-12-07，商米终端的 QQ 浏览器）', () => {
  it('按浏览器给的错误名分：没给权限、被占着、没找到；老内核的旧名字也认', () => {
    expect(cameraTrouble('NotAllowedError')).toBe('denied');
    expect(cameraTrouble('PermissionDeniedError')).toBe('denied');
    expect(cameraTrouble('SecurityError')).toBe('denied');
    expect(cameraTrouble('NotReadableError')).toBe('busy');
    expect(cameraTrouble('TrackStartError')).toBe('busy');
    expect(cameraTrouble('NotFoundError')).toBe('missing');
    expect(cameraTrouble('DevicesNotFoundError')).toBe('missing');
    expect(cameraTrouble('OverconstrainedError')).toBe('missing');
    expect(cameraTrouble('')).toBe('other');
    expect(cameraTrouble('TypeError')).toBe('other');
  });
  it('浏览器内核：Chrome 版本，QQ 浏览器加 X5 与版本；认不出写空', () => {
    expect(browserCore('Mozilla/5.0 (Linux; Android 7.1.1; T2) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/74.0.3729.136 Safari/537.36')).toBe('Chrome 74');
    expect(
      browserCore(
        'Mozilla/5.0 (Linux; U; Android 7.1.1; zh-cn; T2 Build/NMF26F) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/66.0.3359.126 MQQBrowser/9.0 TBS/045130 Mobile Safari/537.36',
      ),
    ).toBe('Chrome 66 · X5 内核 · QQ 浏览器 9.0');
    expect(browserCore('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Safari/604.1')).toBe('');
  });
});

describe('没给权限再分清是哪一种（店主 2026-12-09，同一台终端写出 NotAllowedError）', () => {
  it('浏览器记着「拒绝」：去网站设置里改；网站权限是允许的：去查系统给浏览器的相机权限；要问、查不了：点重新打开', () => {
    expect(cameraTrouble('NotAllowedError', 'denied')).toBe('blocked');
    expect(cameraTrouble('PermissionDeniedError', 'denied')).toBe('blocked');
    expect(cameraTrouble('NotAllowedError', 'granted')).toBe('system');
    expect(cameraTrouble('NotAllowedError', 'prompt')).toBe('denied');
    expect(cameraTrouble('NotAllowedError', '')).toBe('denied');
    // 别的错误不看网站权限
    expect(cameraTrouble('NotReadableError', 'denied')).toBe('busy');
    expect(cameraTrouble('NotFoundError', 'granted')).toBe('missing');
  });
  it('最底下那一行：错误名 · 网站权限 · 浏览器内核；没有的不写', () => {
    const qq = 'Mozilla/5.0 (Linux; U; Android 11; zh-cn; D3 Build/RKQ1) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 MQQBrowser/9.0 Mobile Safari/537.36';
    expect(troubleDetail('NotAllowedError', 'denied', qq)).toBe('NotAllowedError · 网站权限：拒绝 · QQ 浏览器 9.0');
    expect(troubleDetail('NotAllowedError', 'prompt', qq)).toBe('NotAllowedError · 网站权限：要问 · QQ 浏览器 9.0');
    expect(troubleDetail('NotAllowedError', '', qq)).toBe('NotAllowedError · QQ 浏览器 9.0');
    expect(troubleDetail('', '', 'curl/8')).toBe('');
  });
});

describe('整页缩放（8.2.47，商米收银机调了「显示大小」）', () => {
  it('1920 × 1080 原样；1.5 倍显示的 1280 × 720 缩到三分之二；比例不同取小的；限在 0.5–1.5', () => {
    expect(fitScale(1920, 1080)).toBe(1);
    expect(fitScale(1280, 720)).toBeCloseTo(2 / 3, 5);
    expect(fitScale(1280, 800)).toBeCloseTo(2 / 3, 5);
    expect(fitScale(1920, 900)).toBeCloseTo(900 / 1080, 5);
    expect(fitScale(400, 300)).toBe(0.5);
    expect(fitScale(3840, 2160)).toBe(1.5);
  });
});
