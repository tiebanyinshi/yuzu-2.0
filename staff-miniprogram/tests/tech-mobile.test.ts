// 技师手机端小程序单元测试（不连真机与后端）：
//   · 工作台「功能模块」分组注册与搜索（技师手机端、钟单、提成、换机）
//   · 一人一机本机标识持久生成与脱敏、早/晚班护眼屏幕亮度策略
//   · 提成规则摘要、金额展示与日期偏移纯函数

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { installFakeWx } from './fake-wx';
import { clearToken, saveToken, setRelogin, setRetryDelayForTest } from '../src/utils/api';
import { entryGroups } from '../src/utils/entries';
import {
  ensureDeviceKey,
  HEADER_DEVICE_KEY,
  maskDeviceKey,
  resetDeviceKeyCacheForTest,
  resolveBrightness,
} from '../src/utils/device';
import { loadPending, sendPending } from '../src/utils/pending';
import {
  buildAcceptDispatchOp,
  buildConfirmBookingOp,
  buildDeclineBookingOp,
  buildDisputeOp,
  buildFinishSessionOp,
  buildRebindSubmitOp,
  buildStartSessionOp,
  calcEarlyFinish,
  formatDispatchCountdown,
  shiftIsoDate,
  summarizeCommissionRules,
  techMobileEntryOpen,
  yuanText,
} from '../src/utils/tech-mobile';

let fake: ReturnType<typeof installFakeWx>;

beforeEach(() => {
  fake = installFakeWx();
  clearToken();
  saveToken('tok-tech');
  setRelogin(null);
  setRetryDelayForTest(() => 0);
  resetDeviceKeyCacheForTest();
});

describe('工作台功能模块：技师入口', () => {
  it('在「功能模块」组下展示为「技师」，支持关键词搜索，无权限键（含旧 Locked）不展示格子', () => {
    const openGroups = entryGroups(['canteenHub', 'patrolHub', 'techMobileHub']);
    const mod = openGroups.find((g) => g.group === 'modules')!;
    expect(mod.label).toBe('功能模块');
    expect(mod.entries.map((e) => e.key)).toEqual(['canteenHub', 'patrolHub', 'techMobileHub']);
    expect(mod.entries[2]).toMatchObject({ label: '技师', icon: 'techMobile', page: '/pages/tech-mobile/index' });
    expect(techMobileEntryOpen(['techMobileHub'])).toBe(true);
    expect(techMobileEntryOpen(['techMobileHubLocked'])).toBe(false);
    expect(techMobileEntryOpen([])).toBe(false);

    // 非保健部与非高级管理者不展示锁定格子（图标完全隐藏）
    expect(entryGroups(['techMobileHubLocked'])).toEqual([]);
    expect(entryGroups(['techMobileHubLocked'], '技师')).toEqual([]);
    expect(entryGroups(['techMobileHub'], '技师').flatMap((g) => g.entries.map((e) => e.key))).toEqual(['techMobileHub']);
    expect(entryGroups(['techMobileHub'], '提成').flatMap((g) => g.entries.map((e) => e.key))).toEqual(['techMobileHub']);
  });

  it('技师（B2）与差评公示（A2）图标均为 96×96 RGBA 透明底 PNG', () => {
    for (const file of ['techMobile.png', 'csReviews.png']) {
      const buf = readFileSync(join(__dirname, '..', 'src', 'assets', 'icons', file));
      // PNG 魔数 + IHDR 宽高 96×96 + 色彩类型 6（RGBA）
      expect(buf.subarray(0, 8).toString('hex'), file).toBe('89504e470d0a1a0a');
      expect(buf.readUInt32BE(16), `${file} width`).toBe(96);
      expect(buf.readUInt32BE(20), `${file} height`).toBe(96);
      expect(buf[25], `${file} colorType=RGBA`).toBe(6);
    }
  });
});

describe('一人一机标识与早/晚班亮度策略', () => {
  it('首次生成合法设备标识并持久复用，脱敏规则与服务端一致', () => {
    const k1 = ensureDeviceKey();
    expect(k1.startsWith('tm-')).toBe(true);
    expect(k1.length).toBeGreaterThanOrEqual(30);
    resetDeviceKeyCacheForTest();
    expect(ensureDeviceKey()).toBe(k1);
    expect(maskDeviceKey('tm-device-abcdef123456')).toBe('tm-d…3456');
    expect(maskDeviceKey('12345678')).toBe('12***78');
  });

  it('早/晚班亮度：白天 0.85、晚间（19:00–07:00）护眼 0.45，可手动锁定', () => {
    expect(resolveBrightness('auto', 10).value).toBe(0.85);
    expect(resolveBrightness('auto', 21).value).toBe(0.45);
    expect(resolveBrightness('auto', 3).value).toBe(0.45);
    expect(resolveBrightness('day', 23).value).toBe(0.85);
    expect(resolveBrightness('night', 11).value).toBe(0.45);
  });
});

describe('技师手机端纯函数展示辅助', () => {
  it('金额展示（分→元）、日期偏移与提成规则概括', () => {
    expect(yuanText(17920)).toBe('¥179.20');
    expect(yuanText(null)).toBe('—');
    expect(shiftIsoDate('2026-12-14', -1)).toBe('2026-12-13');
    expect(shiftIsoDate('2026-12-01', -1)).toBe('2026-11-30');
    const lines = summarizeCommissionRules({
      base: { kind: 'percent', rateBp: 4000 },
      designatedBonus: 2000,
      items: { '1': { kind: 'fixed', perClock: { professional: 12000 } } },
    });
    expect(lines[0]).toContain('40%');
    expect(lines[1]).toContain('¥20.00');
    expect(lines.some((l) => l.includes('1 项单项目专项提成规则'))).toBe(true);

    // 2026-12-15 需求 1：两档（专业/资深）+ 按分钟板块 + 扩钟固定提成摘要
    const v2Lines = summarizeCommissionRules({
      calcVersion: 2,
      base: { kind: 'fixed', perClock: { professional: 8000, premium: 10000 } },
      designatedBonus: 0,
      callBonus: 3000,
      items: {},
      perMinute: {
        boards: [{ key: 'spa', name: 'SPA·采耳·中医', professional: 190, premium: 210 }],
        categories: { SPA身体: 'spa' },
        items: {},
      },
    });
    expect(v2Lines[0]).toContain('SPA·采耳·中医');
    expect(v2Lines[0]).toContain('专业 ¥1.90/分');
    expect(v2Lines[1]).toContain('扩钟提成：每钟另加 ¥30.00');
    expect(v2Lines[2]).toContain('专业 ¥80.00 / 资深 ¥100.00');

    // 历史按分钟规则（未带 calcVersion: 2）不展示扩钟固定加价
    const legacyPerMin = summarizeCommissionRules({
      base: { kind: 'fixed', perClock: { professional: 8000, premium: 10000 } },
      designatedBonus: 0,
      callBonus: 3000,
      items: {},
      perMinute: {
        boards: [{ key: 'spa', name: 'SPA·采耳·中医', professional: 190, premium: 210 }],
        categories: {},
        items: {},
      },
    });
    expect(legacyPerMin.some((l) => l.includes('扩钟提成'))).toBe(false);

    // TK22：按分钟与按钟固定混配板块摘要区分 /分 与 /钟，并用「板块提成：」开头
    const mixedLines = summarizeCommissionRules({
      calcVersion: 2,
      base: { kind: 'fixed', perClock: { professional: 5000, premium: 6000 } },
      designatedBonus: 0,
      callBonus: 2000,
      items: {},
      perMinute: {
        boards: [
          { key: 'spa', name: 'SPA·采耳·中医', unit: 'minute', professional: 190, premium: 210 },
          { key: 'bath_fixed', name: '搓澡固定', unit: 'clock', professional: 6000, premium: 6000 },
          { key: 'foot_fixed', name: '足疗固定', unit: 'clock', professional: 8000, premium: 10000 },
        ],
        categories: {},
        items: {},
      },
    });
    expect(mixedLines[0]).toBe('板块提成：SPA·采耳·中医（专业 ¥1.90/分 · 资深 ¥2.10/分）；搓澡固定（¥60.00/钟）；足疗固定（专业 ¥80.00/钟 · 资深 ¥100.00/钟）');
    expect(mixedLines[1]).toContain('扩钟提成：每钟另加 ¥20.00');
  });

  it('开房派单 5 分钟倒计时纯函数格式化与过期判定', () => {
    const baseMs = Date.parse('2026-12-15T06:00:00.000Z');
    const deadline = '2026-12-15T06:05:00.000Z';
    expect(formatDispatchCountdown(deadline, baseMs)).toEqual({ leftSeconds: 300, text: '05:00', expired: false });
    expect(formatDispatchCountdown(deadline, baseMs + 255000)).toEqual({ leftSeconds: 45, text: '00:45', expired: false });
    expect(formatDispatchCountdown(deadline, baseMs + 300000)).toEqual({ leftSeconds: 0, text: '00:00', expired: true });
    expect(formatDispatchCountdown(deadline, baseMs + 310000)).toEqual({ leftSeconds: 0, text: '00:00', expired: true });
  });

  it('提前下钟 5 分钟阈值与暂停顺延纯函数（与主线 earlyFinishCheckOf 同口径）', () => {
    const startMs = Date.parse('2026-12-21T06:00:00.000Z');
    const startedAt = new Date(startMs).toISOString();
    expect(calcEarlyFinish({ startedAt, minutes: 60 }, startMs + 54 * 60000 + 59000)).toMatchObject({ remainingMinutes: 6, requiresReason: true });
    expect(calcEarlyFinish({ startedAt, minutes: 60 }, startMs + 55 * 60000)).toMatchObject({ remainingMinutes: 5, requiresReason: false });
    expect(calcEarlyFinish({ startedAt, minutes: 60 }, startMs + 65 * 60000)).toMatchObject({ remainingMs: 0, remainingMinutes: 0, requiresReason: false });
    expect(calcEarlyFinish({ startedAt, minutes: 60, pausedSeconds: 600 }, startMs + 56 * 60000)).toMatchObject({ remainingMinutes: 14, requiresReason: true });
  });
});

describe('写操作「结果待确认」：提交前持久化与 5xx/断网/跨重启原样重提', () => {
  it('存储失败（读回对不上）时阻止发出提成申诉与接钟确认，不产生网络请求', async () => {
    const devKey = ensureDeviceKey();
    expect(devKey.length).toBeGreaterThanOrEqual(8);
    const wxObj = (globalThis as unknown as { wx: { setStorageSync: (k: string, v: unknown) => void } }).wx;
    wxObj.setStorageSync = () => {
      throw new Error('storage full');
    };
    const op = buildDisputeOp(12, { billLineId: 99, summary: '测试明细', note: '提成少算了' }, 'k-dispute-1');
    expect(await sendPending(op)).toEqual({ status: 'not_sent' });
    expect(fake.sent).toHaveLength(0);
  });

  it('HTTP 5xx 保留原编号、原请求体与设备头，拦截重复新编号，原样重提成功后清除', async () => {
    const devKey = ensureDeviceKey();
    const op1 = buildDisputeOp(12, { billLineId: 88, summary: '足浴', note: '点钟奖励未计入' }, 'k-dispute-5xx');
    fake.reply({ status: 502, data: { error: { code: 'INTERNAL', message: '网关异常' } } });
    expect((await sendPending(op1)).status).toBe('unknown');

    // 本机持久保存了原请求和设备请求头
    const saved = loadPending(12, 'tech_dispute_submit', 88);
    expect(saved).not.toBeNull();
    expect(saved!.key).toBe('k-dispute-5xx');
    expect(saved!.headers?.[HEADER_DEVICE_KEY]).toBe(devKey);

    // 关闭重开弹层尝试用新编号发同一条申诉 → 被 blocked 拦住，不会发重复请求
    const opDup = buildDisputeOp(12, { billLineId: 88, summary: '足浴', note: '点钟奖励未计入' }, 'k-dispute-new');
    const blocked = await sendPending(opDup);
    expect(blocked.status).toBe('blocked');
    expect(fake.sent).toHaveLength(1);

    // 跨重启读回 saved 原样重提 → 携带原 clientKey 与原设备头成功并清除记录
    fake.reply({ status: 200, data: { id: 501, status: 'open' } });
    const res = await sendPending(saved!);
    expect(res).toEqual({ status: 'ok', data: { id: 501, status: 'open' } });
    expect(fake.sent[1]!.data).toMatchObject({ clientKey: 'k-dispute-5xx', billLineId: 88 });
    expect(fake.sent[1]!.header[HEADER_DEVICE_KEY]).toBe(devKey);
    expect(loadPending(12, 'tech_dispute_submit', 88)).toBeNull();
  });

  it('预约接钟确认/婉拒与换机审批：断网与设备门禁不误删，明确拒绝或成功后清除', async () => {
    const confirmOp = buildConfirmBookingOp(12, { id: 301, version: 4, bookingNo: 'YY-301', itemName: '中式推拿' }, 'k-confirm-1');
    fake.reply({ status: 0, fail: true });
    expect((await sendPending(confirmOp)).status).toBe('unknown');
    expect(loadPending(12, 'tech_booking_confirm', 301)?.key).toBe('k-confirm-1');

    // 原样重提遇到设备不匹配门禁：保留不误删
    fake.reply({ status: 403, data: { error: { code: 'DEVICE_MISMATCH', message: '请用已绑定手机操作' } } });
    expect((await sendPending(confirmOp)).status).toBe('unknown');
    expect(loadPending(12, 'tech_booking_confirm', 301)?.key).toBe('k-confirm-1');

    // 换回绑定设备后重提成功 → 清除
    fake.reply({ status: 200, data: { id: 301, techConfirmStatus: 'confirmed' } });
    expect((await sendPending(confirmOp)).status).toBe('ok');
    expect(loadPending(12, 'tech_booking_confirm', 301)).toBeNull();

    // 预约婉拒 409 明确业务拒绝 → 清除并交出拒绝原因
    const declineOp = buildDeclineBookingOp(12, { id: 302, version: 2, bookingNo: 'YY-302', itemName: '泰式SPA' }, '身体不适', '', 'k-decline-1');
    fake.reply({ status: 409, data: { error: { code: 'BOOKING_STALE', message: '预约已变更' } } });
    expect((await sendPending(declineOp)).status).toBe('rejected');
    expect(loadPending(12, 'tech_booking_decline', 302)).toBeNull();

    // 换机审批提交遇到 500 → 保留，原样重提成功 → 清除
    const rebindOp = buildRebindSubmitOp(12, '更换新手机', 'k-rebind-1');
    fake.reply({ status: 500, data: { error: { code: 'INTERNAL', message: '服务暂不可用' } } });
    expect((await sendPending(rebindOp)).status).toBe('unknown');
    expect(loadPending(12, 'tech_rebind_submit')?.key).toBe('k-rebind-1');
    fake.reply({ status: 200, data: { id: 77, status: 'pending' } });
    expect((await sendPending(loadPending(12, 'tech_rebind_submit')!)).status).toBe('ok');
    expect(loadPending(12, 'tech_rebind_submit')).toBeNull();
  });

  it('开房派单 5 分钟占屏接钟：5xx/设备门禁保留原编号原样重提，超时 409 明确拒绝或 200 成功后清除', async () => {
    const devKey = ensureDeviceKey();
    const acceptOp = buildAcceptDispatchOp(12, { sessionId: 801, sessionNo: 'ZD-801', itemName: '芳香理疗', roomCode: 'S301' }, 'k-accept-1');
    fake.reply({ status: 503, data: { error: { code: 'BUSY', message: '门店系统正忙' } } });
    expect((await sendPending(acceptOp)).status).toBe('unknown');
    const saved = loadPending(12, 'tech_dispatch_accept', 801);
    expect(saved?.key).toBe('k-accept-1');
    expect(saved?.headers?.[HEADER_DEVICE_KEY]).toBe(devKey);

    // 遇到设备门禁不误删
    fake.reply({ status: 403, data: { error: { code: 'DEVICE_MISMATCH', message: '请用已绑定手机操作' } } });
    expect((await sendPending(saved!)).status).toBe('unknown');
    expect(loadPending(12, 'tech_dispatch_accept', 801)?.key).toBe('k-accept-1');

    // 原样重提接钟成功 → 清除
    fake.reply({ status: 200, data: { sessionId: 801, status: 'waiting', startDeadline: '2026-12-15T06:15:00.000Z' } });
    expect((await sendPending(saved!)).status).toBe('ok');
    expect(loadPending(12, 'tech_dispatch_accept', 801)).toBeNull();

    // 超时 5 分钟被 409 DISPATCH_EXPIRED 拒绝 → 清除并交出拒绝原因
    const lateOp = buildAcceptDispatchOp(12, { sessionId: 802, sessionNo: 'ZD-802', itemName: '芳香理疗', roomCode: 'S302' }, 'k-accept-2');
    fake.reply({ status: 409, data: { error: { code: 'DISPATCH_EXPIRED', message: '派单已超过 5 分钟未接单' } } });
    expect((await sendPending(lateOp)).status).toBe('rejected');
    expect(loadPending(12, 'tech_dispatch_accept', 802)).toBeNull();
  });

  it('手机端到岗核对手牌上钟与提前下钟：5xx 保留原编号原样重提，手牌不符 409 / 缺少原因 422 明确拒绝清除', async () => {
    const devKey = ensureDeviceKey();
    const startOp = buildStartSessionOp(12, { id: 901, sessionNo: 'ZD-901', itemName: '足部疗愈', roomCode: 'L105' }, 'A023', 'k-start-1');
    fake.reply({ status: 502, data: { error: { code: 'INTERNAL', message: '门店系统暂不可用' } } });
    expect((await sendPending(startOp)).status).toBe('unknown');
    const savedStart = loadPending(12, 'tech_session_start', 901);
    expect(savedStart?.key).toBe('k-start-1');
    expect(savedStart?.headers?.[HEADER_DEVICE_KEY]).toBe(devKey);
    expect(savedStart?.body).toMatchObject({ clientKey: 'k-start-1', tagCode: 'A023' });

    // 原样重提成功 → 清除
    fake.reply({ status: 200, data: { sessionId: 901, status: 'serving' } });
    expect((await sendPending(savedStart!)).status).toBe('ok');
    expect(loadPending(12, 'tech_session_start', 901)).toBeNull();

    // 下钟缺少提前原因返回 422 EARLY_FINISH_REASON_REQUIRED → 明确拒绝并清除，允许补充原因后重提
    const finNoReason = buildFinishSessionOp(12, { id: 901, sessionNo: 'ZD-901', itemName: '足部疗愈', roomCode: 'L105' }, '', 'k-fin-1');
    fake.reply({ status: 422, data: { error: { code: 'EARLY_FINISH_REASON_REQUIRED', message: '请填写提前结束原因' } } });
    expect((await sendPending(finNoReason)).status).toBe('rejected');
    expect(loadPending(12, 'tech_session_finish', 901)).toBeNull();

    // 带提前原因提交遇断网保留，原样重提成功后清除
    const finWithReason = buildFinishSessionOp(12, { id: 901, sessionNo: 'ZD-901', itemName: '足部疗愈', roomCode: 'L105' }, '客人有急事需离开', 'k-fin-2');
    fake.reply({ status: 0, fail: true });
    expect((await sendPending(finWithReason)).status).toBe('unknown');
    const savedFin = loadPending(12, 'tech_session_finish', 901);
    expect(savedFin?.body).toMatchObject({ clientKey: 'k-fin-2', reason: '客人有急事需离开' });
    fake.reply({ status: 200, data: { sessionId: 901, status: 'done', earlyFinish: true, notifiedClockroom: true } });
    expect((await sendPending(savedFin!)).status).toBe('ok');
    expect(loadPending(12, 'tech_session_finish', 901)).toBeNull();
  });
});
